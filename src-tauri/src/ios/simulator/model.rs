//! La parte pura del simulador: qué se muestra de cada uno, los nombres de botones y teclas y las cuentas
//! de posición de la pantalla. Sin CoreSimulator, para probar en cualquier sistema.

use serde::{Deserialize, Serialize};

/// Los estados de `SimDevice` (`state`): 0 creando, 1 apagado, 2 prendiendo, 3 prendido, 4 apagando.
pub const STATE_SHUTDOWN: u64 = 1;
pub const STATE_BOOTING: u64 = 2;
pub const STATE_BOOTED: u64 = 3;

/// Un simulador del Xcode.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub udid: String,
    pub name: String,
    /// `iOS 27.0`.
    pub runtime: String,
    /// `iphone` o `ipad`.
    pub family: String,
    /// `shutdown`, `booting`, `booted`, `shuttingDown` o `unknown`.
    pub state: String,
    /// La pantalla en puntos de iOS (`mainScreenSize` / `mainScreenScale` del tipo), para el marco antes de
    /// prender.
    pub width: f64,
    pub height: f64,
}

pub fn state_name(state: u64) -> &'static str {
    match state {
        STATE_SHUTDOWN => "shutdown",
        STATE_BOOTING => "booting",
        STATE_BOOTED => "booted",
        4 => "shuttingDown",
        _ => "unknown",
    }
}

/// Solo iPhone y iPad entran en la lista: reloj, TV y Vision Pro no tienen nada que hacer acá.
pub fn family_of(name: &str, runtime: &str) -> Option<&'static str> {
    if !runtime.starts_with("iOS") {
        return None;
    }
    if name.starts_with("iPad") {
        Some("ipad")
    } else if name.starts_with("iPhone") {
        Some("iphone")
    } else {
        None
    }
}

/// Primero los iPhone, después los iPad; dentro de cada uno, por nombre y por el iOS más nuevo.
pub fn sort_devices(list: &mut [Device]) {
    list.sort_by(|a, b| {
        (a.family != "iphone")
            .cmp(&(b.family != "iphone"))
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| b.runtime.cmp(&a.runtime))
    });
}

/// Los botones físicos: el código del origen en Indigo (el mismo que usa SimulatorKit).
pub fn button_source(name: &str) -> Result<i32, String> {
    Ok(match name.to_ascii_lowercase().as_str() {
        "home" | "inicio" => 0x0,
        "lock" | "power" | "bloquear" => 0x1,
        "side" | "lateral" => 0xbb8,
        "siri" => 0x400002,
        "applepay" | "apple-pay" => 0x1f4,
        other => return Err(format!("Botón desconocido: \"{other}\". Los simuladores tienen home, lock, side y siri.")),
    })
}

/// Teclas con nombre → uso HID (página de teclado). Las letras y los números van por [`char_usage`].
pub fn key_usage(name: &str) -> Result<u32, String> {
    let lower = name.to_ascii_lowercase();
    Ok(match lower.as_str() {
        "enter" | "return" => 0x28,
        "escape" | "esc" => 0x29,
        "delete" | "backspace" => 0x2a,
        "tab" => 0x2b,
        "space" => 0x2c,
        "right" => 0x4f,
        "left" => 0x50,
        "down" => 0x51,
        "up" => 0x52,
        "home" => return Err("Para el botón de inicio usá el botón `home`; esto es el teclado.".into()),
        _ => match lower.chars().collect::<Vec<_>>().as_slice() {
            [c] => return char_usage(*c).map(|(usage, _)| usage).ok_or_else(|| format!("Tecla desconocida: \"{name}\".")),
            _ => return Err(format!("Tecla desconocida: \"{name}\". Usá enter, escape, delete, tab, space o las flechas.")),
        },
    })
}

