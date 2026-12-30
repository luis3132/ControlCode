use crate::database::{self, DbConnection, WindowRow};
use tauri::{AppHandle, Emitter, Manager};

/// Tamaño mínimo para toda ventana nueva (restaurada o por workspace).
/// Debe coincidir con `minWidth`/`minHeight` de la ventana "main" en tauri.conf.json.
const MIN_WINDOW_WIDTH: f64 = 900.0;
const MIN_WINDOW_HEIGHT: f64 = 600.0;

/// Lo común a toda ventana nueva. Debe coincidir con la ventana "main" de tauri.conf.json
/// (y en macOS, de tauri.macos.conf.json).
fn window_builder<'a>(
    app: &'a AppHandle,
    label: &str,
) -> tauri::WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let builder = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App("/".into()))
        .title(label)
        .min_inner_size(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)
        .decorations(cfg!(target_os = "macos"))
        .transparent(true);
    // En macOS los botones son los del sistema, encima del encabezado de la app y centrados
    // en su alto; el hueco se lo deja `WindowLights`. Sin título: ya está en la barra de menú.
    // El nombre se ve en el menú Ventana y en Mission Control, donde la etiqueta no dice nada.
    // El desenfoque es el de una barra lateral; lo tapa todo menos ella (ver `cc-side`).
    #[cfg(target_os = "macos")]
    let builder = builder
        .title("Control Code")
        .effects(
            tauri::window::EffectsBuilder::new()
                .effect(tauri::window::Effect::Sidebar)
                .state(tauri::window::EffectState::FollowsWindowActiveState)
                .build(),
        )
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(14.0, 20.0));
    builder
}

/// Recrea ventanas nativas a partir de filas guardadas en SQLite (posición, tamaño).
/// Usada tanto al arrancar la app (restaura todo lo que estaba `is_open = 1`) como al
/// abrir un workspace guardado en caliente desde la UI.
///
/// `reuse_main`: solo debe ser `true` en el arranque de la app, cuando Tauri ya creó la
/// ventana "main" desde `tauri.conf.json` y todavía no hay ninguna otra ventana viva — ahí
/// se reposiciona esa ventana en vez de crear una nueva. Si es `false` (abrir un workspace
/// en caliente mientras la app ya está corriendo), la fila con label "main" se trata como
/// cualquier otra: como ese label ya está ocupado por la ventana actual, se le asigna uno
/// nuevo antes de crear la ventana (ver más abajo) — si no, esa fila se saltaba por
/// completo y "mantener actuales" no abría nada.
///
/// En general, si el label guardado de una fila ya pertenece a una ventana nativa viva
/// (colisión), se renombra esa fila en SQLite a un label libre antes de construirla — el
/// label es único a nivel de proceso, y el frontend de la ventana nueva carga su estado
/// buscando por su propio label nativo, así que renombrar la fila es suficiente.
///
/// Las filas sin tabs guardadas se omiten para no resucitar ventanas vacías.
pub fn restore_windows(app: &AppHandle, rows: Vec<WindowRow>, reuse_main: bool) -> Result<(), String> {
    let db = app.state::<DbConnection>();
    // Mutable: los labels que se generan dentro del loop se van agregando, para que dos
    // filas restauradas en la misma pasada no puedan pisarse entre sí.
    let mut live_labels: std::collections::HashSet<String> =
        app.webview_windows().into_keys().collect();

    for w in rows.iter() {
        if reuse_main && w.label == "main" {
            if let Some(main_win) = app.get_webview_window("main") {
                if let (Some(width), Some(height)) = (w.width, w.height) {
                    let _ = main_win.set_size(tauri::Size::Physical(tauri::PhysicalSize {
                        width: width as u32,
                        height: height as u32,
                    }));
                }
                if let (Some(x), Some(y)) = (w.pos_x, w.pos_y) {
                    let _ = main_win.set_position(tauri::Position::Physical(tauri::PhysicalPosition { x, y }));
                }
            }
            database::mark_window_open(&db, &w.id)?;
            continue;
        }

        let tab_count = database::count_tabs_for_window(&db, &w.id).unwrap_or(0);
        if tab_count == 0 {
            continue;
        }

        let mut label = w.label.clone();
        if live_labels.contains(&label) {
            label = database::fresh_window_label();
            database::rename_window_label(&db, &w.id, &label)?;
        }
        live_labels.insert(label.clone());

        let mut builder = window_builder(app, &label);

        if let (Some(width), Some(height)) = (w.width, w.height) {
            builder = builder.inner_size(
                (width as f64).max(MIN_WINDOW_WIDTH),
                (height as f64).max(MIN_WINDOW_HEIGHT),
            );
        } else {
            builder = builder.inner_size(900.0, 650.0);
        }
        if let (Some(x), Some(y)) = (w.pos_x, w.pos_y) {
            builder = builder.position(x as f64, y as f64);
        }

        // Una ventana que no se puede construir no debe costarle al usuario el resto de su
        // layout: antes el `?` abortaba el loop entero y las filas que faltaban por
        // procesar no se restauraban ni quedaban marcadas como abiertas.
        match builder.build() {
            Ok(_) => database::mark_window_open(&db, &w.id)?,
            Err(e) => {
                eprintln!("[restore_windows] no se pudo recrear la ventana '{label}': {e}");
                live_labels.remove(&label);
            }
        }
    }

    // Con las ventanas ya marcadas como abiertas, sus tabs vuelven a "reclamar" sus
    // skills: se recrean los symlinks que se habían retirado al cerrarlas y se barren los
    // que hubiera dejado otro workspace en esas mismas carpetas. Cada tab lo re-verifica
    // igual antes de lanzar su proceso (`reconcile_tab_skills`), pero hacerlo acá es lo
    // que permite que el health check post-apertura no vea todo como "missing".
    {
        let conn = db.lock().map_err(|e| e.to_string())?;
        for w in rows.iter() {
            let dirs = crate::skills::link_dirs_of_window(&conn, &w.id);
            crate::skills::reconcile_link_dirs(&conn, &dirs);
        }
    }

    Ok(())
}

