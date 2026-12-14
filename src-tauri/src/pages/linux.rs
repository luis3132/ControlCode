//! Las páginas del navegador en Linux: una vista de WebKitGTK por tab, encima de la interfaz.
//!
//! ## Cómo conviven con la app
//!
//! La interfaz es ella misma una vista de WebKit que ocupa toda la ventana. Un `GtkOverlay` la
//! deja abajo y pone las páginas arriba, cada una donde la interfaz dice que está su tab. Lo
//! que de la app va por encima de la página (un menú, un diálogo, otra tab) se le RECORTA: ahí
//! la página no se pinta (el `clip` de su `draw`) ni recibe el mouse (la región de entrada de
//! su ventana), y lo que se ve y se toca es la app de abajo.
//!
//! No es un `Webview` de Tauri (`Window::add_child`): en Linux los apila dentro de la misma
//! caja, sin poder ubicarlos, y con dos la ventana deja de ser una `WebviewWindow`.
//!
//! Todo corre en el hilo de GTK, y lo que pasa se avisa por un `Sink`.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use gtk::cairo::{Context, RectangleInt, Region};
use gtk::gdk;
use gtk::glib;
use gtk::prelude::*;
use webkit2gtk::{
    CookieManagerExt, CookiePersistentStorage, DownloadExt, FindControllerExt, FindOptions, LoadEvent, NetworkError,
    NavigationPolicyDecision, NavigationPolicyDecisionExt, NavigationType, PermissionRequestExt, PolicyDecisionExt,
    PluginError, PolicyDecisionType, PolicyError, ResponsePolicyDecision, ResponsePolicyDecisionExt, SettingsExt, URIRequestExt, URIResponseExt,
    UserContentInjectedFrames, UserContentManager, UserContentManagerExt, UserScript, UserScriptInjectionTime, WebContext,
    WebContextExt, WebInspectorExt, WebResourceExt, WebView, WebViewExt, WebsiteDataManager, WebsiteDataManagerExt, WindowPropertiesExt,
};

use super::model::{external, failure_page, host_of, is_local, name_of, navigable, new_id, unique_path, Cookie, Event, Place, Rect, Shortcut, BRIDGE, CHANNEL};

pub const SUPPORTED: bool = true;
/// La página deja pasar el click a la app donde no es para ella (ver `apply_input`).
pub const CLICK_THROUGH: bool = true;

/// A quién contarle lo que pasa en las páginas.
pub type Sink = Rc<dyn Fn(&str, Event)>;

#[derive(Clone)]
struct Page {
    view: WebView,
    overlay: gtk::Overlay,
    shape: Rc<RefCell<Shape>>,
    /// La primera página de su familia. Las que abre otra comparten con ella el canal de
    /// mensajes, así que solo se le cree a un mensaje que diga ser de alguien de la familia.
    family: String,
    watched: Rc<Cell<bool>>,
}

/// Dónde está la página y qué se ve de ella, en píxeles lógicos de GTK (los CSS de la app).
#[derive(Default)]
struct Shape {
    bounds: Rect,
    /// Lo visible, relativo a la página. Vacío = no se ve nada, pero sigue viva.
    parts: Vec<Rect>,
    /// Recibe el mouse donde se ve.
    interactive: bool,
    /// Un video a pantalla completa ocupa la ventana entera, esté donde esté la tab.
    fullscreen: bool,
}

thread_local! {
    static PAGES: RefCell<HashMap<String, Page>> = RefCell::new(HashMap::new());
    /// El perfil del navegador, uno para todas las páginas: entrar en un sitio vale para todas.
    static PROFILE: RefCell<Option<WebContext>> = const { RefCell::new(None) };
    static SINK: RefCell<Option<Sink>> = const { RefCell::new(None) };
}

fn emit(id: &str, event: Event) {
    let sink = SINK.with(|s| s.borrow().clone());
    if let Some(sink) = sink {
        sink(id, event);
    }
}

