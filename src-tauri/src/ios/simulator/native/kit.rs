//! Carga CoreSimulator y SimulatorKit del Xcode instalado y encuentra las funciones de Indigo (el HID del
//! simulador). Una vez por proceso; sin Xcode, cada llamada devuelve el mismo error explicando qué falta.

use std::ffi::{c_void, CString};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct CGPoint {
    pub x: f64,
    pub y: f64,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct CGSize {
    pub width: f64,
    pub height: f64,
}

/// `IndigoHIDMessageForMouseNSEvent(punto0, punto1, destino, tipo de NSEvent, tamaño, borde)`. Con tamaño
/// (1, 1) el punto es la proporción de la pantalla, como lo llama el propio SimulatorKit.
pub type MouseFn = unsafe extern "C" fn(*const CGPoint, *const CGPoint, u32, u64, CGSize, u64) -> *mut c_void;
/// `IndigoHIDMessageForButton(origen, dirección, destino)`.
pub type ButtonFn = unsafe extern "C" fn(i32, i32, i32) -> *mut c_void;
/// `IndigoHIDMessageForKeyboardArbitrary(uso HID, dirección)`.
pub type KeyFn = unsafe extern "C" fn(u32, u32) -> *mut c_void;

pub struct Kit {
    pub mouse: MouseFn,
    pub button: ButtonFn,
    pub key: KeyFn,
    pub developer_dir: PathBuf,
}

const CORE_SIMULATOR: &str = "/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator";

/// SimulatorKit cambió de lugar entre versiones del Xcode: hoy está en `Contents/SharedFrameworks`.
fn simulator_kit(developer: &Path) -> Option<PathBuf> {
    let contents = developer.parent()?;
    [
        contents.join("SharedFrameworks/SimulatorKit.framework/SimulatorKit"),
        developer.join("Library/PrivateFrameworks/SimulatorKit.framework/SimulatorKit"),
    ]
    .into_iter()
    .find(|p| p.exists())
}

fn open(path: &Path) -> Result<*mut c_void, String> {
    let c = CString::new(path.to_string_lossy().as_bytes()).map_err(|e| e.to_string())?;
    // SAFETY: ruta terminada en cero; los frameworks del Xcode se pueden cargar más de una vez.
    let handle = unsafe { libc::dlopen(c.as_ptr(), libc::RTLD_NOW) };
    if handle.is_null() { Err(format!("No se pudo cargar {}.", path.display())) } else { Ok(handle) }
}

fn symbol(handle: *mut c_void, name: &str) -> Result<*mut c_void, String> {
    let c = CString::new(name).map_err(|e| e.to_string())?;
    // SAFETY: `handle` vino de `dlopen` y nunca se cierra.
    let ptr = unsafe { libc::dlsym(handle, c.as_ptr()) };
    if ptr.is_null() {
        Err(format!("Esta versión del Xcode no tiene `{name}`: Control Code todavía no sabe usar sus simuladores."))
    } else {
        Ok(ptr)
    }
}

fn load() -> Result<Kit, String> {
    let developer_dir = crate::ios::developer_dir().ok_or("No se encontró el Xcode. Instalalo y elegilo con `xcode-select`.")?;
    if !Path::new(CORE_SIMULATOR).exists() {
        return Err("No se encontró CoreSimulator. Instalá el Xcode y abrilo una vez para que instale los simuladores.".into());
    }
    open(Path::new(CORE_SIMULATOR))?;
    let kit_path = simulator_kit(&developer_dir).ok_or_else(|| {
        format!("No se encontró el SimulatorKit del Xcode en {}. Revisá `xcode-select -p`.", developer_dir.display())
    })?;
    let kit = open(&kit_path)?;
    // SAFETY: las firmas se comprobaron en el binario de SimulatorKit (Xcode 27) y son las que usa él
    // mismo.
    unsafe {
        Ok(Kit {
            mouse: std::mem::transmute::<*mut c_void, MouseFn>(symbol(kit, "IndigoHIDMessageForMouseNSEvent")?),
            button: std::mem::transmute::<*mut c_void, ButtonFn>(symbol(kit, "IndigoHIDMessageForButton")?),
            key: std::mem::transmute::<*mut c_void, KeyFn>(symbol(kit, "IndigoHIDMessageForKeyboardArbitrary")?),
            developer_dir,
        })
    }
}

/// Los frameworks cargados, o por qué no se puede.
pub fn kit() -> Result<&'static Kit, String> {
    static KIT: OnceLock<Result<Kit, String>> = OnceLock::new();
    KIT.get_or_init(load).as_ref().map_err(Clone::clone)
}
