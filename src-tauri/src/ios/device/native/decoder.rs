//! El HEVC del aparato → `CVPixelBuffer` con `IOSurface`, por VideoToolbox (público). El decodificador de
//! verdad corre en el servicio de video de macOS (hardware); un cuadro malo vuelve como error, no tira la
//! app.
//!
//! Cada cuadro decodificado va al `sink`, que lo pone en las capas de las pantallas abiertas.

use std::ffi::c_void;
use std::ptr;

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_foundation::{NSDictionary, NSNumber, NSString};

use crate::ios::device::model::{AccessUnit, ParamSets};

pub type OSStatus = i32;
type CFTypeRef = *const c_void;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct CMTime {
    value: i64,
    timescale: i32,
    flags: u32,
    epoch: i64,
}

type OutputCallback = unsafe extern "C" fn(
    refcon: *mut c_void,
    source_frame: *mut c_void,
    status: OSStatus,
    info_flags: u32,
    image: *mut c_void,
    pts: CMTime,
    duration: CMTime,
);

#[repr(C)]
struct OutputCallbackRecord {
    callback: OutputCallback,
    refcon: *mut c_void,
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(cf: CFTypeRef);
    fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
    static kCFBooleanTrue: CFTypeRef;
}

#[link(name = "CoreMedia", kind = "framework")]
unsafe extern "C" {
    fn CMVideoFormatDescriptionCreateFromHEVCParameterSets(
        allocator: CFTypeRef,
        count: usize,
        pointers: *const *const u8,
        sizes: *const usize,
        nal_header_length: i32,
        extensions: CFTypeRef,
        out: *mut *mut c_void,
    ) -> OSStatus;
    fn CMBlockBufferCreateWithMemoryBlock(
        allocator: CFTypeRef,
        memory: *mut c_void,
        length: usize,
        block_allocator: CFTypeRef,
        custom_source: *const c_void,
        offset: usize,
        data_length: usize,
        flags: u32,
        out: *mut *mut c_void,
    ) -> OSStatus;
    fn CMBlockBufferReplaceDataBytes(source: *const c_void, dest: *mut c_void, offset: usize, length: usize) -> OSStatus;
    fn CMSampleBufferCreateReady(
        allocator: CFTypeRef,
        data: *mut c_void,
        format: *mut c_void,
        samples: isize,
        timing_count: isize,
        timing: *const c_void,
        size_count: isize,
        sizes: *const usize,
        out: *mut *mut c_void,
    ) -> OSStatus;
}

#[link(name = "VideoToolbox", kind = "framework")]
unsafe extern "C" {
    fn VTDecompressionSessionCreate(
        allocator: CFTypeRef,
        format: *mut c_void,
        decoder_spec: CFTypeRef,
        image_attributes: CFTypeRef,
        callback: *const OutputCallbackRecord,
        out: *mut *mut c_void,
    ) -> OSStatus;
    fn VTDecompressionSessionDecodeFrame(session: *mut c_void, sample: *mut c_void, flags: u32, source_frame: *mut c_void, info_out: *mut u32) -> OSStatus;
    fn VTDecompressionSessionWaitForAsynchronousFrames(session: *mut c_void) -> OSStatus;
    fn VTDecompressionSessionInvalidate(session: *mut c_void);
    fn VTSessionSetProperty(session: *mut c_void, key: CFTypeRef, value: CFTypeRef) -> OSStatus;
    static kVTDecompressionPropertyKey_RealTime: CFTypeRef;
}

#[link(name = "CoreVideo", kind = "framework")]
unsafe extern "C" {
    fn CVPixelBufferGetWidth(buffer: *mut c_void) -> usize;
    fn CVPixelBufferGetHeight(buffer: *mut c_void) -> usize;
    fn CVPixelBufferGetIOSurface(buffer: *mut c_void) -> *mut c_void;
    static kCVPixelBufferPixelFormatTypeKey: CFTypeRef;
    static kCVPixelBufferIOSurfacePropertiesKey: CFTypeRef;
}