fn with<T>(id: &str, f: impl FnOnce(&Page) -> T) -> Result<T, String> {
    // Un clon (son referencias) y no el préstamo: varias de estas llamadas disparan señales de
    // GTK en el acto, y esas vuelven a entrar acá.
    let page = PAGES.with(|p| p.borrow().get(id).cloned());
    page.map(|p| f(&p)).ok_or_else(|| "Esa página ya no está abierta.".to_string())
}

pub fn set_sink(sink: Sink) {
    SINK.with(|s| *s.borrow_mut() = Some(sink));
}

fn is_open(id: &str) -> bool {
    PAGES.with(|p| p.borrow().contains_key(id))
}

/// Abre la página `id` en esa ventana de la app.
pub fn open_in<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, profile: &Path, id: &str, url: &str, script: &str, done: impl FnOnce(Result<(), String>) + 'static) {
    done(window.default_vbox().map_err(|e| e.to_string()).and_then(|host| open(&host, profile, id, url, script)));
}

/// La ventana de la app se movió: acá las páginas son parte de ella.
pub fn window_moved() {}

/// `host` es la caja donde está la interfaz.
fn open(host: &gtk::Box, profile: &Path, id: &str, url: &str, script: &str) -> Result<(), String> {
    let overlay = overlay_of(host)?;
    if is_open(id) {
        // Una que abrió otra página (ver `on_create`): ya existe, le faltaba dónde mostrarse.
        return Ok(());
    }
    let view = WebView::builder().web_context(&context(profile)).user_content_manager(&scripts(id, script)).build();
    mount(&overlay, id, view.clone(), id);
    if navigable(url) {
        view.load_uri(url);
    }
    Ok(())
}

/// El `GtkOverlay` de la ventana; la primera vez se arma, metiendo adentro a la interfaz.
fn overlay_of(host: &gtk::Box) -> Result<gtk::Overlay, String> {
    let children = host.children();
    if let Some(overlay) = children.iter().find_map(|c| c.downcast_ref::<gtk::Overlay>()) {
        return Ok(overlay.clone());
    }
    let app = children.iter().find(|c| c.is::<WebView>()).ok_or("La ventana no tiene la interfaz.")?.clone();
    let focused = app.has_focus();
    let overlay = gtk::Overlay::new();
    host.remove(&app);
    overlay.add(&app);
    host.pack_start(&overlay, true, true, 0);
    overlay.connect_get_child_position(|overlay, child| {
        PAGES.with(|pages| {
            let pages = pages.borrow();
            let shape = pages.values().find(|p| p.view.upcast_ref::<gtk::Widget>() == child)?.shape.borrow();
            let r = if shape.fullscreen {
                Rect { x: 0.0, y: 0.0, width: overlay.allocated_width().into(), height: overlay.allocated_height().into() }
            } else {
                shape.bounds
            };
            let [x, y, w, h] = r.pixels();
            Some(gdk::Rectangle::new(x, y, w.max(1), h.max(1)))
        })
    });
    overlay.show();
    if focused {
        app.grab_focus();
    }
    Ok(overlay)
}

/// El perfil: cookies, caché y sesiones propias, aparte de las de la interfaz, que quedan
/// guardadas entre arranques.
fn context(dir: &Path) -> WebContext {
    if let Some(context) = PROFILE.with(|p| p.borrow().clone()) {
        return context;
    }
    let path = |name: &str| dir.join(name).to_string_lossy().into_owned();
    let data = WebsiteDataManager::builder().base_data_directory(path("data")).base_cache_directory(path("cache")).build();
    if let Some(cookies) = data.cookie_manager() {
        cookies.set_persistent_storage(&path("cookies.sqlite"), CookiePersistentStorage::Sqlite);
    }
    let context = WebContext::with_website_data_manager(&data);
    context.set_favicon_database_directory(Some(&path("icons")));
    context.connect_download_started(|_, download| {
        let Some(id) = download.web_view().and_then(|v| id_of(&v)) else { return };
        let saved = Rc::new(RefCell::new(None::<PathBuf>));
        let target = saved.clone();
        download.connect_decide_destination(move |download, name| {
            let dir = glib::user_special_dir(glib::UserDirectory::Downloads).unwrap_or_else(std::env::temp_dir);
            let file = unique_path(&dir, name);
            let Ok(uri) = glib::filename_to_uri(&file, None) else { return false };
            download.set_destination(&uri);
            *target.borrow_mut() = Some(file);
            true
        });
        let failed = Rc::new(std::cell::Cell::new(false));
        let mark = failed.clone();
        download.connect_failed(move |_, _| mark.set(true));
        // `finished` llega siempre, también después de un error.
        download.connect_finished(move |_| {
            if let Some(file) = saved.borrow_mut().take() {
                emit(&id, Event::Download { path: file.to_string_lossy().into_owned(), ok: !failed.get() });
            }
        });
    });
    PROFILE.with(|p| *p.borrow_mut() = Some(context.clone()));
    context
}

