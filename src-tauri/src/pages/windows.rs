//! Las páginas del navegador en Windows: un WebView2 por tab, encima de la interfaz.
//!
//! ## Cómo conviven con la app
//!
//! Cada página es una ventana hija nuestra dentro de la de la app, con un WebView2 adentro. Lo que
//! la app tiene por encima se le RECORTA a esa ventana (`SetWindowRgn`): ahí la página no se pinta
//! ni recibe el mouse, y lo que se ve y se toca es la app de abajo. Fuera de vista el recorte queda
//! vacío, sin esconder la página: sigue dibujando, y las capturas de los agentes salen igual.
//!
//! No es un `Webview` de Tauri (`Window::add_child`): con dos, la ventana deja de ser una
//! `WebviewWindow` y `get_webview_window` no la encuentra más.
//!
//! El diseño —la ventana hija, el recorte, el perfil propio, las capturas por el protocolo de las
//! herramientas de desarrollo— viene de ADE-AGS (`src-tauri/src/real_browser`, Apache-2.0).
//!
//! ## Todo tarda
//!
//! WebView2 crea sus cosas de forma asíncrona. Mientras una página se abre, lo que le pidan queda
//! anotado en `OPENING` y se hace al terminar: una navegación pedida al montar la tab no se pierde.
//!
//! Todo corre en el hilo de la interfaz, del que los objetos COM de WebView2 no pueden salir.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use base64::Engine;
use serde_json::{json, Value};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    take_pwstr, AcceleratorKeyPressedEventHandler, AddScriptToExecuteOnDocumentCreatedCompletedHandler, CallDevToolsProtocolMethodCompletedHandler,
    ContainsFullScreenElementChangedEventHandler, ContentLoadingEventHandler, CoreWebView2EnvironmentOptions, CreateCoreWebView2ControllerCompletedHandler,
    CreateCoreWebView2EnvironmentCompletedHandler, DOMContentLoadedEventHandler, DocumentTitleChangedEventHandler, DownloadStartingEventHandler,
    FaviconChangedEventHandler, FindStartCompletedHandler, FocusChangedEventHandler, GetCookiesCompletedHandler, GetFaviconCompletedHandler,
    HistoryChangedEventHandler, LaunchingExternalUriSchemeEventHandler, NavigationCompletedEventHandler, NavigationStartingEventHandler,
    NewWindowRequestedEventHandler, ProcessFailedEventHandler, RasterizationScaleChangedEventHandler, ServerCertificateErrorDetectedEventHandler,
    SourceChangedEventHandler, StateChangedEventHandler, WebMessageReceivedEventHandler, WebResourceResponseReceivedEventHandler,
    WindowCloseRequestedEventHandler,
};
use windows::core::{w, Interface, BOOL, HSTRING, PWSTR};
use windows::Win32::Foundation::{E_POINTER, HWND, RECT};
use windows::Win32::Globalization::{GetUserDefaultUILanguage, LCIDToLocaleName, LOCALE_ALLOW_NEUTRAL_NAMES, MAX_LOCALE_NAME};
use windows::Win32::Graphics::Gdi::{
    CombineRgn, CreateRectRgn, DeleteObject, GetMonitorInfoW, MonitorFromWindow, SetWindowRgn, MONITORINFO, MONITOR_DEFAULTTONEAREST, RGN_OR,
};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, GetKeyState, VIRTUAL_KEY, VK_CONTROL, VK_MBUTTON, VK_MENU, VK_SHIFT};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, SetWindowPos, HWND_TOP, SWP_NOACTIVATE, WINDOW_EX_STYLE, WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS, WS_VISIBLE,
};

use super::model::{envelope, external, is_local, name_of, navigable, new_id, shortcut_of, Cookie, Event, Place, BRIDGE};
use crate::preview::snapshot::read_stream;

pub const SUPPORTED: bool = true;
/// Donde la página se ve, el mouse es suyo: su ventana es de otro proceso, y Windows no deja que
/// una ventana así le pase el click a la que tiene debajo.
pub const CLICK_THROUGH: bool = false;

/// A quién contarle lo que pasa en las páginas.
pub type Sink = Rc<dyn Fn(&str, Event)>;

type Outcome = Result<(), String>;

/// Cómo arranca el navegador. Sin "minimenú" al seleccionar texto, y dibujando aunque Windows crea
/// que no se ve: recortada entera sigue viva, y un agente le saca fotos. El filtro de sitios
/// peligrosos queda puesto —la app lo apaga en su propia vista, que no sale a la web.
const ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,CalculateNativeWinOcclusion \
    --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

/// Lo que mide una página hasta que se sabe cuánto mide su tab: la de una notebook, para que no
/// empiece a cargar en su versión de teléfono.
const FIRST_SIZE: (i32, i32) = (1280, 800);

#[derive(Clone)]
struct Page {
    host: HWND,
    controller: ICoreWebView2Controller,
    core: ICoreWebView2,
    home: Rc<Home>,
    state: Rc<State>,
}

/// La ventana de la app donde está la página.
struct Home {
    window: HWND,
    /// La interfaz: de ella sale la escala, y a ella vuelve el teclado.
    app: ICoreWebView2Controller,
    profile: PathBuf,
    fullscreen: Box<dyn Fn(bool)>,
}

