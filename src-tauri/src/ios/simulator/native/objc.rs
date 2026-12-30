//! Llamadas al runtime de Objective-C para las clases privadas de CoreSimulator y de SimulatorKit.
//!
//! Por qué no `msg_send!`: los objetos de pantalla y de IO del simulador son proxies remotos
//! (`ROCKRemoteProxy`) que solo reenvían los mensajes, así que el método no existe en la clase, y en debug
//! el `msg_send!` de objc2 entra en pánico ("method not found") antes de mandar. Acá el mensaje va directo
//! por `objc_msgSend`, con la firma comprobada en el binario (ver `docs/IOS.md`). En arm64 `objc_msgSend`
//! sirve para cualquier retorno, incluso estructuras.

use std::ffi::{c_char, CStr};

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Sel};

#[link(name = "objc", kind = "dylib")]
unsafe extern "C" {
    fn objc_msgSend();
}

/// `call!(obj, sel!(a:b:), x: T, y: U => R)`: manda el mensaje con esa firma exacta.
macro_rules! call {
    ($obj:expr, $sel:expr $(, $arg:expr => $ty:ty)* ; -> $ret:ty) => {{
        let f: unsafe extern "C" fn(*mut objc2::runtime::AnyObject, objc2::runtime::Sel $(, $ty)*) -> $ret =
            std::mem::transmute($crate::ios::simulator::native::objc::msg_send_ptr());
        f($obj as *mut objc2::runtime::AnyObject, $sel $(, $arg)*)
    }};
}
pub(crate) use call;

pub fn msg_send_ptr() -> unsafe extern "C" fn() {
    objc_msgSend
}

/// La clase por su nombre, si su framework está cargado.
pub fn class(name: &CStr) -> Option<*mut AnyObject> {
    AnyClass::get(name).map(|c| c as *const AnyClass as *mut AnyObject)
}

/// Un objeto devuelto sin posesión (+0): lo retiene para guardarlo.
///
/// # Safety
/// `ptr` es nulo o un objeto vivo.
pub unsafe fn retain(ptr: *mut AnyObject) -> Option<Retained<AnyObject>> {
    unsafe { Retained::retain(ptr) }
}

/// `-[obj respondsToSelector:]`.
///
/// # Safety
/// `obj` es un objeto vivo.
pub unsafe fn responds(obj: *mut AnyObject, sel: Sel) -> bool {
    unsafe { call!(obj, objc2::sel!(respondsToSelector:), sel => Sel; -> bool) }
}

/// `NSString` → `String`.
///
/// # Safety
/// `s` es nulo o un `NSString` vivo.
pub unsafe fn string(s: *mut AnyObject) -> String {
    if s.is_null() {
        return String::new();
    }
    let raw: *const c_char = unsafe { call!(s, objc2::sel!(UTF8String); -> *const c_char) };
    if raw.is_null() { String::new() } else { unsafe { CStr::from_ptr(raw) }.to_string_lossy().into_owned() }
}

/// Un `NSString` nuevo, para pasar como argumento.
pub fn ns_string(text: &str) -> Retained<objc2_foundation::NSString> {
    objc2_foundation::NSString::from_str(text)
}

/// Un objeto que vive en otro hilo: los del simulador (aparato, cliente de HID) aceptan mensajes de
/// cualquier hilo, porque por debajo es XPC; el `Retained` no lo sabe.
pub struct Shared(pub Retained<AnyObject>);
// SAFETY: acá solo se guardan objetos de CoreSimulator/SimulatorKit, que hablan con el servicio por XPC y
// están hechos para llamarse desde cualquier cola (el propio Simulator los usa desde varias).
unsafe impl Send for Shared {}
unsafe impl Sync for Shared {}

impl Shared {
    pub fn ptr(&self) -> *mut AnyObject {
        Retained::as_ptr(&self.0) as *mut AnyObject
    }
}

/// Las firmas de los bloques que van al simulador. ROCKit (que reenvía la llamada al servicio de
/// CoreSimulator) serializa el bloque por su firma y rechaza uno que no la tenga ("Block is missing
/// signature field"); en Objective-C la pone clang solo, en Rust hay que decirla. Iguales a las del
/// protocolo `SimScreen`.
pub mod blocks {
    use std::ffi::CStr;

    use block2::ManualBlockEncoding;
    use objc2::runtime::AnyObject;

    /// `void (^)(void)`: cuadro nuevo.
    pub struct Frame;
    // SAFETY: la firma corresponde a los tipos.
    unsafe impl ManualBlockEncoding for Frame {
        type Arguments = ();
        type Return = ();
        const ENCODING_CSTR: &'static CStr = c"v8@?0";
    }

    /// `void (^)(IOSurface *, IOSurface *)`: cambió la superficie sin y con máscara.
    pub struct Surfaces;
    // SAFETY: ídem.
    unsafe impl ManualBlockEncoding for Surfaces {
        type Arguments = (*mut AnyObject, *mut AnyObject);
        type Return = ();
        const ENCODING_CSTR: &'static CStr = c"v24@?0@\"IOSurface\"8@\"IOSurface\"16";
    }

    /// `void (^)(id<SimScreenProperties>)`.
    pub struct Properties;
    // SAFETY: ídem.
    unsafe impl ManualBlockEncoding for Properties {
        type Arguments = (*mut AnyObject,);
        type Return = ();
        const ENCODING_CSTR: &'static CStr = c"v16@?0@\"<SimScreenProperties>\"8";
    }

    /// `void (^)(NSError *)`: terminó el envío de HID.
    pub struct Done;
    // SAFETY: ídem.
    unsafe impl ManualBlockEncoding for Done {
        type Arguments = (*mut AnyObject,);
        type Return = ();
        const ENCODING_CSTR: &'static CStr = c"v16@?0@\"NSError\"8";
    }

}