/// Al arrancar, Tauri ya creó la ventana "main" (`tauri.conf.json`) y `restore_windows` la
/// reusa solo si alguna fila del workspace se llama así. Después de un "Abrir aquí" esa fila
/// queda con otro label, y entonces se restauraban las ventanas del workspace y además
/// quedaba "main" en blanco, en `default`: su autoguardado le subía el `last_active` a
/// `default` y el arranque siguiente abría el workspace equivocado. Acá la primera ventana
/// con tabs pasa a llamarse "main".
pub fn adopt_main(db: &DbConnection, rows: &mut [WindowRow]) -> Result<(), String> {
    if rows.iter().any(|w| w.label == "main") {
        return Ok(());
    }
    let Some(first) = rows
        .iter_mut()
        .find(|w| database::count_tabs_for_window(db, &w.id).unwrap_or(0) > 0)
    else {
        return Ok(());
    };
    // El label es único en toda la tabla: si lo tiene una fila de otro workspace, se le da otro.
    let taken: Option<String> = {
        let conn = db.lock().map_err(|e| e.to_string())?;
        conn.query_row("SELECT id FROM windows WHERE label = 'main'", [], |r| r.get(0)).ok()
    };
    if let Some(other) = taken {
        database::rename_window_label(db, &other, &database::fresh_window_label())?;
    }
    database::rename_window_label(db, &first.id, "main")?;
    first.label = "main".into();
    Ok(())
}

/// Crea una ventana nativa en blanco (sin tabs) para un workspace específico. Usado
/// cuando un workspace se queda sin ninguna ventana viva que mostrar: al cerrar la única
/// ventana que le quedaba (ver `close_and_forget_window`), o al intentar "abrir" un
/// workspace guardado cuyas filas están todas vacías o inexistentes (`restore_windows`
/// se salta a propósito las filas sin tabs, para no resucitar ventanas vacías — así que
/// si eso deja al workspace sin ninguna ventana recreada, hay que abrirle una en blanco).
fn spawn_blank_window(app: &AppHandle, db: &DbConnection, workspace_id: &str) -> Result<(), String> {
    let label = database::create_blank_window_row(db, workspace_id)?;
    window_builder(app, &label)
        .inner_size(900.0, 650.0)
        .build()
        .map_err(|e| e.to_string())?;
    let _ = app.emit("cc-workspace-changed", ());
    Ok(())
}