/// Lo de la página que sobrevive a su WebView2: si el navegador se cae, se abre otro con esto.
#[derive(Default)]
struct State {
    place: RefCell<Option<Place>>,
    /// Con qué escala se la ubicó: al cambiar de monitor hay que volver a hacerlo.
    scale: Cell<f64>,
    script: RefCell<String>,
    /// El script puesto, para poder sacarlo, y cuántas veces se cambió.
    script_id: RefCell<Option<String>>,
    script_turn: Cell<u32>,
    url: RefCell<String>,
    search: RefCell<String>,
    watched: Cell<bool>,
    focused: Cell<bool>,
    fullscreen: Cell<bool>,
    /// Se cayó el navegador entero: este WebView2 ya no contesta nada.
    dead: Cell<bool>,
    /// El botón del medio estaba apretado cuando la página tomó el foco (ver `on_new_window`).
    middle: Cell<bool>,
}

type Later = Box<dyn FnOnce(&Page)>;
type WithEnvironment = Box<dyn FnOnce(Result<ICoreWebView2Environment, String>)>;

/// El navegador, uno para todas las páginas: entrar en un sitio vale para todas. Dos que lo creen
/// a la vez sobre el mismo perfil fallan (`0x8007139F`), así que los demás esperan al primero.
#[derive(Default)]
enum Browser {
    #[default]
    Off,
    Starting(Vec<WithEnvironment>),
    On(ICoreWebView2Environment),
}

thread_local! {
    static PAGES: RefCell<HashMap<String, Page>> = RefCell::new(HashMap::new());
    /// Las que se están abriendo, con lo que les pidieron mientras tanto. Llevan un número: cerrada
    /// y vuelta a abrir antes de que termine la primera, esa llega tarde y no es la que vale.
    static OPENING: RefCell<HashMap<String, (u32, Vec<Later>)>> = RefCell::new(HashMap::new());
    static TURN: Cell<u32> = const { Cell::new(0) };
    static ENGINE: RefCell<Browser> = RefCell::default();
    static SINK: RefCell<Option<Sink>> = const { RefCell::new(None) };
    /// Por donde `with_webview` deja la vista de la app: su cierre es `Send` y la vista no.
    static APP: RefCell<Option<ICoreWebView2Controller>> = const { RefCell::new(None) };
}

fn emit(id: &str, event: Event) {
    let sink = SINK.with(|s| s.borrow().clone());
    if let Some(sink) = sink {
        sink(id, event);
    }
}

pub fn set_sink(sink: Sink) {
    SINK.with(|s| *s.borrow_mut() = Some(sink));
}

fn page_of(id: &str) -> Option<Page> {
    // Un clon (son referencias) y no el préstamo: varias de estas llamadas disparan avisos en el
    // acto, y esos vuelven a entrar acá.
    PAGES.with(|p| p.borrow().get(id).cloned())
}

fn with<T>(id: &str, f: impl FnOnce(&Page) -> windows::core::Result<T>) -> Result<T, String> {
    let page = page_of(id).ok_or_else(|| "Esa página ya no está abierta.".to_string())?;
    f(&page).map_err(|e| e.message())
}

/// Ahora, o apenas termine de abrirse.
fn soon(id: &str, f: impl FnOnce(&Page) + 'static) -> Outcome {
    if let Some(page) = page_of(id) {
        f(&page);
        return Ok(());
    }
    OPENING.with(|o| match o.borrow_mut().get_mut(id) {
        Some((_, queue)) => {
            queue.push(Box::new(f));
            Ok(())
        }
        None => Err("Esa página ya no está abierta.".into()),
    })
}

/// `f`, que se llama una sola vez, para poder dársela a dos: WebView2 avisa por un lado si sale
/// bien y por otro si ni siquiera pudo empezar.
fn once<T: 'static>(f: impl FnOnce(T) + 'static) -> Rc<dyn Fn(T)> {
    let f = Cell::new(Some(f));
    Rc::new(move |value| {
        if let Some(f) = f.take() {
            f(value);
        }
    })
}

fn text(read: impl FnOnce(*mut PWSTR) -> windows::core::Result<()>) -> String {
    let mut out = PWSTR::null();
    match read(&mut out) {
        Ok(()) => take_pwstr(out),
        Err(_) => String::new(),
    }
}

fn flag(read: impl FnOnce(*mut BOOL) -> windows::core::Result<()>) -> bool {
    let mut out = BOOL::default();
    read(&mut out).is_ok() && out.as_bool()
}

// ── Abrir ────────────────────────────────────────────────────────────

/// Abre la página `id` en esa ventana de la app.
pub fn open_in<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, profile: &Path, id: &str, url: &str, script: &str, done: impl FnOnce(Outcome) + 'static) {
    if page_of(id).is_some() {
        // Una que abrió otra página (ver `on_new_window`): ya existe, le faltaba dónde mostrarse.
        return done(Ok(()));
    }
    if OPENING.with(|o| o.borrow().contains_key(id)) {
        let _ = soon(id, move |_| done(Ok(())));
        return;
    }
    let home = match home_of(window, profile) {
        Ok(home) => Rc::new(home),
        Err(e) => return done(Err(e)),
    };
    let state = Rc::new(State::default());
    *state.script.borrow_mut() = script.to_string();
    open(home, id, url, state, once(done));
}

fn home_of<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, profile: &Path) -> Result<Home, String> {
    // Ya en el hilo de la interfaz, `with_webview` corre en el acto.
    window.with_webview(|platform| APP.with(|a| *a.borrow_mut() = Some(platform.controller()))).map_err(|e| e.to_string())?;
    let app = APP.with(|a| a.borrow_mut().take()).ok_or("La ventana no tiene la interfaz.")?;
    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    let window = window.clone();
    Ok(Home {
        window: HWND(hwnd.0 as *mut _),
        app,
        profile: profile.to_path_buf(),
        fullscreen: Box::new(move |on| drop(window.set_fullscreen(on))),
    })
}