/// `kCVPixelFormatType_32BGRA`: el formato que una `CALayer` muestra directo (y el que lee la foto del
/// simulador).
const BGRA: u32 = u32::from_be_bytes(*b"BGRA");
/// `kVTDecodeFrame_EnableAsynchronousDecompression`.
const ASYNC: u32 = 1;

/// Un `CVPixelBuffer` retenido. Suelto, el pool puede reutilizar la superficie.
pub struct PixelBuffer(*mut c_void);
// SAFETY: CVPixelBuffer es un objeto CF inmutable después de decodificado; retener y soltar valen desde
// cualquier hilo.
unsafe impl Send for PixelBuffer {}
unsafe impl Sync for PixelBuffer {}

impl PixelBuffer {
    /// El tamaño decodificado (con los bordes de alineación).
    pub fn size(&self) -> (u32, u32) {
        // SAFETY: buffer vivo.
        unsafe { (CVPixelBufferGetWidth(self.0) as u32, CVPixelBufferGetHeight(self.0) as u32) }
    }

    /// La `IOSurface` de abajo (+0: vive mientras viva el buffer).
    pub fn surface(&self) -> *mut AnyObject {
        // SAFETY: buffer vivo; pedido con `kCVPixelBufferIOSurfacePropertiesKey`.
        unsafe { CVPixelBufferGetIOSurface(self.0) as *mut AnyObject }
    }
}

impl Drop for PixelBuffer {
    fn drop(&mut self) {
        // SAFETY: retenido en `on_output`.
        unsafe { CFRelease(self.0) };
    }
}

/// Quien recibe los cuadros decodificados (en el hilo de VideoToolbox).
pub trait FrameSink: Send + Sync {
    fn frame(&self, buffer: PixelBuffer, arrived_ns: u64);
    fn failed(&self, status: OSStatus);
}

struct Ctx {
    sink: Box<dyn FrameSink>,
}

unsafe extern "C" fn on_output(refcon: *mut c_void, source: *mut c_void, status: OSStatus, _flags: u32, image: *mut c_void, _pts: CMTime, _dur: CMTime) {
    // SAFETY: `refcon` es el `Ctx` que vive hasta el `invalidate` (que espera los cuadros pendientes).
    let ctx = unsafe { &*(refcon as *const Ctx) };
    if status != 0 || image.is_null() {
        ctx.sink.failed(status);
        return;
    }
    // SAFETY: VideoToolbox entrega el buffer +0; se retiene para guardarlo.
    unsafe { CFRetain(image) };
    ctx.sink.frame(PixelBuffer(image), source as u64);
}

pub struct Decoder {
    session: *mut c_void,
    format: *mut c_void,
    params: ParamSets,
    ctx: *mut Ctx,
}

// SAFETY: una sesión de VideoToolbox acepta llamadas de cualquier hilo (de a una: el `Decoder` lo usa uno
// solo).
unsafe impl Send for Decoder {}