/// Cambia lo que se inyecta, desde el próximo documento de la página (y de sus parientes, que
/// comparten el script con ella).
pub fn set_script(id: &str, script: &str, done: impl FnOnce(()) + 'static) -> Result<(), String> {
    with(id, |p| {
        if let Some(manager) = p.view.user_content_manager() {
            manager.remove_all_scripts();
            inject(&manager, script);
        }
        done(());
    })
}

fn inject(manager: &UserContentManager, script: &str) {
    manager.add_script(&UserScript::new(
        &format!("{BRIDGE}\n;{script}"),
        UserContentInjectedFrames::TopFrame,
        UserScriptInjectionTime::Start,
        &[],
        &[],
    ));
}

/// El runtime de la app en cada documento, y el canal por donde contesta.
fn scripts(family: &str, script: &str) -> UserContentManager {
    let manager = UserContentManager::new();
    inject(&manager, script);
    let family = family.to_string();
    manager.connect_script_message_received(Some(CHANNEL), move |_, result| {
        let Some((id, message)) = result.js_value().and_then(|v| super::model::envelope(&v.to_string())) else { return };
        if with(&id, |p| p.family == family).unwrap_or(false) {
            emit(&id, Event::Message { message });
        }
    });
    manager.register_script_message_handler(CHANNEL);
    manager
}

fn id_of(view: &WebView) -> Option<String> {
    PAGES.with(|p| p.borrow().iter().find(|(_, p)| &p.view == view).map(|(id, _)| id.clone()))
}