fn open(home: Rc<Home>, id: &str, url: &str, state: Rc<State>, done: Rc<dyn Fn(Outcome)>) {
    let turn = TURN.get() + 1;
    TURN.set(turn);
    OPENING.with(|o| drop(o.borrow_mut().insert(id.to_string(), (turn, Vec::new()))));
    let (id, url) = (id.to_string(), url.to_string());
    with_engine(&home.profile.clone(), Box::new(move |engine| {
        let engine = match engine {
            Ok(engine) => engine,
            Err(e) => return give_up(&id, turn, &done, e),
        };
        build(&engine, home, &id.clone(), state, move |built| match built {
            Ok(page) => {
                let Some(waiting) = opened(&id, turn) else {
                    // La cerraron antes de que terminara de abrirse.
                    discard(&page);
                    return done(Err("La página se cerró antes de abrirse.".into()));
                };
                PAGES.with(|p| p.borrow_mut().insert(id.clone(), page.clone()));
                for ask in waiting {
                    ask(&page);
                }
                // Si mientras tanto le pidieron ir a otro lado, ya está yendo.
                if page.state.url.borrow().is_empty() && navigable(&url) {
                    go(&page, &url);
                }
                done(Ok(()));
            }
            Err(e) => give_up(&id, turn, &done, e),
        });
    }));
}

/// Lo que le pidieron a la página mientras se abría. `None` si esa apertura ya no es la que vale.
fn opened(id: &str, turn: u32) -> Option<Vec<Later>> {
    OPENING.with(|o| {
        let mut opening = o.borrow_mut();
        opening.get(id).filter(|(now, _)| *now == turn)?;
        opening.remove(id).map(|(_, waiting)| waiting)
    })
}

fn give_up(id: &str, turn: u32, done: &Rc<dyn Fn(Outcome)>, error: String) {
    opened(id, turn);
    done(Err(format!("WebView2 no pudo abrir la página: {error}")));
}

fn engine() -> Option<ICoreWebView2Environment> {
    ENGINE.with(|e| match &*e.borrow() {
        Browser::On(engine) => Some(engine.clone()),
        _ => None,
    })
}

/// Le da a `then` el navegador, arrancándolo si hace falta.
fn with_engine(profile: &Path, then: WithEnvironment) {
    if let Some(engine) = engine() {
        return then(Ok(engine));
    }
    let first = ENGINE.with(|e| {
        let mut engine = e.borrow_mut();
        if let Browser::Starting(waiting) = &mut *engine {
            waiting.push(then);
            return false;
        }
        *engine = Browser::Starting(vec![then]);
        true
    });
    if !first {
        return;
    }
    let started = once(|result: Result<ICoreWebView2Environment, String>| {
        let next = result.as_ref().map_or(Browser::Off, |engine| Browser::On(engine.clone()));
        if let Browser::Starting(waiting) = ENGINE.with(|e| e.replace(next)) {
            for then in waiting {
                then(result.clone());
            }
        }
    });
    let finish = started.clone();
    let handler = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |result, engine| {
        finish(result.and_then(|()| engine.ok_or_else(|| E_POINTER.into())).map_err(|e| e.message()));
        Ok(())
    }));
    if let Err(e) = unsafe { CreateCoreWebView2EnvironmentWithOptions(None, &HSTRING::from(profile.as_os_str()), &options(), &handler) } {
        started(Err(e.message()));
    }
}

fn options() -> ICoreWebView2EnvironmentOptions {
    let options = CoreWebView2EnvironmentOptions::default();
    let mut lang = [0u16; MAX_LOCALE_NAME as usize];
    // SAFETY: `lang` vive hasta el final, y estas opciones se llenan antes de que las vea nadie.
    unsafe {
        LCIDToLocaleName(u32::from(GetUserDefaultUILanguage()), Some(&mut lang), LOCALE_ALLOW_NEUTRAL_NAMES);
        options.set_additional_browser_arguments(ARGS.to_string());
        options.set_are_browser_extensions_enabled(false);
        options.set_language(String::from_utf16_lossy(&lang[..lang.iter().position(|c| *c == 0).unwrap_or(0)]));
    }
    options.into()
}

/// La ventana hija, el WebView2 adentro, y el script puesto: recién ahí puede navegar.
fn build(engine: &ICoreWebView2Environment, home: Rc<Home>, id: &str, state: Rc<State>, done: impl FnOnce(Result<Page, String>) + 'static) {
    let made = unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("STATIC"),
            None,
            WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            0,
            0,
            FIRST_SIZE.0,
            FIRST_SIZE.1,
            Some(home.window),
            None,
            None,
            None,
        )
    };
    let host = match made {
        Ok(host) => host,
        Err(e) => return done(Err(e.message())),
    };
    // Hasta que la interfaz diga dónde va, no se ve.
    unsafe { SetWindowRgn(host, Some(CreateRectRgn(0, 0, 0, 0)), false) };
    let done = once(move |built: Result<Page, String>| {
        if built.is_err() {
            let _ = unsafe { DestroyWindow(host) };
        }
        done(built);
    });
    let (id, finish) = (id.to_string(), done.clone());
    let handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |result, controller| {
        let page = result.and_then(|()| {
            let controller = controller.ok_or_else(|| windows::core::Error::from(E_POINTER))?;
            let core = unsafe { controller.CoreWebView2()? };
            unsafe { controller.SetBounds(RECT { left: 0, top: 0, right: FIRST_SIZE.0, bottom: FIRST_SIZE.1 })? };
            Ok(Page { host, controller, core, home, state })
        });
        let page = match page {
            Ok(page) => page,
            Err(e) => {
                finish(Err(e.message()));
                return Ok(());
            }
        };
        if let Err(e) = listen(&page, &id) {
            finish(Err(e.message()));
            return Ok(());
        }
        let ready = page.clone();
        inject(&page, &id, move |()| finish(Ok(ready)));
        Ok(())
    }));
    if let Err(e) = unsafe { engine.CreateCoreWebView2Controller(host, &handler) } {
        done(Err(e.message()));
    }
}