/// Un carácter ASCII → (uso HID, necesita Shift), en la distribución estadounidense, que es la del teclado
/// del simulador.
pub fn char_usage(c: char) -> Option<(u32, bool)> {
    const SHIFTED: &str = "~!@#$%^&*()_+{}|:\"<>?";
    const PLAIN: &str = "`1234567890-=[]\\;',./";
    Some(match c {
        'a'..='z' => (0x04 + (c as u32 - 'a' as u32), false),
        'A'..='Z' => (0x04 + (c as u32 - 'A' as u32), true),
        '1'..='9' => (0x1e + (c as u32 - '1' as u32), false),
        '0' => (0x27, false),
        ' ' => (0x2c, false),
        '\n' => (0x28, false),
        '\t' => (0x2b, false),
        _ => {
            // Los símbolos con Shift están en la misma posición que el símbolo sin Shift de la misma tecla.
            let (index, shift) = match SHIFTED.find(c) {
                Some(i) => (i, true),
                None => (PLAIN.find(c)?, false),
            };
            let base = PLAIN.as_bytes()[index] as char;
            let usage = match base {
                '`' => 0x35,
                '-' => 0x2d,
                '=' => 0x2e,
                '[' => 0x2f,
                ']' => 0x30,
                '\\' => 0x31,
                ';' => 0x33,
                '\'' => 0x34,
                ',' => 0x36,
                '.' => 0x37,
                '/' => 0x38,
                d @ '1'..='9' => 0x1e + (d as u32 - '1' as u32),
                '0' => 0x27,
                _ => return None,
            };
            (usage, shift)
        }
    })
}

/// El texto como teclas: rechaza lo que no está en el teclado estadounidense (acentos, emojis) en vez de
/// escribirlo mal.
pub fn text_keys(text: &str) -> Result<Vec<(u32, bool)>, String> {
    text.chars()
        .map(|c| char_usage(c).ok_or_else(|| format!("El carácter \"{c}\" no está en el teclado del aparato (solo ASCII).")))
        .collect()
}

/// Un rectángulo en píxeles CSS de la app (= puntos de macOS).
#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    pub fn is_empty(&self) -> bool {
        self.width <= 0.0 || self.height <= 0.0
    }

    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && y >= self.y && x < self.x + self.width && y < self.y + self.height
    }
}

/// Dónde está la pantalla del aparato: `rect` relativo al webview; `visible` y `holes` relativos a la
/// propia pantalla.
#[derive(Debug, Clone, Deserialize)]
pub struct Place {
    pub rect: Rect,
    /// El radio de las esquinas de la pantalla.
    #[serde(default)]
    pub radius: f64,
    /// La parte a la vista. `None` = nada a la vista.
    pub visible: Option<Rect>,
    /// Lo que la app tiene por encima (menús, diálogos): ahí la pantalla no aparece ni recibe toques.
    #[serde(default)]
    pub holes: Vec<Rect>,
}

/// `r` menos los rectángulos de `holes`, en pedazos rectangulares.
pub fn subtract(r: Rect, holes: &[Rect]) -> Vec<Rect> {
    let mut parts = vec![r];
    for h in holes {
        parts = parts
            .into_iter()
            .flat_map(|p| {
                let (x0, y0, x1, y1) = (p.x.max(h.x), p.y.max(h.y), (p.x + p.width).min(h.x + h.width), (p.y + p.height).min(h.y + h.height));
                if x0 >= x1 || y0 >= y1 {
                    return vec![p];
                }
                let mut out = Vec::new();
                let push = |out: &mut Vec<Rect>, x: f64, y: f64, w: f64, h: f64| {
                    if w > 0.0 && h > 0.0 {
                        out.push(Rect { x, y, width: w, height: h });
                    }
                };
                push(&mut out, p.x, p.y, p.width, y0 - p.y);
                push(&mut out, p.x, y1, p.width, p.y + p.height - y1);
                push(&mut out, p.x, y0, x0 - p.x, y1 - y0);
                push(&mut out, x1, y0, p.x + p.width - x1, y1 - y0);
                out
            })
            .collect();
    }
    parts
}

/// El punto (en píxeles de la vista) → proporción 0..1 de la pantalla, que es como Indigo recibe el toque.
pub fn touch_ratio(x: f64, y: f64, width: f64, height: f64) -> Option<(f64, f64)> {
    if width <= 0.0 || height <= 0.0 {
        return None;
    }
    Some(((x / width).clamp(0.0, 1.0), (y / height).clamp(0.0, 1.0)))
}

/// El punto en puntos de iOS (los de la lectura de pantalla) → proporción, dado el tamaño de la pantalla en
/// puntos.
pub fn point_ratio(x: f64, y: f64, screen: (f64, f64)) -> Result<(f64, f64), String> {
    let (w, h) = screen;
    if x < 0.0 || y < 0.0 || x > w || y > h {
        return Err(format!("El punto ({x}, {y}) está fuera de la pantalla ({w}×{h} puntos)."));
    }
    touch_ratio(x, y, w, h).ok_or_else(|| "La pantalla del aparato todavía no tiene tamaño.".into())
}