/// Pone la vista en la ventana y le engancha todo lo que hace de navegador.
fn mount(overlay: &gtk::Overlay, id: &str, view: WebView, family: &str) {
    if let Some(settings) = WebViewExt::settings(&view) {
        settings.set_enable_developer_extras(true);
        settings.set_enable_webgl(true);
        settings.set_enable_media_stream(true);
        settings.set_enable_smooth_scrolling(true);
        settings.set_enable_back_forward_navigation_gestures(true);
    }
    let shape = Rc::new(RefCell::new(Shape::default()));

    let clip = shape.clone();
    view.connect_draw(move |view, cr| {
        clip_to(cr, &clip.borrow());
        paint(view, cr);
        glib::Propagation::Stop
    });
    let input = shape.clone();
    view.connect_realize(move |view| apply_input(view, &input.borrow()));

    let name = id.to_string();
    view.connect_uri_notify(move |view| {
        if let Some(url) = view.uri() {
            emit(&name, Event::Url { url: url.into() });
            history_changed(&name, view);
        }
    });
    let name = id.to_string();
    view.connect_title_notify(move |view| emit(&name, Event::Title { title: view.title().unwrap_or_default().into() }));
    let name = id.to_string();
    view.connect_estimated_load_progress_notify(move |view| {
        emit(&name, Event::Progress { value: view.estimated_load_progress() });
    });
    let name = id.to_string();
    view.connect_load_changed(move |view, event| {
        // El documento nuevo todavía no sabe qué página es: hasta que se lo dicen, junta lo que
        // tenga para contar. Se repite al final por si la primera llegó antes que el script.
        if matches!(event, LoadEvent::Committed | LoadEvent::Finished) {
            run(view, &format!("window.__controlcodeHost&&window.__controlcodeHost.open({name:?})"));
        }
        emit(&name, Event::Load { loading: event != LoadEvent::Finished });
        history_changed(&name, view);
    });
    let watched = Rc::new(Cell::new(false));
    let (name, on) = (id.to_string(), watched.clone());
    view.connect_resource_load_started(move |_, resource, _| {
        let (name, on) = (name.clone(), on.clone());
        // Al terminar y no antes: recién ahí se sabe si el panel está mirando, y la respuesta es
        // la última si hubo redirecciones.
        resource.connect_finished(move |resource| {
            let Some(response) = resource.response().filter(|_| on.get()) else { return };
            emit(&name, Event::Response {
                url: resource.uri().unwrap_or_default().into(),
                status: response.status_code(),
                mime: response.mime_type().unwrap_or_default().into(),
            });
        });
    });
    let name = id.to_string();
    view.connect_favicon_notify(move |view| {
        if let Some(png) = view.favicon().and_then(png_of) {
            emit(&name, Event::Icon { png });
        }
    });
    let name = id.to_string();
    view.connect_focus_in_event(move |_, _| {
        emit(&name, Event::Focus);
        glib::Propagation::Proceed
    });
    let name = id.to_string();
    view.connect_key_press_event(move |_, key| match shortcut(key) {
        Some(shortcut) => {
            emit(&name, Event::Shortcut { shortcut });
            glib::Propagation::Stop
        }
        None => glib::Propagation::Proceed,
    });
    let name = id.to_string();
    view.connect_close(move |_| emit(&name, Event::Closed));
    let name = id.to_string();
    view.connect_web_process_terminated(move |_, _| emit(&name, Event::Crashed));

    for (on, full) in [(true, shape.clone()), (false, shape.clone())] {
        let change = move |view: &WebView| {
            full.borrow_mut().fullscreen = on;
            apply_input(view, &full.borrow());
            view.queue_resize();
            // `false`: que además WebKit ponga (o saque) la ventana de pantalla completa.
            false
        };
        if on {
            view.connect_enter_fullscreen(change);
        } else {
            view.connect_leave_fullscreen(change);
        }
    }

    // Lo que una página normal usa sin pedir nada más. La cámara, el micrófono y la ubicación
    // no: se niegan, que es lo que hace WebKit si nadie contesta.
    view.connect_permission_request(|_, request| {
        let allow = request.is::<webkit2gtk::PointerLockPermissionRequest>();
        if allow {
            request.allow();
        }
        allow
    });

    let name = id.to_string();
    view.connect_decide_policy(move |_, decision, kind| decide(&name, decision, kind));
    let (name, kin) = (id.to_string(), family.to_string());
    view.connect_create(move |view, action| on_create(&name, view, action, &kin));
    // Un servidor de desarrollo con https se firma solo el certificado: en esta máquina se
    // acepta. Afuera, no: queda la página de error del motor.
    view.connect_load_failed_with_tls_errors(|view, url, certificate, _| {
        let name = name_of(url);
        if !is_local(&name) {
            return false;
        }
        if let Some(context) = WebViewExt::context(view) {
            context.allow_tls_certificate_for_host(certificate, &name);
            view.load_uri(url);
        }
        true
    });

    // La página de error propia del motor queda en `about:blank`: se pierde a dónde se iba y
    // recargar no sirve. Esta conserva la dirección.
    view.connect_load_failed(|view, _, url, error| {
        let on_purpose = error.matches(NetworkError::Cancelled)
            || error.matches(PolicyError::FrameLoadInterruptedByPolicyChange)
            || error.matches(PluginError::WillHandleLoad);
        if !on_purpose {
            view.load_alternate_html(&failure_page(url, error.message()), url, Some(url));
        }
        true
    });

    overlay.add_overlay(&view);
    let page = Page { view: view.clone(), overlay: overlay.clone(), shape, family: family.to_string(), watched };
    PAGES.with(|p| p.borrow_mut().insert(id.to_string(), page));
    view.show();
}