/// Pone el script de la página en cada documento que cargue, en lugar del que había.
fn inject(page: &Page, id: &str, done: impl FnOnce(()) + 'static) {
    let turn = page.state.script_turn.get() + 1;
    page.state.script_turn.set(turn);
    if let Some(old) = page.state.script_id.take() {
        let _ = unsafe { page.core.RemoveScriptToExecuteOnDocumentCreated(&HSTRING::from(old)) };
    }
    // WebView2 lo corre también en los iframes, y ahí no es la página. Y como acá el script es de
    // una sola, ya dice cuál: lo que cuente desde el principio llega sin esperar a nadie.
    let source = format!(
        "(() => {{ if (window !== window.top) return;\n{BRIDGE}\nwindow.__controlcodeHost?.open({id:?});\n{}\n}})();",
        page.state.script.borrow()
    );
    let (state, core, done) = (page.state.clone(), page.core.clone(), once(done));
    let finish = done.clone();
    let handler = AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(move |result, script| {
        if result.is_ok() {
            if state.script_turn.get() == turn {
                *state.script_id.borrow_mut() = Some(script);
            } else {
                // Mientras se ponía, lo volvieron a cambiar.
                let _ = unsafe { core.RemoveScriptToExecuteOnDocumentCreated(&HSTRING::from(script)) };
            }
        }
        finish(());
        Ok(())
    }));
    if unsafe { page.core.AddScriptToExecuteOnDocumentCreated(&HSTRING::from(source), &handler) }.is_err() {
        done(());
    }
}

/// Cambia lo que se inyecta, desde el próximo documento de la página.
pub fn set_script(id: &str, script: &str, done: impl FnOnce(()) + 'static) -> Outcome {
    let (name, script) = (id.to_string(), script.to_string());
    soon(id, move |page| {
        *page.state.script.borrow_mut() = script;
        inject(page, &name, done);
    })
}

// ── Lo que le pasa a la página ───────────────────────────────────────