/// Abre un workspace guardado. Si `close_current` es true, las ventanas que había
/// abiertas antes de esta llamada se cierran DESPUÉS de abrir las del workspace elegido
/// (no antes) — así la app nunca queda momentáneamente sin ninguna ventana viva, lo que
/// dispararía `RunEvent::ExitRequested` con cero ventanas y mataría el proceso entero
/// antes de que las nuevas llegaran a crearse. Su estado ya quedó persistido por el
/// autosave normal antes de cerrarlas.
///
/// `reuse_main` siempre es `false` acá (nunca es un arranque en frío): la ventana "main"
/// ya está en uso por la ventana actual, así que cualquier fila que la tenía como label
/// se renombra a uno libre dentro de `restore_windows`.
#[tauri::command]
pub async fn open_workspace(
    app: tauri::AppHandle,
    workspace_id: String,
    close_current: bool,
    close_label: Option<String>,
) -> Result<(), String> {
    let db = app.state::<DbConnection>();

    // Si el workspace ya tiene ventanas nativas vivas, abrirlo otra vez crearía un segundo
    // juego de ventanas para el mismo layout guardado (sus labels colisionan con los vivos,
    // así que `restore_windows` renombra las filas y construye ventanas nuevas en paralelo
    // a las que ya estaban). El frontend evita eso llamando antes a `focusIfOpen`, pero esa
    // guarda vivía SOLO en la UI: `ccode workspace open` entraba directo acá y duplicaba.
    // Ahora la guarda es estructural — enfocar y salir es lo correcto para cualquier
    // llamador, y es idempotente para el flujo de la UI (que ya no llega hasta acá).
    // Se contrasta contra las ventanas NATIVAS, no contra `is_open` a secas: si la app se
    // cayó, las filas quedan en `is_open = 1` sin ninguna ventana real detrás, y confiar en
    // la columna haría que "abrir workspace" no hiciera nada visible.
    let already_live =
        database::db_get_workspace_windows(workspace_id.clone(), app.state::<DbConnection>())?;
    let live_window = already_live
        .iter()
        .find_map(|row| app.get_webview_window(&row.label));
    if let Some(win) = live_window {
        database::touch_workspace_now(&db, &workspace_id)?;
        raise(&win);
        return Ok(());
    }

    database::touch_workspace_now(&db, &workspace_id)?;
    let rows = database::db_get_all_workspace_windows(&workspace_id, &db)?;

    // "Abrir acá" (Inicio) cierra solo la ventana desde la que se pidió; `close_current`
    // (la CLI) cierra todas las que había.
    let previously_open: Vec<String> = if let Some(label) = close_label {
        vec![label]
    } else if close_current {
        app.webview_windows().into_keys().collect()
    } else {
        Vec::new()
    };

    restore_windows(&app, rows, false)?;

    // Si el workspace no tenía filas (0 ventanas guardadas) o todas sus filas eran
    // filas vacías que `restore_windows` se saltó, no quedó ninguna ventana viva
    // para este workspace pese a haberlo "abierto" — se le abre una en blanco en vez de
    // dejar al usuario sin nada visible.
    //
    // ANTES de cerrar las anteriores: al revés, si no se había podido crear ninguna, "Abrir
    // aquí" cerraba la única ventana que había, la app se quedaba sin ventanas y se cerraba.
    if !has_live_window(&app, &workspace_id)? {
        spawn_blank_window(&app, &db, &workspace_id)?;
    }

    // Y se cierran solo si de verdad quedó una ventana del workspace nuevo a la vista.
    if has_live_window(&app, &workspace_id)? {
        for label in previously_open {
            if let Some(win) = app.get_webview_window(&label) {
                let _ = super::close_guard::close_now(&win);
            }
        }
    }

    let _ = app.emit("cc-workspace-changed", ());
    Ok(())
}