fn history_changed(id: &str, view: &WebView) {
    emit(id, Event::History { back: view.can_go_back(), forward: view.can_go_forward() });
}

/// Qué hacer con una navegación o una respuesta. `true` = ya se decidió acá.
fn decide(id: &str, decision: &webkit2gtk::PolicyDecision, kind: PolicyDecisionType) -> bool {
    match kind {
        PolicyDecisionType::NavigationAction => {
            let Some(nav) = decision.downcast_ref::<NavigationPolicyDecision>() else { return false };
            let Some(action) = nav.navigation_action() else { return false };
            let Some(url) = action.request().and_then(|r| r.uri()) else { return false };
            let ctrl = action.modifiers() & gdk::ModifierType::CONTROL_MASK.bits() != 0;
            let link = action.navigation_type() == NavigationType::LinkClicked;
            // Ctrl+click o el botón del medio: en otra tab, sin dejar esta.
            if link && navigable(&url) && (action.mouse_button() == 2 || ctrl) {
                emit(id, Event::NewTab { url: url.into(), adopt: None, background: true });
                decision.ignore();
                return true;
            }
            // `mailto:`, `slack:`, `vscode:`… los abre el sistema, y solo si los tocó alguien.
            if external(&url) {
                if action.is_user_gesture() {
                    emit(id, Event::External { url: url.into() });
                }
                decision.ignore();
                return true;
            }
            false
        }
        PolicyDecisionType::Response => {
            let Some(response) = decision.downcast_ref::<ResponsePolicyDecision>() else { return false };
            if response.is_mime_type_supported() {
                return false;
            }
            decision.download();
            true
        }
        _ => false,
    }
}

/// Una página abre otra (`window.open`, `target=_blank`).
///
/// La vista nueva tiene que ser pariente de la que la abre: es lo que mantiene vivo a
/// `window.opener`, que es como los inicios de sesión de Google, GitHub y demás le devuelven el
/// resultado a la página. Un pop-up va en su propia ventana; el resto, en una tab nueva de la
/// app que adopta a esta vista.
fn on_create(opener: &str, parent: &WebView, action: &webkit2gtk::NavigationAction, family: &str) -> Option<gtk::Widget> {
    let view = WebView::builder().related_view(parent).build();
    let url = action.clone().request().and_then(|r| r.uri()).map(String::from).unwrap_or_default();
    let (opener, family) = (opener.to_string(), family.to_string());
    view.connect_ready_to_show(move |view| {
        if let Some((width, height)) = popup_size(&opener, view) {
            popup(&opener, view, width, height);
            return;
        }
        let Ok(overlay) = with(&opener, |p| p.overlay.clone()) else { return };
        let id = new_id();
        mount(&overlay, &id, view.clone(), &family);
        let url = view.uri().map(String::from).unwrap_or_else(|| url.clone());
        emit(&opener, Event::NewTab { url, adopt: Some(id), background: false });
    });
    Some(view.upcast())
}

/// Las medidas de un pop-up, o `None` si es una página más.
///
/// Pedir medidas es pedir una ventana, pero WebKit no dice si se pidieron: a la que no, le pone
/// las suyas —100×100 a un enlace, las de toda la ventana a un `window.open(url)`—, y eso es lo
/// que las distingue.
fn popup_size(opener: &str, view: &WebView) -> Option<(i32, i32)> {
    let wanted = view.window_properties()?.geometry();
    let whole = with(opener, |p| p.overlay.toplevel().map_or(0, |w| w.allocated_width())).ok()?;
    let asked = (wanted.width(), wanted.height()) != (100, 100) && wanted.width() > 0 && wanted.width() < whole;
    asked.then(|| (wanted.width(), wanted.height()))
}