/// Le engancha todo lo que hace de navegador. Lo que la versión de WebView2 instalada no tenga, se
/// saltea: se pierde eso y no la página.
fn listen(page: &Page, id: &str) -> windows::core::Result<()> {
    let Page { controller, core, .. } = page;
    let mut token = 0i64;
    // SAFETY (todo lo de abajo): llamadas a COM en el hilo que creó estos objetos, y cada `&handler`
    // queda referenciado por WebView2 mientras la página viva.
    unsafe {
        let settings = core.Settings()?;
        settings.SetIsWebMessageEnabled(true)?;
        settings.SetAreDevToolsEnabled(true)?;
        // El zoom lo lleva la app: si Ctrl+rueda lo cambiara por su cuenta, la barra mentiría.
        settings.SetIsZoomControlEnabled(false)?;

        let (name, state) = (id.to_string(), page.state.clone());
        let handler = SourceChangedEventHandler::create(Box::new(move |core, _| {
            if let Some(core) = core {
                let url = text(|out| core.Source(out));
                *state.url.borrow_mut() = url.clone();
                emit(&name, Event::Url { url });
                history_changed(&name, &core);
            }
            Ok(())
        }));
        core.add_SourceChanged(&handler, &mut token)?;

        let name = id.to_string();
        let handler = DocumentTitleChangedEventHandler::create(Box::new(move |core, _| {
            if let Some(core) = core {
                emit(&name, Event::Title { title: text(|out| core.DocumentTitle(out)) });
            }
            Ok(())
        }));
        core.add_DocumentTitleChanged(&handler, &mut token)?;

        let name = id.to_string();
        let handler = HistoryChangedEventHandler::create(Box::new(move |core, _| {
            if let Some(core) = core {
                history_changed(&name, &core);
            }
            Ok(())
        }));
        core.add_HistoryChanged(&handler, &mut token)?;

        // WebView2 no dice cuánto falta: la barra avanza por las etapas de la carga.
        let name = id.to_string();
        let handler = NavigationStartingEventHandler::create(Box::new(move |_, _| {
            emit(&name, Event::Load { loading: true });
            emit(&name, Event::Progress { value: 0.15 });
            Ok(())
        }));
        core.add_NavigationStarting(&handler, &mut token)?;
        let name = id.to_string();
        let handler = ContentLoadingEventHandler::create(Box::new(move |_, _| {
            emit(&name, Event::Progress { value: 0.5 });
            Ok(())
        }));
        core.add_ContentLoading(&handler, &mut token)?;
        let name = id.to_string();
        let handler = NavigationCompletedEventHandler::create(Box::new(move |core, _| {
            emit(&name, Event::Progress { value: 1.0 });
            emit(&name, Event::Load { loading: false });
            if let Some(core) = core {
                history_changed(&name, &core);
            }
            Ok(())
        }));
        core.add_NavigationCompleted(&handler, &mut token)?;

        let name = id.to_string();
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let said = envelope(&text(|out| args.TryGetWebMessageAsString(out)));
            if let Some((_, message)) = said.filter(|(view, _)| *view == name) {
                emit(&name, Event::Message { message });
            }
            Ok(())
        }));
        core.add_WebMessageReceived(&handler, &mut token)?;

        let name = id.to_string();
        let handler = NewWindowRequestedEventHandler::create(Box::new(move |_, args| args.map_or(Ok(()), |args| on_new_window(&name, &args))));
        core.add_NewWindowRequested(&handler, &mut token)?;

        let name = id.to_string();
        let handler = WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
            emit(&name, Event::Closed);
            Ok(())
        }));
        core.add_WindowCloseRequested(&handler, &mut token)?;

        let (name, state) = (id.to_string(), page.state.clone());
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(args) = args {
                args.ProcessFailedKind(&mut kind)?;
            }
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                // Se fue el navegador, con todas sus páginas: la próxima arranca otro (ver `history`).
                state.dead.set(true);
                ENGINE.with(|e| {
                    let mut engine = e.borrow_mut();
                    if matches!(*engine, Browser::On(_)) {
                        *engine = Browser::Off;
                    }
                });
                emit(&name, Event::Crashed);
            } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                emit(&name, Event::Crashed);
            }
            Ok(())
        }));
        core.add_ProcessFailed(&handler, &mut token)?;

        let name = id.to_string();
        let handler = ContainsFullScreenElementChangedEventHandler::create(Box::new(move |core, _| {
            let Some((page, core)) = page_of(&name).zip(core) else { return Ok(()) };
            let on = flag(|out| core.ContainsFullScreenElement(out));
            page.state.fullscreen.set(on);
            (page.home.fullscreen)(on);
            settle(&page);
            Ok(())
        }));
        core.add_ContainsFullScreenElementChanged(&handler, &mut token)?;

        let (name, state) = (id.to_string(), page.state.clone());
        let handler = FocusChangedEventHandler::create(Box::new(move |_, _| {
            state.focused.set(true);
            // Preguntar también olvida los clicks de antes, hechos en la interfaz.
            state.middle.set(GetAsyncKeyState(i32::from(VK_MBUTTON.0)) < 0);
            emit(&name, Event::Focus);
            Ok(())
        }));
        controller.add_GotFocus(&handler, &mut token)?;
        let state = page.state.clone();
        let handler = FocusChangedEventHandler::create(Box::new(move |_, _| {
            state.focused.set(false);
            Ok(())
        }));
        controller.add_LostFocus(&handler, &mut token)?;

        let name = id.to_string();
        let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| args.map_or(Ok(()), |args| on_key(&name, &args))));
        controller.add_AcceleratorKeyPressed(&handler, &mut token)?;

        if let Ok(controller) = controller.cast::<ICoreWebView2Controller3>() {
            let name = id.to_string();
            let handler = RasterizationScaleChangedEventHandler::create(Box::new(move |_, _| {
                if let Some(page) = page_of(&name) {
                    settle(&page);
                }
                Ok(())
            }));
            controller.add_RasterizationScaleChanged(&handler, &mut token)?;
        }

        if let Ok(core) = core.cast::<ICoreWebView2_2>() {
            let name = id.to_string();
            let handler = DOMContentLoadedEventHandler::create(Box::new(move |_, _| {
                emit(&name, Event::Progress { value: 0.8 });
                Ok(())
            }));
            core.add_DOMContentLoaded(&handler, &mut token)?;

            let (name, state) = (id.to_string(), page.state.clone());
            let handler = WebResourceResponseReceivedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args.filter(|_| state.watched.get()) else { return Ok(()) };
                let (request, response) = (args.Request()?, args.Response()?);
                let mut status = 0;
                response.StatusCode(&mut status)?;
                let kind = response.Headers().map(|headers| text(|out| headers.GetHeader(w!("content-type"), out))).unwrap_or_default();
                emit(&name, Event::Response {
                    url: text(|out| request.Uri(out)),
                    status: u32::try_from(status).unwrap_or(0),
                    mime: kind.split(';').next().unwrap_or("").trim().to_string(),
                });
                Ok(())
            }));
            core.add_WebResourceResponseReceived(&handler, &mut token)?;
        }

        if let Ok(core) = core.cast::<ICoreWebView2_4>() {
            let name = id.to_string();
            let handler = DownloadStartingEventHandler::create(Box::new(move |_, args| args.map_or(Ok(()), |args| on_download(&name, &args))));
            core.add_DownloadStarting(&handler, &mut token)?;
        }

        // Un servidor de desarrollo con https se firma solo el certificado: en esta máquina se
        // acepta. Afuera, no: queda el aviso del motor.
        if let Ok(core) = core.cast::<ICoreWebView2_14>() {
            let handler = ServerCertificateErrorDetectedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args.filter(|args| is_local(&name_of(&text(|out| args.RequestUri(out))))) {
                    args.SetAction(COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_ALWAYS_ALLOW)?;
                }
                Ok(())
            }));
            core.add_ServerCertificateErrorDetected(&handler, &mut token)?;
        }

        if let Ok(core) = core.cast::<ICoreWebView2_15>() {
            let (name, icons) = (id.to_string(), core.clone());
            let handler = FaviconChangedEventHandler::create(Box::new(move |_, _| {
                let name = name.clone();
                let handler = GetFaviconCompletedHandler::create(Box::new(move |result, stream| {
                    if let Some(png) = result.ok().and(stream).and_then(|s| read_stream(&s).ok()).filter(|png| !png.is_empty()) {
                        emit(&name, Event::Icon { png });
                    }
                    Ok(())
                }));
                icons.GetFavicon(COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG, &handler)
            }));
            core.add_FaviconChanged(&handler, &mut token)?;
        }

        // `mailto:`, `slack:`, `vscode:`… los abre el sistema, y solo si los tocó alguien: lo
        // pregunta la app, con su aviso.
        if let Ok(core) = core.cast::<ICoreWebView2_18>() {
            let name = id.to_string();
            let handler = LaunchingExternalUriSchemeEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                args.SetCancel(true)?;
                if flag(|out| args.IsUserInitiated(out)) {
                    emit(&name, Event::External { url: text(|out| args.Uri(out)) });
                }
                Ok(())
            }));
            core.add_LaunchingExternalUriScheme(&handler, &mut token)?;
        }
    }
    Ok(())
}