impl Decoder {
    /// Un decodificador para estos conjuntos de parámetros (VPS, SPS, PPS).
    pub fn new(params: &ParamSets, sink: Box<dyn FrameSink>) -> Result<Decoder, String> {
        let sets = [&params.vps, &params.sps, &params.pps];
        let pointers: Vec<*const u8> = sets.iter().map(|s| s.as_ptr()).collect();
        let sizes: Vec<usize> = sets.iter().map(|s| s.len()).collect();
        let mut format = ptr::null_mut();
        // SAFETY: los punteros y tamaños son de los vectores vivos acá; CoreMedia copia lo que necesita.
        let status = unsafe {
            CMVideoFormatDescriptionCreateFromHEVCParameterSets(ptr::null(), 3, pointers.as_ptr(), sizes.as_ptr(), 4, ptr::null(), &mut format)
        };
        if status != 0 || format.is_null() {
            return Err(format!("El video del aparato vino con parámetros que macOS no aceptó ({status})."));
        }
        // Salida en BGRA, en una IOSurface (la capa la muestra directo, sin copiar).
        // SAFETY: las claves son `CFString` constantes de CoreVideo (toll-free con `NSString`).
        let attributes: Retained<NSDictionary<NSString, AnyObject>> = unsafe {
            let format_key = &*(kCVPixelBufferPixelFormatTypeKey as *const NSString);
            let surface_key = &*(kCVPixelBufferIOSurfacePropertiesKey as *const NSString);
            let empty: Retained<NSDictionary<NSString, AnyObject>> = NSDictionary::new();
            let bgra = NSNumber::new_u32(BGRA);
            NSDictionary::from_retained_objects(&[format_key, surface_key], &[Retained::into_super(Retained::into_super(bgra)).into(), Retained::into_super(empty).into()])
        };
        let ctx = Box::into_raw(Box::new(Ctx { sink }));
        let record = OutputCallbackRecord { callback: on_output, refcon: ctx as *mut c_void };
        let mut session = ptr::null_mut();
        // SAFETY: formato y atributos vivos; la sesión copia el registro.
        let status = unsafe {
            VTDecompressionSessionCreate(ptr::null(), format, ptr::null(), Retained::as_ptr(&attributes) as CFTypeRef, &record, &mut session)
        };
        if status != 0 || session.is_null() {
            // SAFETY: creados arriba.
            unsafe {
                CFRelease(format);
                drop(Box::from_raw(ctx));
            }
            return Err(format!("macOS no abrió el decodificador de HEVC ({status})."));
        }
        // Tiempo real: el cuadro más nuevo importa más que la fila.
        // SAFETY: clave y valor constantes.
        unsafe { VTSessionSetProperty(session, kVTDecompressionPropertyKey_RealTime, kCFBooleanTrue) };
        Ok(Decoder { session, format, params: params.clone(), ctx })
    }

    /// Los parámetros con los que nació: si el aparato manda otros (giró, cambió la resolución), hay que
    /// rehacerlo.
    pub fn params(&self) -> &ParamSets {
        &self.params
    }

    /// Manda el cuadro (asíncrono: el resultado va al `sink`). `arrived_ns` vuelve junto, para medir el
    /// atraso.
    pub fn decode(&mut self, unit: &AccessUnit, arrived_ns: u64) -> Result<(), String> {
        let data = unit.avcc();
        let len = data.len();
        let mut block = ptr::null_mut();
        // SAFETY: bloque nuevo del tamaño justo; los bytes se copian adentro.
        unsafe {
            let status = CMBlockBufferCreateWithMemoryBlock(ptr::null(), ptr::null_mut(), len, ptr::null(), ptr::null(), 0, len, 0, &mut block);
            if status != 0 || block.is_null() {
                return Err(format!("CMBlockBuffer ({status})"));
            }
            let status = CMBlockBufferReplaceDataBytes(data.as_ptr() as *const c_void, block, 0, len);
            if status != 0 {
                CFRelease(block);
                return Err(format!("CMBlockBuffer ({status})"));
            }
            let mut sample = ptr::null_mut();
            let status = CMSampleBufferCreateReady(ptr::null(), block, self.format, 1, 0, ptr::null(), 1, &len, &mut sample);
            CFRelease(block);
            if status != 0 || sample.is_null() {
                return Err(format!("CMSampleBuffer ({status})"));
            }
            let mut info = 0u32;
            let status = VTDecompressionSessionDecodeFrame(self.session, sample, ASYNC, arrived_ns as *mut c_void, &mut info);
            CFRelease(sample);
            if status != 0 {
                return Err(format!("El decodificador rechazó el cuadro ({status})."));
            }
        }
        Ok(())
    }
}

impl Drop for Decoder {
    fn drop(&mut self) {
        // SAFETY: la sesión espera los cuadros en vuelo antes de soltar el `Ctx` que usa el callback.
        unsafe {
            VTDecompressionSessionWaitForAsynchronousFrames(self.session);
            VTDecompressionSessionInvalidate(self.session);
            CFRelease(self.session);
            CFRelease(self.format);
            drop(Box::from_raw(self.ctx));
        }
    }
}