/// Un pop-up de verdad: su ventana, encima de la app, con el título de la página.
fn popup(opener: &str, view: &WebView, width: i32, height: i32) {
    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    let parent = with(opener, |p| p.overlay.toplevel()).ok().flatten().and_then(|w| w.downcast::<gtk::Window>().ok());
    window.set_transient_for(parent.as_ref());
    window.set_default_size(width.clamp(320, 1400), height.clamp(240, 1000));
    window.set_position(gtk::WindowPosition::CenterOnParent);
    // El sitio va en el título: es lo único que dice a quién se le está dando la contraseña.
    let titled = window.downgrade();
    let rename = move |view: &WebView| {
        if let Some(window) = titled.upgrade() {
            let host = view.uri().map(|u| host_of(&u)).unwrap_or_default();
            window.set_title(&format!("{} — {host}", view.title().unwrap_or_default()));
        }
    };
    view.connect_title_notify(rename.clone());
    view.connect_uri_notify(rename);
    let closing = window.downgrade();
    view.connect_close(move |_| {
        if let Some(window) = closing.upgrade() {
            window.close();
        }
    });
    window.add(view);
    window.show_all();
}

/// Solo se pinta lo visible.
fn clip_to(cr: &Context, shape: &Shape) {
    if shape.fullscreen {
        return;
    }
    for part in &shape.parts {
        let [x, y, w, h] = part.pixels();
        cr.rectangle(x.into(), y.into(), w.into(), h.into());
    }
    cr.clip();
}

/// Dibuja la página en `cr`, con el recorte que ya tiene.
///
/// No alcanza con recortar y dejar que GTK siga: envuelve a cada oyente de `draw` en su propio
/// `cairo_save`/`cairo_restore`, así que el recorte se pierde antes de que pinte WebKit. Hay que
/// llamar desde acá al `draw` de su clase, que es lo que GTK haría después.
fn paint(view: &WebView, cr: &Context) {
    use gtk::glib::translate::ToGlibPtr;
    let widget: *mut gtk::ffi::GtkWidget = view.upcast_ref::<gtk::Widget>().to_glib_none().0;
    // SAFETY: `widget` es una vista viva (la tiene prestada quien llama) y todo GtkWidget empieza
    // por el puntero a su clase, que es una GtkWidgetClass.
    unsafe {
        let class = *widget.cast::<*const gtk::ffi::GtkWidgetClass>();
        if let Some(draw) = (*class).draw {
            draw(widget, cr.to_raw_none());
        }
    }
}

/// Solo lo visible recibe el mouse; en el resto, lo recibe la app de abajo.
fn apply_input(view: &WebView, shape: &Shape) {
    // La ventana que el overlay le hace a cada hijo: con recortar esa alcanza, la del propio
    // WebKit está adentro.
    let Some(window) = view.parent_window() else { return };
    let region = Region::create();
    if shape.fullscreen {
        let _ = region.union_rectangle(&RectangleInt::new(0, 0, i32::from(i16::MAX), i32::from(i16::MAX)));
    }
    for part in shape.parts.iter().filter(|_| shape.interactive) {
        let [x, y, w, h] = part.pixels();
        let _ = region.union_rectangle(&RectangleInt::new(x, y, w, h));
    }
    window.input_shape_combine_region(&region, 0, 0);
}

pub fn place(id: &str, place: &Place) {
    let Place { rect: bounds, zoom, interactive, .. } = *place;
    let parts = place.parts();
    let _ = with(id, |page| {
        let (moved, cut) = {
            let mut shape = page.shape.borrow_mut();
            let changes = (shape.bounds != bounds, shape.parts != parts || shape.interactive != interactive);
            shape.interactive = interactive;
            shape.bounds = bounds;
            shape.parts = parts;
            changes
        };
        if zoom > 0.0 && (page.view.zoom_level() - zoom).abs() > 0.001 {
            page.view.set_zoom_level(zoom);
        }
        if moved {
            page.view.queue_resize();
        }
        // Se fue de la vista con el teclado tomado: sin esto, lo que se escriba en la terminal
        // que la reemplaza seguiría yendo a la página.
        if page.view.has_focus() && page.shape.borrow().parts.is_empty() {
            blur(page);
        }
        if cut || moved {
            apply_input(&page.view, &page.shape.borrow());
            page.overlay.queue_draw();
        }
    });
}