fn history_changed(id: &str, core: &ICoreWebView2) {
    let (back, forward) = unsafe { (flag(|out| core.CanGoBack(out)), flag(|out| core.CanGoForward(out))) };
    emit(id, Event::History { back, forward });
}

/// Una página abre otra (`window.open`, `target=_blank`, Ctrl+click).
///
/// La que pide un tamaño es un pop-up —los inicios de sesión de Google, GitHub y demás— y queda en
/// manos de WebView2, que le abre su ventana con la dirección a la vista. El resto va en una tab de
/// la app que adopta a la página nueva. En los dos casos sigue vivo `window.opener`, que es como
/// esos inicios de sesión le devuelven el resultado a la página.
fn on_new_window(opener: &str, args: &ICoreWebView2NewWindowRequestedEventArgs) -> windows::core::Result<()> {
    let url = unsafe { text(|out| args.Uri(out)) };
    if external(&url) {
        unsafe { args.SetHandled(true)? };
        if unsafe { flag(|out| args.IsUserInitiated(out)) } {
            emit(opener, Event::External { url });
        }
        return Ok(());
    }
    let Some((page, engine)) = page_of(opener).zip(engine()) else { return Ok(()) };
    // Ctrl+click o el botón del medio: en otra tab, sin dejar esta. WebView2 no dice con qué se
    // pidió, y para cuando avisa el botón ya se soltó: distinto de cero es "se apretó desde la
    // última vez que se preguntó".
    let pressed = |key: VIRTUAL_KEY| unsafe { GetAsyncKeyState(i32::from(key.0)) };
    let (ctrl, middle) = (pressed(VK_CONTROL) < 0, pressed(VK_MBUTTON) != 0 || page.state.middle.take());
    if (ctrl || middle) && navigable(&url) {
        unsafe { args.SetHandled(true)? };
        emit(opener, Event::NewTab { url, adopt: None, background: true });
        return Ok(());
    }
    if unsafe { args.WindowFeatures().is_ok_and(|f| flag(|out| f.HasSize(out))) } {
        return Ok(());
    }
    // Crear la nueva tarda: el pedido queda en pausa, y la página que la abrió, esperando.
    let deferral = unsafe { args.GetDeferral()? };
    let (args, opener, id) = (args.clone(), opener.to_string(), new_id());
    let state = Rc::new(State::default());
    *state.script.borrow_mut() = page.state.script.borrow().clone();
    // Del mismo tamaño que la que la abre, hasta que tenga su tab.
    *state.place.borrow_mut() = page.state.place.borrow().clone().map(|place| Place { visible: None, ..place });
    build(&engine, page.home.clone(), &id.clone(), state, move |built| {
        if let Ok(page) = built {
            settle(&page);
            if unsafe { args.SetNewWindow(&page.core).and_then(|()| args.SetHandled(true)) }.is_ok() {
                PAGES.with(|p| p.borrow_mut().insert(id.clone(), page));
                // Antes de soltar el pedido: lo primero que cuente la nueva ya tiene que tener dueño.
                emit(&opener, Event::NewTab { url, adopt: Some(id), background: false });
            } else {
                discard(&page);
            }
        }
        let _ = unsafe { deferral.Complete() };
    });
    Ok(())
}

/// Va a Descargas, con un nombre que no pisa nada: es lo que hace WebView2. La app pone el aviso.
fn on_download(id: &str, args: &ICoreWebView2DownloadStartingEventArgs) -> windows::core::Result<()> {
    unsafe { args.SetHandled(true)? };
    let download = unsafe { args.DownloadOperation()? };
    let id = id.to_string();
    // Alguien tiene que tenerla hasta que termine, para que avise.
    let held = Cell::new(Some(download.clone()));
    let handler = StateChangedEventHandler::create(Box::new(move |download, _| {
        let Some(download) = download else { return Ok(()) };
        let mut state = COREWEBVIEW2_DOWNLOAD_STATE::default();
        unsafe { download.State(&mut state)? };
        if state != COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
            let path = unsafe { text(|out| download.ResultFilePath(out)) };
            emit(&id, Event::Download { path, ok: state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED });
            held.take();
        }
        Ok(())
    }));
    let mut token = 0i64;
    unsafe { download.add_StateChanged(&handler, &mut token) }
}

fn on_key(id: &str, args: &ICoreWebView2AcceleratorKeyPressedEventArgs) -> windows::core::Result<()> {
    let (mut kind, mut key) = (COREWEBVIEW2_KEY_EVENT_KIND::default(), 0u32);
    unsafe {
        args.KeyEventKind(&mut kind)?;
        args.VirtualKey(&mut key)?;
    }
    if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN {
        return Ok(());
    }
    let down = |key: VIRTUAL_KEY| unsafe { GetKeyState(i32::from(key.0)) } < 0;
    if let Some(shortcut) = shortcut_of(key, down(VK_CONTROL), down(VK_SHIFT), down(VK_MENU)) {
        unsafe { args.SetHandled(true)? };
        emit(id, Event::Shortcut { shortcut });
    }
    Ok(())
}

// ── Dónde está ───────────────────────────────────────────────────────

/// Cuántos píxeles físicos mide uno CSS de la interfaz. Sale de su propia vista: además del
/// monitor cuenta el tamaño de texto que la persona eligió en Windows.
fn scale_of(home: &Home) -> f64 {
    let (mut scale, mut zoom) = (0.0, 1.0);
    let known = home.app.cast::<ICoreWebView2Controller3>().and_then(|app| unsafe { app.RasterizationScale(&mut scale) });
    if known.is_err() || scale <= 0.0 {
        scale = f64::from(unsafe { GetDpiForWindow(home.window) }.max(96)) / 96.0;
    }
    let _ = unsafe { home.app.ZoomFactor(&mut zoom) };
    if zoom > 0.0 { scale * zoom } else { scale }
}