/// `IndigoHIDEdge` del borde de abajo. Comprobado en el aparato: solo con él el gesto llega a la pantalla
/// de inicio.
pub const EDGE_BOTTOM: u64 = 3;
/// Hasta dónde un toque todavía empieza en el borde de abajo (la franja de la barra de inicio), en
/// proporción de la pantalla.
const EDGE_BOTTOM_FROM: f64 = 0.985;

/// El borde del que sale un toque que empieza en `ratio` (proporción en la superficie vertical). 0 =
/// ninguno.
pub fn touch_edge(ratio: (f64, f64)) -> u64 {
    if ratio.1 >= EDGE_BOTTOM_FROM { EDGE_BOTTOM } else { 0 }
}

/// Aparato sin botón físico: las pantallas altas (las de botón llegan a 16:9, ~1,78).
pub fn has_home_indicator(points: (f64, f64)) -> bool {
    points.0 > 0.0 && points.1 / points.0 > 2.0
}

/// El gesto de ir a la pantalla de inicio: de la barra de inicio hasta poco más arriba del medio, sin
/// esperar nada de iOS.
pub fn home_gesture_points() -> Vec<(f64, f64)> {
    swipe_points((0.5, 0.998), (0.5, 0.45), 6)
}

/// Los puntos de un deslizamiento: comienzo, `steps` pasos intermedios y fin.
pub fn swipe_points(from: (f64, f64), to: (f64, f64), steps: u32) -> Vec<(f64, f64)> {
    let steps = steps.max(1);
    (0..=steps)
        .map(|i| {
            let t = f64::from(i) / f64::from(steps);
            (from.0 + (to.0 - from.0) * t, from.1 + (to.1 - from.1) * t)
        })
        .collect()
}

/// La URL como la abre el Safari del aparato: sin esquema, `localhost` o una IP lleva `http://` y el resto
/// `https://`.
pub fn normalize_url(url: &str) -> Result<String, String> {
    let url = url.trim();
    if url.is_empty() {
        return Err("Falta la URL.".into());
    }
    if url.contains("://") {
        return Ok(url.to_string());
    }
    let host = url.split(['/', ':']).next().unwrap_or("");
    let local = host == "localhost" || host.ends_with(".localhost") || host.ends_with(".test") || host.parse::<std::net::IpAddr>().is_ok();
    Ok(format!("{}://{url}", if local { "http" } else { "https" }))
}

/// La salida de `ps -axo pid=,ppid=,command=` → el `launchd_sim` del simulador `udid` y todos sus
/// descendientes.
pub fn process_tree(ps: &str, udid: &str) -> Vec<u32> {
    let rows: Vec<(u32, u32, &str)> = ps
        .lines()
        .filter_map(|line| {
            // `ps` alinea las columnas con los espacios que necesite: pid y ppid son las dos primeras
            // palabras, y el comando es el resto de la línea (con sus espacios).
            let (pid, rest) = line.trim_start().split_once(char::is_whitespace)?;
            let (ppid, command) = rest.trim_start().split_once(char::is_whitespace).unwrap_or((rest.trim_start(), ""));
            Some((pid.parse().ok()?, ppid.parse().ok()?, command.trim()))
        })
        .collect();
    let marker = format!("/Devices/{udid}/");
    let Some(root) = rows.iter().find(|(_, _, cmd)| cmd.starts_with("launchd_sim") && cmd.contains(&marker)).map(|r| r.0) else {
        return Vec::new();
    };
    let mut tree = vec![root];
    let mut i = 0;
    while i < tree.len() {
        let parent = tree[i];
        tree.extend(rows.iter().filter(|r| r.1 == parent && !tree.contains(&r.0)).map(|r| r.0).collect::<Vec<_>>());
        i += 1;
    }
    tree
}

/// El bundle id va como argumento de `simctl` y `devicectl`: solo letras, dígitos, `.`, `-` y `_`, sin
/// empezar con `-`.
pub fn check_bundle(bundle: &str) -> Result<(), String> {
    let ok = !bundle.is_empty()
        && bundle.len() <= 255
        && !bundle.starts_with(['-', '.'])
        && bundle.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
    if ok { Ok(()) } else { Err(format!("\"{bundle}\" no es un bundle id (algo como com.empresa.app).")) }
}