/// Contar las respuestas de la página. Solo con el panel de debug abierto: un servidor de
/// desarrollo sirve cientos de módulos por carga.
pub fn watch(id: &str, on: bool) -> Result<(), String> {
    with(id, |p| p.watched.set(on))
}

pub fn navigate(id: &str, url: &str) -> Result<(), String> {
    with(id, |p| p.view.load_uri(url))
}

/// -1 atrás, 1 adelante, 0 recargar.
pub fn history(id: &str, delta: i32) -> Result<(), String> {
    with(id, |p| match delta {
        0 => p.view.reload(),
        d if d < 0 => p.view.go_back(),
        _ => p.view.go_forward(),
    })
}

pub fn stop(id: &str) -> Result<(), String> {
    with(id, |p| p.view.stop_loading())
}

pub fn focus(id: &str) -> Result<(), String> {
    with(id, |p| p.view.grab_focus())
}

/// El teclado vuelve a la interfaz.
fn blur(page: &Page) {
    if let Some(app) = page.overlay.child() {
        app.grab_focus();
    }
}

pub fn release_focus(id: &str) -> Result<(), String> {
    with(id, |p| {
        if p.view.has_focus() {
            blur(p);
        }
    })
}

/// Le entrega un mensaje de la app al runtime de la página.
pub fn post(id: &str, message: &serde_json::Value) -> Result<(), String> {
    with(id, |p| run(&p.view, &format!("window.__controlcodeHost&&window.__controlcodeHost.deliver({message})")))
}

fn run(view: &WebView, js: &str) {
    view.evaluate_javascript(js, None, None, None::<&webkit2gtk::gio::Cancellable>, |_| ());
}

/// Las cookies que el navegador le manda a `url`, también las que la página no puede leer.
pub fn cookies(id: &str, url: &str, done: impl FnOnce(Vec<Cookie>) + 'static) -> Result<(), String> {
    let manager = with(id, |p| p.view.website_data_manager())?.and_then(|d| d.cookie_manager());
    let Some(manager) = manager else { return Err("El motor no da acceso a las cookies.".into()) };
    manager.cookies(url, None::<&webkit2gtk::gio::Cancellable>, move |found| {
        let list = found.unwrap_or_default().into_iter().map(|mut c| Cookie {
            name: c.name().map(String::from).unwrap_or_default(),
            value: c.value().map(String::from).unwrap_or_default(),
            path: c.path().map(String::from),
            http_only: c.is_http_only(),
            secure: c.is_secure(),
            expires_at: c.expires().map(|d| d.to_unix()),
        });
        done(list.collect());
    });
    Ok(())
}

/// Borra las cookies `name` de `url`, también la que la página no ve. Sin nombre, todas.
pub fn delete_cookies(id: &str, url: &str, name: Option<String>, done: impl FnOnce(()) + 'static) -> Result<(), String> {
    let manager = with(id, |p| p.view.website_data_manager())?.and_then(|d| d.cookie_manager());
    let Some(manager) = manager else { return Err("El motor no da acceso a las cookies.".into()) };
    let eraser = manager.clone();
    manager.cookies(url, None::<&webkit2gtk::gio::Cancellable>, move |found| {
        for mut cookie in found.unwrap_or_default() {
            if name.as_deref().is_none_or(|name| cookie.name().as_deref() == Some(name)) {
                eraser.delete_cookie(&mut cookie, None::<&webkit2gtk::gio::Cancellable>, |_| ());
            }
        }
        done(());
    });
    Ok(())
}

/// Las herramientas de desarrollo del motor, acopladas abajo de la página. Abiertas, las cierra.
pub fn devtools(id: &str) -> Result<(), String> {
    with(id, |p| {
        let Some(inspector) = p.view.inspector() else { return };
        if inspector.web_view().is_some() {
            inspector.close();
        } else {
            inspector.show();
        }
    })
}