pub fn place(id: &str, place: &Place) {
    let place = place.clone();
    let _ = soon(id, move |page| {
        *page.state.place.borrow_mut() = Some(place);
        settle(page);
    });
}

/// Acomoda la página donde le toca.
fn settle(page: &Page) {
    let scale = scale_of(&page.home);
    page.state.scale.set(scale);
    if page.state.fullscreen.get() {
        // Un video a pantalla completa ocupa el monitor, esté donde esté la tab.
        let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        let known = unsafe { GetMonitorInfoW(MonitorFromWindow(page.home.window, MONITOR_DEFAULTTONEAREST), &mut info) };
        if known.as_bool() {
            let RECT { left, top, right, bottom } = info.rcMonitor;
            move_to(page, [0, 0, right - left, bottom - top]);
            unsafe { SetWindowRgn(page.host, None, true) };
        }
        return;
    }
    let Some(place) = page.state.place.borrow().clone() else { return };
    let (bounds, parts) = place.physical(scale);
    if place.zoom > 0.0 {
        let mut now = 0.0;
        if unsafe { page.controller.ZoomFactor(&mut now) }.is_err() || (now - place.zoom).abs() > 0.001 {
            let _ = unsafe { page.controller.SetZoomFactor(place.zoom) };
        }
    }
    move_to(page, bounds);
    // SAFETY: las regiones de paso se borran acá; de la última se hace cargo la ventana.
    unsafe {
        let region = CreateRectRgn(0, 0, 0, 0);
        for [left, top, right, bottom] in &parts {
            let part = CreateRectRgn(*left, *top, *right, *bottom);
            CombineRgn(Some(region), Some(region), Some(part), RGN_OR);
            let _ = DeleteObject(part.into());
        }
        SetWindowRgn(page.host, Some(region), true);
    }
    // Se fue de la vista con el teclado tomado: sin esto, lo que se escriba en la terminal que la
    // reemplaza seguiría yendo a la página.
    if parts.is_empty() && page.state.focused.get() {
        blur(page);
    }
}

fn move_to(page: &Page, [x, y, width, height]: [i32; 4]) {
    let (width, height) = (width.max(1), height.max(1));
    unsafe {
        let _ = SetWindowPos(page.host, Some(HWND_TOP), x, y, width, height, SWP_NOACTIVATE);
        let _ = page.controller.SetBounds(RECT { left: 0, top: 0, right: width, bottom: height });
    }
}

/// La ventana de la app se movió. WebView2 no se entera solo, y abriría los desplegables donde
/// estaba antes; y si cambió de monitor, puede ser otra la escala.
pub fn window_moved() {
    let pages: Vec<Page> = PAGES.with(|p| p.borrow().values().cloned().collect());
    for page in pages {
        let _ = unsafe { page.controller.NotifyParentWindowPositionChanged() };
        if page.state.scale.get() > 0.0 && (scale_of(&page.home) - page.state.scale.get()).abs() > 0.001 {
            settle(&page);
        }
    }
}

// ── Lo que se le pide ────────────────────────────────────────────────

/// Contar las respuestas de la página. Solo con el panel de debug abierto: un servidor de
/// desarrollo sirve cientos de módulos por carga.
pub fn watch(id: &str, on: bool) -> Outcome {
    soon(id, move |page| page.state.watched.set(on))
}

fn go(page: &Page, url: &str) {
    *page.state.url.borrow_mut() = url.to_string();
    let _ = unsafe { page.core.Navigate(&HSTRING::from(url)) };
}

pub fn navigate(id: &str, url: &str) -> Outcome {
    if let Some(page) = page_of(id).filter(|p| p.state.dead.get()) {
        return revive(id, &page, url);
    }
    let url = url.to_string();
    soon(id, move |page| go(page, &url))
}

/// -1 atrás, 1 adelante, 0 recargar.
pub fn history(id: &str, delta: i32) -> Outcome {
    if let Some(page) = page_of(id).filter(|p| p.state.dead.get()) {
        let url = page.state.url.borrow().clone();
        return revive(id, &page, &url);
    }
    with(id, |page| unsafe {
        match delta {
            0 => page.core.Reload(),
            d if d < 0 => page.core.GoBack(),
            _ => page.core.GoForward(),
        }
    })
}

/// Abre de nuevo, en el mismo lugar, una página a la que se le cayó el navegador.
fn revive(id: &str, page: &Page, url: &str) -> Outcome {
    PAGES.with(|p| p.borrow_mut().remove(id));
    discard(page);
    let state = page.state.clone();
    state.script_id.take();
    state.url.take();
    state.dead.set(false);
    state.focused.set(false);
    state.fullscreen.set(false);
    let name = id.to_string();
    open(page.home.clone(), id, url, state, once(move |opened: Outcome| {
        if opened.is_err() {
            emit(&name, Event::Crashed);
        }
    }));
    soon(id, settle)
}

pub fn stop(id: &str) -> Outcome {
    with(id, |p| unsafe { p.core.Stop() })
}

pub fn focus(id: &str) -> Outcome {
    soon(id, |p| drop(unsafe { p.controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) }))
}

/// El teclado vuelve a la interfaz.
fn blur(page: &Page) {
    let _ = unsafe { page.home.app.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) };
}

pub fn release_focus(id: &str) -> Outcome {
    with(id, |p| {
        if p.state.focused.get() {
            blur(p);
        }
        Ok(())
    })
}