/// "Nuevo workspace" del encabezado lateral: el bucket `default` (oculto, nunca se
/// guarda con nombre) se vacía por completo — cierra sus ventanas abiertas y borra sus filas
/// guardadas — y se abre una ventana nueva en blanco en ese mismo `default` recién
/// reseteado. Si el usuario quiere conservar lo que había, primero debe usar
/// "Guardar workspace" (que mueve esas ventanas a un workspace con id propio antes
/// de que esto las descarte).
///
/// La ventana nueva se crea ANTES de cerrar las viejas. Al revés, si la vieja terminaba de
/// destruirse antes de que la nueva existiera, la app se quedaba un instante sin ventanas,
/// Tauri pedía salir y `ExitRequested` (que solo frena con alguna ventana viva) la dejaba
/// cerrarse. Con dos clicks seguidos en "Nuevo workspace" pasaba casi siempre.
#[tauri::command]
pub async fn reset_default_workspace(app: tauri::AppHandle) -> Result<(), String> {
    // Un segundo pedido mientras el primero sigue no es "otro workspace nuevo": es el mismo
    // click repetido. Se ignora, en vez de cerrar a medio crear la ventana del primero.
    let Some(_busy) = ResetGuard::take() else {
        return Ok(());
    };
    let default_id = database::DEFAULT_WORKSPACE_ID;

    let open_rows =
        database::db_get_workspace_windows(default_id.to_string(), app.state::<DbConnection>())?;

    let db = app.state::<DbConnection>();
    database::delete_workspace_windows(&db, default_id)?;
    database::touch_workspace_now(&db, default_id)?;

    let label = database::fresh_window_label();
    window_builder(&app, &label)
        .inner_size(900.0, 650.0)
        .build()
        .map_err(|e| e.to_string())?;

    for w in open_rows.iter().filter(|w| w.label != label) {
        if let Some(win) = app.get_webview_window(&w.label) {
            let _ = super::close_guard::close_now(&win);
        }
    }

    let _ = app.emit("cc-workspace-changed", ());
    Ok(())
}

/// Hay un `reset_default_workspace` en curso. Se suelta solo al terminar, salga bien o mal.
static RESETTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

struct ResetGuard;

impl ResetGuard {
    fn take() -> Option<Self> {
        use std::sync::atomic::Ordering;
        RESETTING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| ResetGuard)
    }
}

impl Drop for ResetGuard {
    fn drop(&mut self) {
        RESETTING.store(false, std::sync::atomic::Ordering::Release);
    }
}

/// Cierra la app entera ignorando el guardián de `ExitRequested` (llamado tras
/// confirmar "cerrar todo" en el diálogo de salida con varias ventanas abiertas).
///
/// OJO: `AppHandle::exit()` internamente llama a `request_exit()`, que vuelve a
/// disparar `RunEvent::ExitRequested` — con eso el guardián de lib.rs lo intercepta
/// de nuevo (sigue habiendo >1 ventana en el momento del request) y termina mostrando
/// el diálogo en otra ventana en vez de cerrar. Por eso acá se hace cleanup manual +
/// `std::process::exit`, salteando por completo el ciclo de eventos de Tauri.
#[tauri::command]
pub fn confirm_exit_all(app: tauri::AppHandle) {
    app.cleanup_before_exit();
    std::process::exit(0);
}

/// Cierra una única ventana que el usuario eligió cerrar explícitamente, dejando el resto
/// corriendo (el botón de cerrar de la ventana, o "cerrar solo esta ventana" en
/// cualquiera de los diálogos de confirmación) — a diferencia de un cierre en bloque (todo un workspace,
/// cambiar de workspace, salir de la app entera), acá si el workspace todavía tiene otras
/// ventanas vivas la fila se borra de inmediato en vez de solo marcarse `is_open = 0`. Ver
/// `forget_or_close_single_window` para el detalle de esa decisión.
///
/// Cerrar acá NUNCA abre una ventana de reemplazo. Antes, si esta era la última ventana
/// viva de su workspace y quedaban ventanas de OTROS workspaces, se abría una en blanco
/// para que el workspace "no desapareciera de la vista". El efecto real era un bug muy
/// visible: con dos ventanas en dos workspaces distintos, cerrar una la hacía reaparecer
/// al instante (vacía) — el usuario no podía cerrarla.
///
/// La premisa era equivocada. Cerrar explícitamente la última ventana de un workspace no
/// pierde nada: la fila queda `is_open = 0` con sus tabs, el workspace sigue listado en
/// Workspaces y se reabre desde ahí. Que salga de la vista es exactamente lo pedido.
#[tauri::command]
pub async fn close_and_forget_window(app: tauri::AppHandle, label: String) -> Result<(), String> {
    let db = app.state::<DbConnection>();
    database::forget_or_close_single_window(&db, &label)?;

    if let Some(win) = app.get_webview_window(&label) {
        super::close_guard::close_now(&win).map_err(|e| e.to_string())?;
    }

    let _ = app.emit("cc-workspace-changed", ());
    Ok(())
}