/// Busca en la página. Con `text` vacío, saca lo resaltado.
pub fn find(id: &str, text: &str, forward: bool) -> Result<(), String> {
    with(id, |p| {
        let Some(finder) = p.view.find_controller() else { return };
        if text.is_empty() {
            finder.search_finish();
        } else if finder.search_text().as_deref() != Some(text) {
            let options = FindOptions::CASE_INSENSITIVE | FindOptions::WRAP_AROUND;
            finder.search(text, options.bits(), u32::MAX);
        } else if forward {
            finder.search_next();
        } else {
            finder.search_previous();
        }
    })
}

pub fn capture(id: &str, done: crate::preview::snapshot::Done) -> Result<(), String> {
    with(id, |p| crate::preview::snapshot::capture(&p.view, done))
}

pub fn close(id: &str) {
    let page = PAGES.with(|p| p.borrow_mut().remove(id));
    if let Some(page) = page {
        if page.view.has_focus() {
            blur(&page);
        }
        page.overlay.remove(&page.view);
        // Sin esto el proceso de la página sigue vivo hasta que se vaya la última referencia, y
        // un video seguiría sonando.
        unsafe { page.view.destroy() };
    }
}

/// El ícono de un sitio, en PNG.
fn png_of(surface: cairo::Surface) -> Option<Vec<u8>> {
    let mut image = cairo::ImageSurface::try_from(surface).ok()?;
    // Algunos sitios traen un ícono de 512 px: acá se dibuja de 14 y se guarda con la pestaña.
    let scale = f64::from(ICON_SIZE) / f64::from(image.width().max(image.height()).max(1));
    if scale < 1.0 {
        let small = cairo::ImageSurface::create(cairo::Format::ARgb32, ICON_SIZE, ICON_SIZE).ok()?;
        let cr = Context::new(&small).ok()?;
        cr.scale(scale, scale);
        cr.set_source_surface(&image, 0.0, 0.0).ok()?;
        cr.paint().ok()?;
        drop(cr);
        image = small;
    }
    let mut png = Vec::new();
    image.write_to_png(&mut png).ok()?;
    Some(png)
}

const ICON_SIZE: i32 = 32;

/// Los atajos de un navegador. Con el foco en la página las teclas no pasan por la app, así que
/// se reconocen acá y se le avisan.
fn shortcut(key: &gdk::EventKey) -> Option<Shortcut> {
    use gdk::keys::constants as k;
    let state = key.state();
    let ctrl = state.contains(gdk::ModifierType::CONTROL_MASK);
    let shift = state.contains(gdk::ModifierType::SHIFT_MASK);
    let alt = state.contains(gdk::ModifierType::MOD1_MASK);
    let code = key.keyval().to_lower();
    Some(match (ctrl, shift, alt) {
        (false, false, false) if code == k::F5 => Shortcut::Reload,
        (false, false, false) if code == k::F12 => Shortcut::Devtools,
        (false, false, true) if code == k::Left => Shortcut::Back,
        (false, false, true) if code == k::Right => Shortcut::Forward,
        (true, true, false) if code == k::i => Shortcut::Devtools,
        (true, _, false) if code == k::plus || code == k::equal || code == k::KP_Add => Shortcut::ZoomIn,
        (true, _, false) if code == k::minus || code == k::KP_Subtract => Shortcut::ZoomOut,
        (true, _, false) if code == k::Tab || code == k::ISO_Left_Tab => {
            if shift { Shortcut::PreviousTab } else { Shortcut::NextTab }
        }
        (true, false, false) if code == k::_0 || code == k::KP_0 => Shortcut::ZoomReset,
        (true, false, false) if code == k::t => Shortcut::NewTab,
        (true, false, false) if code == k::w => Shortcut::CloseTab,
        (true, false, false) if code == k::l => Shortcut::Address,
        (true, false, false) if code == k::r => Shortcut::Reload,
        (true, false, false) if code == k::f => Shortcut::Find,
        _ => return None,
    })
}