/// La app de la persona que está corriendo, por las líneas `UIKitApplication:<bundle>[…]` del `launchctl
/// list` de adentro del aparato. Prefiere la que no es de Apple (la que se está probando); si no, la
/// primera.
pub fn parse_foreground_app(launchctl: &str) -> Option<String> {
    let bundles: Vec<&str> = launchctl
        .lines()
        .filter_map(|line| {
            let label = line.split_whitespace().last()?;
            let rest = label.strip_prefix("UIKitApplication:")?;
            let bundle = rest.split('[').next()?.trim();
            (!bundle.is_empty()).then_some(bundle)
        })
        .collect();
    bundles.iter().find(|b| !b.starts_with("com.apple.")).or(bundles.first()).map(|b| b.to_string())
}

/// Las orientaciones de `UIDeviceOrientation`: 1 vertical, 2 cabeza abajo, 3 apaisado a la izquierda
/// (girado hacia la izquierda, el botón de inicio a la derecha), 4 apaisado a la derecha.
pub fn orientation_name(orientation: u32) -> &'static str {
    match orientation {
        2 => "portraitUpsideDown",
        3 => "landscapeLeft",
        4 => "landscapeRight",
        _ => "portrait",
    }
}

/// La orientación después de girar el aparato un cuarto de vuelta hacia `direction` (`left` = antihorario).
pub fn next_orientation(current: u32, direction: &str) -> Result<u32, String> {
    // Antihorario: vertical → apaisado a la izquierda → cabeza abajo → apaisado a la derecha → vertical.
    const LEFT: [u32; 4] = [1, 3, 2, 4];
    let i = LEFT.iter().position(|o| *o == current).unwrap_or(0);
    match direction.trim().to_ascii_lowercase().as_str() {
        "left" | "izquierda" => Ok(LEFT[(i + 1) % 4]),
        "right" | "derecha" => Ok(LEFT[(i + 3) % 4]),
        other => Err(format!("Dirección desconocida: \"{other}\". Usá left o right.")),
    }
}

/// Tamaño del mensaje Purple de orientación: el encabezado mach (24 bytes) + el `GSEventRecord` + el valor.
pub const ORIENTATION_MESSAGE_SIZE: usize = 80;

/// El mensaje mach que gira iOS: un `GSEvent` de orientación (tipo 50, con la marca de "vino del host"
/// 0x20000) para la `PurpleWorkspacePort` del aparato; el `backboardd` lo lee y cambia la orientación. El
/// formato se midió contra iOS 27 (el `backboardd` loguea "Got an orientation event from a GSEvent: N"): el
/// tipo justo después del encabezado, el tamaño del dato (4) en el byte 72 y la orientación en el byte 76,
/// 80 bytes en total. `port` va en `msgh_remote_port`, con `MACH_MSG_TYPE_COPY_SEND` (19).
pub fn orientation_message(port: u32, orientation: u32) -> [u8; ORIENTATION_MESSAGE_SIZE] {
    let mut msg = [0u8; ORIENTATION_MESSAGE_SIZE];
    let mut put = |at: usize, value: u32| msg[at..at + 4].copy_from_slice(&value.to_ne_bytes());
    put(0, 19); // msgh_bits = MACH_MSGH_BITS(MACH_MSG_TYPE_COPY_SEND, 0)
    put(4, ORIENTATION_MESSAGE_SIZE as u32); // msgh_size
    put(8, port); // msgh_remote_port
    put(20, 0x7B); // msgh_id (el de GraphicsServices)
    put(24, 50 | 0x20000); // GSEventRecord.type: orientación, del host
    put(72, 4); // GSEventRecord.infoSize: el dato tiene 4 bytes
    put(76, orientation);
    msg
}

/// La orientación es apaisada (la pantalla se ve acostada).
pub fn is_landscape(orientation: u32) -> bool {
    matches!(orientation, 3 | 4)
}