/// Le entrega un mensaje de la app al runtime de la página.
pub fn post(id: &str, message: &Value) -> Outcome {
    run(id, &format!("window.__controlcodeHost&&window.__controlcodeHost.deliver({message})"))
}

fn run(id: &str, js: &str) -> Outcome {
    with(id, |p| unsafe { p.core.ExecuteScript(&HSTRING::from(js), None) })
}

/// Las herramientas de desarrollo del motor, en su propia ventana. Abiertas, pasan adelante.
pub fn devtools(id: &str) -> Outcome {
    with(id, |p| unsafe { p.core.OpenDevToolsWindow() })
}

/// Busca en la página. Con `text` vacío, saca lo resaltado.
pub fn find(id: &str, text: &str, forward: bool) -> Outcome {
    let Ok(finder) = with(id, |p| unsafe { p.core.cast::<ICoreWebView2_28>()?.Find() }) else {
        // Un WebView2 de antes de que existiera la búsqueda: la de la página, que no resalta todas.
        let js = if text.is_empty() {
            "getSelection()?.removeAllRanges()".to_string()
        } else {
            format!("window.find({}, false, {}, true)", json!(text), !forward)
        };
        return run(id, &js);
    };
    with(id, |p| unsafe {
        if text.is_empty() {
            p.state.search.borrow_mut().clear();
            return finder.Stop();
        }
        if *p.state.search.borrow() == text {
            return if forward { finder.FindNext() } else { finder.FindPrevious() };
        }
        *p.state.search.borrow_mut() = text.to_string();
        let options = p.core.cast::<ICoreWebView2_2>()?.Environment()?.cast::<ICoreWebView2Environment15>()?.CreateFindOptions()?;
        options.SetFindTerm(&HSTRING::from(text))?;
        options.SetShouldHighlightAllMatches(true)?;
        // La barra de búsqueda es la de la app.
        options.SetSuppressDefaultFindDialog(true)?;
        let handler = FindStartCompletedHandler::create(Box::new(|_| Ok(())));
        finder.Start(&options, &handler)
    })
}

/// Por el protocolo de las herramientas de desarrollo y no con `CapturePreview`: sale también con
/// la página recortada entera, detrás de otra tab.
pub fn capture(id: &str, done: crate::preview::snapshot::Done) -> Outcome {
    with(id, |p| {
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, reply| {
            done(result.map_err(|e| e.message()).and_then(|()| png_of(&reply)));
            Ok(())
        }));
        unsafe { p.core.CallDevToolsProtocolMethod(w!("Page.captureScreenshot"), w!(r#"{"format":"png"}"#), &handler) }
    })
}

fn png_of(reply: &str) -> Result<Vec<u8>, String> {
    let reply: Value = serde_json::from_str(reply).map_err(|e| e.to_string())?;
    let data = reply["data"].as_str().ok_or("WebView2 no devolvió la captura.")?;
    base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())
}

// ── Cookies ──────────────────────────────────────────────────────────

fn with_cookies(id: &str, url: &str, done: impl FnOnce(&ICoreWebView2CookieManager, Vec<ICoreWebView2Cookie>) + 'static) -> Outcome {
    with(id, |p| unsafe {
        let manager = p.core.cast::<ICoreWebView2_2>()?.CookieManager()?;
        let owner = manager.clone();
        let handler = GetCookiesCompletedHandler::create(Box::new(move |result, list| {
            let mut found = Vec::new();
            if let (Ok(()), Some(list)) = (result, list) {
                let mut count = 0;
                list.Count(&mut count)?;
                found.extend((0..count).filter_map(|i| list.GetValueAtIndex(i).ok()));
            }
            done(&owner, found);
            Ok(())
        }));
        manager.GetCookies(&HSTRING::from(url), &handler)
    })
}

/// Las cookies que el navegador le manda a `url`, también las que la página no puede leer.
pub fn cookies(id: &str, url: &str, done: impl FnOnce(Vec<Cookie>) + 'static) -> Outcome {
    with_cookies(id, url, move |_, found| {
        let list = found.iter().map(|c| unsafe {
            let mut expires = -1.0;
            let lasts = !flag(|out| c.IsSession(out)) && c.Expires(&mut expires).is_ok();
            Cookie {
                name: text(|out| c.Name(out)),
                value: text(|out| c.Value(out)),
                path: Some(text(|out| c.Path(out))),
                http_only: flag(|out| c.IsHttpOnly(out)),
                secure: flag(|out| c.IsSecure(out)),
                expires_at: lasts.then_some(expires as i64),
            }
        });
        done(list.collect());
    })
}

/// Borra las cookies `name` de `url`, también la que la página no ve. Sin nombre, todas.
pub fn delete_cookies(id: &str, url: &str, name: Option<String>, done: impl FnOnce(()) + 'static) -> Outcome {
    with_cookies(id, url, move |manager, found| {
        for cookie in found {
            if name.as_deref().is_none_or(|name| unsafe { text(|out| cookie.Name(out)) } == name) {
                let _ = unsafe { manager.DeleteCookie(&cookie) };
            }
        }
        done(());
    })
}

// ── Cerrar ───────────────────────────────────────────────────────────

pub fn close(id: &str) {
    OPENING.with(|o| o.borrow_mut().remove(id));
    if let Some(page) = PAGES.with(|p| p.borrow_mut().remove(id)) {
        if page.state.focused.get() {
            blur(&page);
        }
        if page.state.fullscreen.get() {
            (page.home.fullscreen)(false);
        }
        discard(&page);
    }
}

fn discard(page: &Page) {
    unsafe {
        let _ = page.controller.Close();
        let _ = DestroyWindow(page.host);
    }
}