/// Si el workspace tiene alguna ventana nativa viva en este proceso (no solo `is_open` en la
/// base, que puede haber quedado viejo).
fn has_live_window(app: &AppHandle, workspace_id: &str) -> Result<bool, String> {
    let rows = database::db_get_workspace_windows(workspace_id.to_string(), app.state::<DbConnection>())?;
    Ok(rows.iter().any(|row| app.get_webview_window(&row.label).is_some()))
}

/// Trae una ventana al frente.
///
/// En GNOME con Wayland, `set_focus` no hace nada: el compositor no deja que una app se
/// ponga adelante sola, a lo sumo avisa "está lista". Ahí se la esconde y se la vuelve a
/// mostrar, que el compositor sí trata como una ventana nueva y la pone adelante.
pub(crate) fn raise<R: tauri::Runtime>(win: &tauri::WebviewWindow<R>) {
    let _ = win.unminimize();
    if win.is_focused().unwrap_or(false) {
        return;
    }
    if is_wayland() {
        let _ = win.hide();
        let _ = win.show();
    }
    let _ = win.set_focus();
}

fn is_wayland() -> bool {
    cfg!(target_os = "linux")
        && (std::env::var("XDG_SESSION_TYPE").is_ok_and(|v| v.eq_ignore_ascii_case("wayland"))
            || std::env::var_os("WAYLAND_DISPLAY").is_some())
}

/// Trae al frente una ventana nativa ya abierta (des-minimiza + foco). Usado cuando el
/// usuario intenta "abrir" un workspace que ya tiene ventanas vivas — en vez de crear
/// ventanas duplicadas para el mismo workspace (el caos que reportó el usuario: dos
/// juegos de ventanas para el mismo layout guardado), simplemente se enfoca la que ya
/// existe.
///
/// Devuelve si la ventana existía: `false` es que no hay nada que enfocar, y quien llama
/// tiene que abrirla en vez de dar el pedido por resuelto.
#[tauri::command]
pub async fn focus_window(app: tauri::AppHandle, label: String) -> Result<bool, String> {
    let Some(win) = app.get_webview_window(&label) else { return Ok(false) };
    raise(&win);
    Ok(true)
}

/// "Nueva ventana": una ventana en blanco más en el workspace dado, con su fila, así su
/// autosave la guarda ahí y "Guardar workspace" o abrirlo después la incluyen.
///
/// `spawn_blank_window` avisa `cc-workspace-changed`: las ventanas que ya estaban se
/// enteran de que el workspace tiene una más, y su botón de cerrar empieza a ofrecer
/// "cerrar todo el workspace" sin esperar a un refresco.
#[tauri::command]
pub async fn open_new_window(app: tauri::AppHandle, workspace_id: String) -> Result<(), String> {
    let db = app.state::<DbConnection>();
    spawn_blank_window(&app, &db, &workspace_id)
}

/// Emite un evento a todas las ventanas abiertas (estado compartido entre ventanas).
#[tauri::command]
pub async fn broadcast_event(
    app: tauri::AppHandle,
    event: String,
    payload: String,
) -> Result<(), String> {
    app.emit(&event, payload).map_err(|e: tauri::Error| e.to_string())
}

/// Retorna el directorio home del usuario.
/// Necesario porque `process.env.HOME` no existe en el contexto browser de Tauri.
#[tauri::command]
pub async fn get_home_dir() -> Result<String, String> {
    dirs::home_dir()
        .map(|p| p.to_string_lossy().to_string())
        .ok_or_else(|| "Cannot determine home directory".to_string())
}

#[cfg(test)]
mod test {
    use super::ResetGuard;

    #[test]
    fn un_segundo_reset_se_ignora_mientras_el_primero_sigue() {
        let first = ResetGuard::take().expect("el primero arranca");
        assert!(ResetGuard::take().is_none(), "el click repetido no arranca otro");
        drop(first);
        assert!(ResetGuard::take().is_some(), "terminado el primero, se puede volver a pedir");
    }
}