/// La `IOSurface` del aparato queda siempre vertical (medido en iOS 27): al girar, iOS solo dibuja el
/// contenido de lado. Cuántos cuartos de vuelta en sentido horario (como se ve en la pantalla) hay que
/// darle para que se vea derecha.
pub fn display_quarter_turns(orientation: u32) -> i32 {
    match orientation {
        3 => -1,
        4 => 1,
        2 => 2,
        _ => 0,
    }
}

/// El tamaño de la pantalla como se ve (derecha) a partir del tamaño vertical: apaisada, ancho y alto se
/// intercambian.
pub fn oriented_size(portrait: (f64, f64), orientation: u32) -> (f64, f64) {
    if is_landscape(orientation) { (portrait.1, portrait.0) } else { portrait }
}

/// Un punto de la pantalla como se ve (proporción 0..1, derecha) → proporción en la superficie vertical,
/// que es como el HID del simulador recibe el toque (medido: apaisado, el toque en el punto vertical del
/// botón le pega al botón).
pub fn native_ratio(seen: (f64, f64), orientation: u32) -> (f64, f64) {
    let (u, v) = seen;
    match orientation {
        // La superficie se ve girada un cuarto antihorario: su parte de arriba queda a la izquierda.
        3 => (1.0 - v, u),
        // Un cuarto horario: su parte de arriba queda a la derecha.
        4 => (v, 1.0 - u),
        2 => (1.0 - u, 1.0 - v),
        _ => (u, v),
    }
}

/// Una app instalada.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct App {
    pub bundle: String,
    pub name: String,
    /// El nombre de su proceso (vacío = no se sabe).
    pub executable: String,
    /// La instaló la persona (no es del sistema).
    pub user: bool,
}

/// La salida de `simctl listapps`: un diccionario en el formato de texto viejo de las property lists, con una app
/// por entrada. Solo se leen los campos de primer nivel de cada app; lo demás (grupos, contenedores) va anidado.
pub fn parse_listapps(text: &str) -> Vec<App> {
    let mut apps = Vec::new();
    let mut current = App::default();
    let mut depth = 0i32;
    for line in text.lines() {
        let line = line.trim();
        if depth == 2 {
            if let Some((key, value)) = line.strip_suffix(';').and_then(|l| l.split_once(" = ")) {
                let value = value.trim().trim_matches('"');
                match key.trim().trim_matches('"') {
                    "CFBundleIdentifier" => current.bundle = value.into(),
                    "CFBundleDisplayName" => current.name = value.into(),
                    "CFBundleName" if current.name.is_empty() => current.name = value.into(),
                    "CFBundleExecutable" => current.executable = value.into(),
                    "ApplicationType" => current.user = value == "User",
                    _ => {}
                }
            }
        }
        if line.ends_with('{') || line.ends_with('(') {
            depth += 1;
            if depth == 2 {
                current = App::default();
            }
        } else if line.starts_with('}') || line.starts_with(')') {
            if depth == 2 && !current.bundle.is_empty() {
                apps.push(std::mem::take(&mut current));
            }
            depth -= 1;
        }
    }
    apps.sort_by(|a, b| a.bundle.cmp(&b.bundle));
    apps
}

/// Los argumentos de `log show` para leer los últimos `seconds` segundos: los de una app (`app`: su bundle id y el
/// nombre de su proceso) y, con `errors`, solo errores y fallas.
pub fn log_args(seconds: u64, app: Option<(&str, &str)>, errors: bool, debug: bool) -> Vec<String> {
    let mut args: Vec<String> = ["--style", "compact", "--last"].map(String::from).to_vec();
    args.push(format!("{}s", seconds.clamp(1, 3600)));
    if debug {
        args.extend(["--info".into(), "--debug".into()]);
    }
    let mut wanted = Vec::new();
    if let Some((bundle, process)) = app {
        // Las comillas y las barras no son de un bundle id ni de un nombre de proceso: afuera, que cortarían el
        // texto del predicado.
        let clean = |s: &str| s.replace(['"', '\\'], "");
        let mut one = format!("subsystem BEGINSWITH \"{}\"", clean(bundle));
        if !process.is_empty() {
            one = format!("({one} OR process == \"{}\")", clean(process));
        }
        wanted.push(one);
    }
    if errors {
        wanted.push("messageType IN {\"error\", \"fault\"}".into());
    }
    if !wanted.is_empty() {
        args.push("--predicate".into());
        args.push(wanted.join(" AND "));
    }
    args
}
