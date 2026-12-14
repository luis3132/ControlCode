//! La pantalla del iPhone físico dentro de la ventana: una NSView nuestra por encima del webview, como la
//! del simulador (`simulator::native::view`), cuya subcapa muestra la `IOSurface` del cuadro decodificado.
//! La máscara (esquinas, parte a la vista y huecos donde hay menús de la app) es la misma del simulador.
//!
//! El clic y el arrastre pasan a ser un toque en el aparato (en proporción de la pantalla, que la vista
//! muestra ya recortada); con la vista en foco, el teclado de la Mac escribe en él. Es la persona usándolo:
//! no pide confirmación. Fuera de la región a la vista, el clic es del webview.
//!
//! Las vistas corren en el hilo de la interfaz; los cuadros entran a las capas por la cola del `Presenter`.

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, VecDeque};
use std::ffi::c_void;
use std::sync::{Arc, Mutex, OnceLock};

use dispatch2::{DispatchQoS, DispatchQueue, DispatchQueueAttr, DispatchRetained, DispatchTime};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject};
use objc2::{define_class, msg_send, sel, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{NSEvent, NSResponder, NSView};
use objc2_foundation::{NSPoint, NSRect, NSSize};

use super::decoder::{FrameSink, OSStatus, PixelBuffer};
use crate::ios::device::model::{self, Edge, Pinch, ScrollDrag, ScrollPhase, TouchPhase};
use crate::ios::device::session::InputTx;
use crate::ios::simulator::model::{Place, Rect};
use crate::ios::simulator::native::objc::{call, class, ns_string, retain, Shared};
use crate::ios::simulator::native::view::{apply_region, cg_rect, transaction, AppliedRegion, CGRect};

pub struct Ivars {
    /// La subcapa con el cuadro (la capa de la vista guarda el fondo y la máscara).
    content: Retained<AnyObject>,
    /// Por dónde van el toque y el teclado al aparato.
    input: InputTx,
    /// El dedo que está en la pantalla: el borde del que salió (queda el mismo hasta soltar) y el último
    /// envío de arrastre.
    touch: Cell<Option<(Edge, std::time::Instant)>>,
    /// El dedo del desplazamiento con dos dedos y los dos del pellizco.
    scroll: RefCell<ScrollDrag>,
    pinch: RefCell<Pinch>,
    /// Dónde la vista se queda con el mouse, en coordenadas de la vista (origen arriba). Vacío = nada a la
    /// vista.
    region: RefCell<Vec<Rect>>,
    applied: RefCell<Option<AppliedRegion>>,
    /// El aparato, para avisar que la persona lo está usando.
    device: String,
}

define_class!(
    // SAFETY: NSView no pone requisitos para heredar; `MirrorView` no implementa Drop.
    #[unsafe(super(NSView, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "ControlCodeDeviceView"]
    #[ivars = Ivars]
    pub struct MirrorView;

    impl MirrorView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool {
            true
        }

        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _event: *mut NSEvent) -> bool {
            true
        }

        #[unsafe(method(acceptsFirstResponder))]
        fn accepts_first_responder(&self) -> bool {
            true
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            if let Some(window) = self.window() {
                window.makeFirstResponder(Some(self));
            }
            crate::ios::user_touched(&self.ivars().device);
            self.touch(event, TouchPhase::Start);
        }

        #[unsafe(method(mouseDragged:))]
        fn mouse_dragged(&self, event: &NSEvent) {
            self.touch(event, TouchPhase::Move);
        }

        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, event: &NSEvent) {
            self.touch(event, TouchPhase::End);
        }

        // El botón derecho no tiene equivalente en el aparato: se queda acá.
        #[unsafe(method(rightMouseDown:))]
        fn right_mouse_down(&self, _event: &NSEvent) {}

        /// Desplazamiento con dos dedos (y la rueda del mouse) → un dedo arrastrando en el aparato.
        #[unsafe(method(scrollWheel:))]
        fn scroll_wheel(&self, event: &NSEvent) {
            self.scroll(event);
        }

        /// Pellizco del trackpad → dos dedos alrededor del cursor.
        #[unsafe(method(magnifyWithEvent:))]
        fn magnify_with_event(&self, event: &NSEvent) {
            self.pinch(event);
        }

        /// Atajos con ⌘ en el espejo con foco: ⌘↑/⌘↓ volumen, ⌘L lateral, ⌘⇧H inicio. Solo cuando la
        /// pantalla es la primera en responder: fuera de ella, el atajo es de la app.
        #[unsafe(method(performKeyEquivalent:))]
        fn perform_key_equivalent(&self, event: &NSEvent) -> bool {
            let focused = self.window().and_then(|w| w.firstResponder()).is_some_and(|r| std::ptr::eq(Retained::as_ptr(&r).cast::<u8>(), (self as *const Self).cast::<u8>()));
            focused && self.shortcut(event)
        }

        #[unsafe(method(keyDown:))]
        fn key_down(&self, event: &NSEvent) {
            self.key(event, true);
        }

        #[unsafe(method(keyUp:))]
        fn key_up(&self, event: &NSEvent) {
            self.key(event, false);
        }

        #[unsafe(method(cursorUpdate:))]
        fn cursor_update(&self, _event: &NSEvent) {
            // SAFETY: NSCursor, público.
            unsafe {
                let arrow = call!(class(c"NSCursor").expect("AppKit"), sel!(arrowCursor); -> *mut AnyObject);
                call!(arrow, sel!(set); -> ());
            }
        }

        /// Fuera de la región (fuera de la vista o debajo de un menú de la app) el clic es del webview.
        #[unsafe(method(hitTest:))]
        fn hit_test(&self, point: NSPoint) -> *mut NSView {
            if self.isHidden() {
                return std::ptr::null_mut();
            }
            // SAFETY: la superview se lee en el hilo de la interfaz.
            let superview = unsafe { self.superview() };
            let local = self.convertPoint_fromView(point, superview.as_deref());
            let region = self.ivars().region.borrow();
            if region.iter().any(|r| r.contains(local.x, local.y)) { self as *const Self as *mut NSView } else { std::ptr::null_mut() }
        }
    }
);

impl MirrorView {
    fn create(mtm: MainThreadMarker, device: &str, input: InputTx) -> Retained<Self> {
        let gravity = ns_string("resize");
        // SAFETY: CALayer, público; `layer` devuelve +0 (autorelease) y la subcapa queda retenida en los
        // ivars.
        let content = unsafe {
            let content = call!(class(c"CALayer").expect("QuartzCore"), sel!(layer); -> *mut AnyObject);
            call!(content, sel!(setContentsGravity:), Retained::as_ptr(&gravity) as *mut AnyObject => *mut AnyObject; -> ());
            retain(content).expect("CALayer")
        };
        let this = Self::alloc(mtm).set_ivars(Ivars {
            content, input, touch: Cell::new(None), scroll: RefCell::new(ScrollDrag::default()), pinch: RefCell::new(Pinch::default()),
            region: RefCell::new(Vec::new()), applied: RefCell::new(None), device: device.to_string(),
        });
        let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(1.0, 1.0));
        let view: Retained<Self> = unsafe { msg_send![super(this), initWithFrame: frame] };
        // SAFETY: CALayer, público. Capa nuestra (layer-hosting), transparente: hasta el primer cuadro (y
        // sin conexión) se ve el estado que el frontend dibuja debajo.
        unsafe {
            let layer = call!(class(c"CALayer").expect("QuartzCore"), sel!(layer); -> *mut AnyObject);
            call!(layer, sel!(setOpaque:), false => bool; -> ());
            call!(layer, sel!(addSublayer:), Retained::as_ptr(&view.ivars().content) as *mut AnyObject => *mut AnyObject; -> ());
            call!(&*view as *const Self as *mut AnyObject, sel!(setLayer:), layer => *mut AnyObject; -> ());
        }
        view.setWantsLayer(true);
        // Cursor de flecha sobre la pantalla (sin esto queda el de la página de abajo).
        // SAFETY: NSTrackingArea, público; `addTrackingArea:` retiene el área.
        unsafe {
            const CURSOR_UPDATE: usize = 0x04;
            const ACTIVE_ALWAYS: usize = 0x80;
            const IN_VISIBLE_RECT: usize = 0x200;
            let area = call!(class(c"NSTrackingArea").expect("AppKit"), sel!(alloc); -> *mut AnyObject);
            let area = call!(area, sel!(initWithRect:options:owner:userInfo:),
                cg_rect(0.0, 0.0, 0.0, 0.0) => CGRect, CURSOR_UPDATE | ACTIVE_ALWAYS | IN_VISIBLE_RECT => usize,
                &*view as *const Self as *mut AnyObject => *mut AnyObject, std::ptr::null_mut::<AnyObject>() => *mut AnyObject; -> *mut AnyObject);
            call!(&*view as *const Self as *mut AnyObject, sel!(addTrackingArea:), area => *mut AnyObject; -> ());
            let _ = Retained::from_raw(area);
        }
        view
    }

    /// Clic → toque. El arrastre va como mucho cada 8 ms (iOS lee la velocidad por el intervalo; más que
    /// eso solo llena la fila). El borde es el de donde salió el dedo.
    fn touch(&self, event: &NSEvent, phase: TouchPhase) {
        const MOVE_EVERY: std::time::Duration = std::time::Duration::from_millis(8);
        let point = self.convertPoint_fromView(event.locationInWindow(), None);
        let bounds = self.bounds();
        let Some((ratio, edge)) = model::view_touch(point.x, point.y, bounds.size.width, bounds.size.height) else { return };
        let now = std::time::Instant::now();
        let state = &self.ivars().touch;
        let edge = match (phase, state.get()) {
            (TouchPhase::Start, _) => edge,
            (_, Some((held, _))) => held,
            (_, None) => return,
        };
        if phase == TouchPhase::Move && state.get().is_some_and(|(_, last)| now.duration_since(last) < MOVE_EVERY) {
            return;
        }
        state.set(if phase == TouchPhase::End { None } else { Some((edge, now)) });
        self.ivars().input.send(vec![model::touch_line(phase, ratio, None, edge)]);
    }

    fn phase_of(event: &NSEvent) -> Option<ScrollPhase> {
        // NSEventPhase: began 1, stationary 2, changed 4, ended 8, cancelled 16, mayBegin 32.
        let phase = event.phase().0;
        Some(match phase {
            0 => ScrollPhase::None,
            p if p & 0x1 != 0 => ScrollPhase::Began,
            p if p & 0x4 != 0 => ScrollPhase::Changed,
            p if p & (0x8 | 0x10) != 0 => ScrollPhase::Ended,
            _ => return None,
        })
    }

    fn send_points(&self, phase: TouchPhase, a: (f64, f64), b: Option<(f64, f64)>) {
        let bounds = self.bounds();
        let (w, h) = (bounds.size.width, bounds.size.height);
        let ratio = |p: (f64, f64)| crate::ios::simulator::model::touch_ratio(p.0, p.1, w, h);
        let Some(ra) = ratio(a) else { return };
        let rb = b.and_then(ratio);
        self.ivars().input.send(vec![model::touch_line(phase, ra, rb, Edge::None)]);
    }

    fn scroll(&self, event: &NSEvent) {
        // Con el dedo del mouse en la pantalla, el desplazamiento espera (no se pueden tener dos gestos de
        // un dedo a la vez).
        if self.ivars().touch.get().is_some() {
            return;
        }
        let Some(phase) = Self::phase_of(event) else { return };
        let cursor = self.convertPoint_fromView(event.locationInWindow(), None);
        let bounds = self.bounds();
        let momentum = event.momentumPhase().0 != 0;
        let steps = self.ivars().scroll.borrow_mut().event(
            phase, momentum, (cursor.x, cursor.y), (event.scrollingDeltaX(), event.scrollingDeltaY()),
            event.hasPreciseScrollingDeltas(), (bounds.size.width, bounds.size.height),
        );
        for (touch, point) in steps {
            self.send_points(touch, point, None);
        }
    }

    fn pinch(&self, event: &NSEvent) {
        let Some(phase) = Self::phase_of(event) else { return };
        let cursor = self.convertPoint_fromView(event.locationInWindow(), None);
        let bounds = self.bounds();
        if let Some((touch, a, b)) = self.ivars().pinch.borrow_mut().event(phase, (cursor.x, cursor.y), event.magnification(), (bounds.size.width, bounds.size.height)) {
            self.send_points(touch, a, Some(b));
        }
    }

    fn shortcut(&self, event: &NSEvent) -> bool {
        const COMMAND: usize = 1 << 20;
        const SHIFT: usize = 1 << 17;
        let flags = event.modifierFlags().0;
        let Some(action) = model::shortcut(event.keyCode(), flags & COMMAND != 0, flags & SHIFT != 0) else { return false };
        let input = self.ivars().input.clone();
        // El botón queda apretado un instante (iOS no ve un apretón de 0 ms), fuera del hilo de la
        // interfaz.
        let _ = std::thread::Builder::new().name("cc-ios-atajo".into()).spawn(move || match action {
            model::Shortcut::Button(name) => {
                if let (Ok(down), Ok(up)) = (model::button_state_line(name, true), model::button_state_line(name, false)) {
                    input.send(vec![down]);
                    std::thread::park_timeout(std::time::Duration::from_millis(90));
                    input.send(vec![up]);
                }
            }
            model::Shortcut::Home => {
                if let Some(g) = model::gesture("home") {
                    crate::ios::device::ops::drag(&input, g.from, g.to, g.ms, g.edge, g.hold_ms);
                }
            }
        });
        true
    }

    /// Teclas de la Mac → teclado del aparato: las que tienen nombre por el código de la tecla, el resto
    /// por el carácter (teclado estadounidense).
    fn key(&self, event: &NSEvent, down: bool) {
        const SHIFT: u32 = 0xE1;
        let state = if down { "down" } else { "up" };
        let named = match event.keyCode() {
            36 | 76 => Some(0x28),
            53 => Some(0x29),
            51 => Some(0x2a),
            48 => Some(0x2b),
            123 => Some(0x50),
            124 => Some(0x4f),
            125 => Some(0x51),
            126 => Some(0x52),
            _ => None,
        };
        let mut lines = Vec::new();
        if let Some(usage) = named {
            lines.push(format!("key {usage} {state}"));
        } else if let Some(text) = event.characters() {
            for c in text.to_string().chars() {
                if let Some((usage, shift)) = crate::ios::simulator::model::char_usage(c) {
                    if shift && down {
                        lines.push(format!("key {SHIFT} down"));
                    }
                    lines.push(format!("key {usage} {state}"));
                    if shift && !down {
                        lines.push(format!("key {SHIFT} up"));
                    }
                }
            }
        }
        self.ivars().input.send(lines);
    }

    fn layer(&self) -> *mut AnyObject {
        // SAFETY: la vista tiene la capa que le puso `create`.
        unsafe { call!(self as *const Self as *mut AnyObject, sel!(layer); -> *mut AnyObject) }
    }

    /// La subcapa ocupa la vista entera; el cuadro se estira en ella (el recorte saca los bordes del
    /// video).
    fn fit(&self) {
        let bounds = self.bounds();
        let content = Retained::as_ptr(&self.ivars().content) as *mut AnyObject;
        // SAFETY: CALayer, público, en el hilo de la interfaz, sin animación.
        unsafe { transaction(|| call!(content, sel!(setFrame:), cg_rect(0.0, 0.0, bounds.size.width, bounds.size.height) => CGRect; -> ())) };
    }

    fn set_region(&self, visible: Rect, holes: &[Rect], radius: f64) {
        let bounds = self.bounds();
        // SAFETY: la capa de la vista, en el hilo de la interfaz.
        unsafe { apply_region(self.layer(), bounds.size.width, bounds.size.height, visible, holes, radius, &self.ivars().applied) };
        *self.ivars().region.borrow_mut() = crate::ios::simulator::model::subtract(visible, holes);
    }
}

// ── Los cuadros: de VideoToolbox a las capas ──

/// La cola de los cuadros: serial y con la prioridad de la interfaz, pero fuera de ella.
fn frame_queue() -> &'static DispatchQueue {
    static QUEUE: OnceLock<DispatchRetained<DispatchQueue>> = OnceLock::new();
    QUEUE.get_or_init(|| {
        let attr = DispatchQueueAttr::with_qos_class(DispatchQueueAttr::SERIAL, DispatchQoS::UserInteractive, 0);
        DispatchQueue::new("controlcode.iphone.frames", Some(&attr))
    })
}

/// Como mucho cuántos cuadros mostrados quedan retenidos esperando a que la pantalla suelte la superficie
/// (`model::release_plan`).
const HELD_CAP: usize = 16;

/// El diagnóstico de `CC_IPHONE_FPS=1`: cada segundo, cuadros mostrados, intervalo más largo y atrasos.
#[derive(Default)]
struct Stats {
    start: Option<std::time::Instant>,
    last: Option<std::time::Instant>,
    frames: u32,
    max_gap_ms: f64,
    decode_ms: Vec<f64>,
    capture_ms: Vec<f64>,
    failures: u32,
    /// Cuadros que la regla vieja (3 retenidos) habría devuelto al pool con la pantalla todavía usándolos;
    /// y los soltados a la fuerza.
    unsafe_before: usize,
    forced: usize,
    held_max: usize,
}

/// Las capas que muestran un aparato y su último cuadro. Una por aparato, compartida por las pantallas.
pub struct Presenter {
    layers: Mutex<Vec<(String, Shared)>>,
    display: Mutex<Option<(u32, u32)>>,
    held: Mutex<VecDeque<(PixelBuffer, u64)>>,
    capture_fence: model::CaptureFence,
    failures: std::sync::atomic::AtomicU32,
    presented: std::sync::atomic::AtomicU64,
    pacing: Mutex<Pacing>,
    generation: std::sync::atomic::AtomicU64,
    last_shown: std::sync::atomic::AtomicU64,
    stats: Mutex<Stats>,
    /// Atraso de la captura en el aparato hasta la llegada a la Mac, por cuadro (estimación por RTCP), para
    /// el diagnóstico.
    capture: Mutex<HashMap<u64, f64>>,
}

#[derive(Default)]
struct Pacing {
    timestamps: HashMap<u64, u32>,
    last: Option<(u32, u64, u64)>,
}

#[link(name = "IOSurface", kind = "framework")]
unsafe extern "C" {
    fn IOSurfaceLock(buffer: *const c_void, options: u32, seed: *mut u32) -> i32;
    fn IOSurfaceUnlock(buffer: *const c_void, options: u32, seed: *mut u32) -> i32;
    fn IOSurfaceGetBaseAddress(buffer: *const c_void) -> *const u8;
    fn IOSurfaceGetBytesPerRow(buffer: *const c_void) -> usize;
    fn IOSurfaceGetWidth(buffer: *const c_void) -> usize;
    fn IOSurfaceGetHeight(buffer: *const c_void) -> usize;
    fn IOSurfaceIsInUse(buffer: *const c_void) -> bool;
}

pub fn debug_on() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| std::env::var_os("CC_IPHONE_FPS").is_some())
}

/// Un reloj monotónico en nanosegundos, común a la sesión y al callback del decodificador.
pub fn now_ns() -> u64 {
    static START: OnceLock<std::time::Instant> = OnceLock::new();
    START.get_or_init(std::time::Instant::now).elapsed().as_nanos() as u64
}

fn percentile(v: &mut [f64], q: f64) -> f64 {
    if v.is_empty() {
        return 0.0;
    }
    v.sort_by(|a, b| a.total_cmp(b));
    v[((v.len() as f64 * q) as usize).min(v.len() - 1)]
}

impl Presenter {
    pub fn new() -> Arc<Presenter> {
        Arc::new(Presenter {
            layers: Mutex::new(Vec::new()),
            display: Mutex::new(None),
            held: Mutex::new(VecDeque::new()),
            capture_fence: model::CaptureFence::default(),
            failures: std::sync::atomic::AtomicU32::new(0),
            presented: std::sync::atomic::AtomicU64::new(0),
            pacing: Mutex::new(Pacing::default()),
            generation: std::sync::atomic::AtomicU64::new(0),
            last_shown: std::sync::atomic::AtomicU64::new(0),
            stats: Mutex::new(Stats::default()),
            capture: Mutex::new(HashMap::new()),
        })
    }

    pub fn set_display(&self, display: Option<(u32, u32)>) {
        if let (Some(d), Ok(mut slot)) = (display, self.display.lock()) {
            *slot = Some(d);
        }
    }

    /// Reorienta la medida inicial de la pantalla según el tamaño de los cuadros que llegan del aparato.
    pub fn observe_frame_size(&self, coded: (u32, u32)) {
        if let Ok(mut slot) = self.display.lock() {
            if let Some(display) = *slot {
                *slot = Some(model::display_for_frame(display, coded));
            }
        }
    }

    pub fn display(&self) -> Option<(u32, u32)> {
        self.display.lock().ok().and_then(|display| *display)
    }

    pub fn note_rtp(&self, arrived: u64, timestamp: u32) {
        if let Ok(mut pace) = self.pacing.lock() {
            if pace.timestamps.len() >= 256 {
                pace.timestamps.clear();
            }
            pace.timestamps.insert(arrived, timestamp);
        }
    }

    fn delay(&self, arrived: u64, now: u64) -> std::time::Duration {
        const FRAME_NS: u64 = 16_666_667;
        // Recupera 50 µs por cuadro para reducir el atraso sin perder el ritmo del RTP.
        const RECOVERY_PER_FRAME_NS: u64 = 50_000;
        let Ok(mut pace) = self.pacing.lock() else { return std::time::Duration::ZERO };
        let Some(timestamp) = pace.timestamps.remove(&arrived) else { return std::time::Duration::ZERO };
        let target = match pace.last {
            Some((previous, old_arrival, deadline)) if arrived > old_arrival => {
                let ticks = timestamp.wrapping_sub(previous);
                if ticks > 0 && ticks < 24_000 {
                    let next = deadline + u64::from(ticks) * 1_000_000_000 / 24_000;
                    next.saturating_sub(RECOVERY_PER_FRAME_NS).clamp(now, now + FRAME_NS)
                } else {
                    now
                }
            }
            _ => now,
        };
        pace.last = Some((timestamp, arrived, target));
        std::time::Duration::from_nanos(target - now)
    }

    pub fn presented(&self) -> u64 {
        self.presented.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Cuántos cuadros rechazó el decodificador hasta ahora.
    pub fn failures(&self) -> u32 {
        self.failures.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Una pérdida, una falla de decodificación o un cambio de decodificador deja la foto sin garantías
    /// hasta otro cuadro clave.
    pub fn invalidate_capture(&self) {
        self.capture_fence.invalidate();
    }

    /// Anota el cuadro clave que recuperó las referencias del video. Los cuadros anteriores no pasan.
    pub fn capture_after_keyframe(&self, arrived_ns: u64) {
        self.capture_fence.on_keyframe(arrived_ns);
    }

    /// Guarda la estimación de captura→llegada del cuadro que llegó en `arrived_ns`.
    pub fn note_capture(&self, arrived_ns: u64, ms: f64) {
        if let Ok(mut map) = self.capture.lock() {
            if map.len() > 256 {
                map.clear();
            }
            map.insert(arrived_ns, ms);
        }
    }

    fn add_layer(self: &Arc<Self>, id: &str, layer: Shared) {
        let this = self.clone();
        let id = id.to_string();
        frame_queue().exec_async(move || {
            // El último cuadro ya aparece en la pantalla nueva, sin esperar el próximo.
            if let Some(last) = this.held.lock().ok().and_then(|h| h.back().map(|(b, _)| (b.surface(), b.size()))) {
                let rect = model::contents_rect(last.1, this.display.lock().ok().and_then(|d| *d));
                // SAFETY: superficie viva (el buffer está retenido en `held`), capa viva (retenida en
                // `layer`).
                unsafe { transaction(|| show(layer.ptr(), last.0, rect)) };
            }
            if let Ok(mut layers) = this.layers.lock() {
                layers.retain(|(other, _)| *other != id);
                layers.push((id, layer));
            }
        });
    }

    fn remove_layer(self: &Arc<Self>, id: &str) {
        let this = self.clone();
        let id = id.to_string();
        frame_queue().exec_async(move || {
            if let Ok(mut layers) = this.layers.lock() {
                layers.retain(|(other, _)| *other != id);
            }
        });
    }

    /// Los píxeles del último cuadro mostrado (BGRA, filas de `ancho * 4`), ya sin los bordes de alineación
    /// del video: la foto de los agentes. `None` = todavía no hay cuadro.
    pub fn snapshot(&self) -> Option<(Vec<u8>, usize, usize)> {
        const READ_ONLY: u32 = 1;
        let held = self.held.lock().ok()?;
        let (buffer, arrived_ns) = held.back()?;
        if !self.capture_fence.trusts(*arrived_ns) {
            return None;
        }
        let surface = buffer.surface() as *const c_void;
        if surface.is_null() {
            return None;
        }
        let display = self.display.lock().ok().and_then(|d| *d);
        // SAFETY: la superficie vive mientras el buffer está retenido en `held` (el candado se queda hasta
        // el final); la memoria solo se lee entre Lock y Unlock y dentro de `alto * bytes_por_fila`.
        unsafe {
            let (w, h, row) = (IOSurfaceGetWidth(surface), IOSurfaceGetHeight(surface), IOSurfaceGetBytesPerRow(surface));
            let (cw, ch) = model::crop_size((w as u32, h as u32), display);
            let (cw, ch) = (cw as usize, ch as usize);
            if cw == 0 || ch == 0 || row < w * 4 {
                return None;
            }
            let mut seed = 0u32;
            if IOSurfaceLock(surface, READ_ONLY, &mut seed) != 0 {
                return None;
            }
            let base = IOSurfaceGetBaseAddress(surface);
            let mut data = Vec::with_capacity(cw * ch * 4);
            if !base.is_null() {
                for y in 0..ch {
                    data.extend_from_slice(std::slice::from_raw_parts(base.add(y * row), cw * 4));
                }
            }
            IOSurfaceUnlock(surface, READ_ONLY, &mut seed);
            (!base.is_null()).then_some((data, cw, ch))
        }
    }

    /// Saca el último cuadro de las pantallas (sin conexión o en pausa): se ve el estado que el frontend
    /// dibuja debajo.
    pub fn blank(self: &Arc<Self>) {
        let this = self.clone();
        frame_queue().exec_async(move || {
            if let Ok(layers) = this.layers.lock() {
                // SAFETY: capas retenidas; `nil` es contenido válido.
                unsafe {
                    transaction(|| {
                        for (_, layer) in layers.iter() {
                            call!(layer.ptr(), sel!(setContents:), std::ptr::null_mut::<AnyObject>() => *mut AnyObject; -> ());
                        }
                    })
                };
            }
            if let Ok(mut held) = this.held.lock() {
                held.clear();
            }
            this.capture_fence.invalidate();
        });
    }

    /// Suelta los cuadros guardados (la sesión terminó).
    pub fn clear(self: &Arc<Self>) {
        self.generation.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if let Ok(mut pace) = self.pacing.lock() {
            *pace = Pacing::default();
        }
        self.capture_fence.invalidate();
        let this = self.clone();
        frame_queue().exec_async(move || {
            if let Ok(mut held) = this.held.lock() {
                held.clear();
            }
        });
    }

    fn count(&self, arrived_ns: u64, failed: bool) {
        if !debug_on() {
            return;
        }
        let Ok(mut s) = self.stats.lock() else { return };
        let now = std::time::Instant::now();
        if failed {
            s.failures += 1;
        } else {
            if let Some(last) = s.last {
                s.max_gap_ms = s.max_gap_ms.max((now - last).as_secs_f64() * 1000.0);
            }
            s.last = Some(now);
            s.frames += 1;
            let decode = now_ns().saturating_sub(arrived_ns) as f64 / 1e6;
            s.decode_ms.push(decode);
            if let Some(capture) = self.capture.lock().ok().and_then(|mut m| m.remove(&arrived_ns)) {
                s.capture_ms.push(capture + decode);
            }
        }
        let start = *s.start.get_or_insert(now);
        let elapsed = (now - start).as_secs_f64();
        if elapsed >= 1.0 {
            let (frames, gap, failures) = (s.frames, s.max_gap_ms, s.failures);
            let decode50 = percentile(&mut s.decode_ms, 0.5);
            let decode_max = percentile(&mut s.decode_ms, 1.0);
            let capture50 = percentile(&mut s.capture_ms, 0.5);
            let capture90 = percentile(&mut s.capture_ms, 0.9);
            eprintln!(
                "[ios] {:.0} cuadros/s · intervalo más largo {gap:.0} ms · llegada→cuadro p50 {decode50:.1} ms (máx {decode_max:.1}) · captura→cuadro p50 {capture50:.0} ms p90 {capture90:.0} ms (estimación) · {failures} rechazados · superficies: {} todavía en pantalla por la regla vieja, {} soltadas a la fuerza, hasta {} retenidas",
                f64::from(frames) / elapsed, s.unsafe_before, s.forced, s.held_max
            );
            *s = Stats { start: Some(now), last: s.last, ..Stats::default() };
        }
    }
}

/// Pone la superficie en la capa, con el recorte.
///
/// # Safety
/// `layer` y `surface` vivos; dentro de una transacción.
unsafe fn show(layer: *mut AnyObject, surface: *mut AnyObject, rect: (f64, f64, f64, f64)) {
    unsafe {
        call!(layer, sel!(setContents:), surface => *mut AnyObject; -> ());
        call!(layer, sel!(setContentsRect:), cg_rect(rect.0, rect.1, rect.2, rect.3) => CGRect; -> ());
    }
}

/// El `FrameSink` del decodificador: pone cada cuadro en las capas, por la cola de los cuadros.
pub struct Sink(pub Arc<Presenter>);

impl FrameSink for Sink {
    fn frame(&self, buffer: PixelBuffer, arrived_ns: u64) {
        self.0.count(arrived_ns, false);
        self.0.observe_frame_size(buffer.size());
        use std::sync::atomic::Ordering::Relaxed;
        let delay = self.0.delay(arrived_ns, now_ns());
        let this = self.0.clone();
        let generation = this.generation.load(Relaxed);
        let present = move || {
            if generation != this.generation.load(Relaxed)
                || arrived_ns <= this.last_shown.load(Relaxed) {
                return;
            }
            this.last_shown.store(arrived_ns, Relaxed);
            let surface = buffer.surface();
            if surface.is_null() {
                return;
            }
            let rect = model::contents_rect(buffer.size(), this.display.lock().ok().and_then(|d| *d));
            if let Ok(layers) = this.layers.lock() {
                // SAFETY: superficie viva (el buffer queda retenido en `held` acá abajo), capas retenidas.
                unsafe {
                    transaction(|| {
                        for (_, layer) in layers.iter() {
                            show(layer.ptr(), surface, rect);
                        }
                    })
                };
                if !layers.is_empty() {
                    this.presented.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                }
            }
            if let Ok(mut held) = this.held.lock() {
                held.push_back((buffer, arrived_ns));
                // Solo devuelve al pool la superficie que la pantalla ya no usa (si no, el próximo cuadro
                // se escribe encima de lo que la GPU todavía compone: bloques de dos cuadros mezclados al
                // desplazar).
                // SAFETY: superficies vivas (los buffers están retenidos acá).
                let in_use: Vec<bool> = held.iter().map(|(b, _)| unsafe { IOSurfaceIsInUse(b.surface() as *const c_void) }).collect();
                let plan = model::release_plan(&in_use, HELD_CAP);
                for i in plan.release.iter().rev() {
                    held.remove(*i);
                }
                if debug_on() {
                    if let Ok(mut s) = this.stats.lock() {
                        s.unsafe_before += plan.unsafe_before.min(1);
                        s.forced += plan.forced;
                        s.held_max = s.held_max.max(held.len());
                    }
                }
            }
        };
        if delay.is_zero() {
            frame_queue().exec_async(present);
        } else if let Ok(when) = DispatchTime::try_from(delay) {
            let _ = frame_queue().after(when, present);
        }
    }

    fn failed(&self, _status: OSStatus) {
        self.0.failures.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.0.invalidate_capture();
        self.0.count(0, true);
    }
}

// ── Las pantallas abiertas ──

struct Entry {
    view: Retained<MirrorView>,
    presenter: Arc<Presenter>,
}

thread_local! {
    /// Solo en el hilo de la interfaz (las vistas son suyas).
    static SCREENS: RefCell<HashMap<String, Entry>> = RefCell::new(HashMap::new());
}

/// Pasa el rectángulo del frontend (píxeles CSS, origen arriba del webview) a la superview del webview.
fn frame_in_superview(webview: &NSView, rect: Rect) -> NSRect {
    let mut local = NSRect::new(NSPoint::new(rect.x, rect.y), NSSize::new(rect.width, rect.height));
    if !webview.isFlipped() {
        local.origin.y = webview.bounds().size.height - rect.y - rect.height;
    }
    // SAFETY: hilo de la interfaz.
    let superview = unsafe { webview.superview() };
    webview.convertRect_toView(local, superview.as_deref())
}

fn apply(entry: &Entry, webview: &NSView, place: &Place) {
    let view = &entry.view;
    let Some(visible) = place.visible.filter(|v| !v.is_empty() && !place.rect.is_empty()) else {
        view.setHidden(true);
        return;
    };
    view.setFrame(frame_in_superview(webview, place.rect));
    view.fit();
    view.set_region(visible, &place.holes, place.radius);
    view.setHidden(false);
}

/// Abre la pantalla `id` por encima del webview, mostrando los cuadros de `presenter`.
///
/// # Safety
/// Llamar en el hilo de la interfaz, con `webview` = el WKWebView de la ventana.
pub unsafe fn attach(webview: *mut c_void, id: &str, device: &str, presenter: Arc<Presenter>, input: InputTx, place: &Place) -> Result<(), String> {
    let mtm = MainThreadMarker::new().ok_or("La pantalla del iPhone solo se abre en el hilo de la interfaz.")?;
    let webview = unsafe { webview.cast::<NSView>().as_ref() }.ok_or("La app no tiene webview.")?;
    detach(id);
    // SAFETY: hilo de la interfaz.
    let superview = unsafe { webview.superview() }.ok_or("El webview de la app no está en una ventana.")?;
    let view = MirrorView::create(mtm, device, input);
    // NSWindowAbove = 1: por encima del webview.
    // SAFETY: NSView, público.
    unsafe {
        call!(Retained::as_ptr(&superview) as *mut AnyObject, sel!(addSubview:positioned:relativeTo:),
            Retained::as_ptr(&view) as *mut AnyObject => *mut AnyObject, 1isize => isize, webview as *const NSView as *mut AnyObject => *mut AnyObject; -> ());
    }
    // SAFETY: la subcapa está viva; `retain` la guarda para la cola de cuadros.
    let layer = unsafe { retain(Retained::as_ptr(&view.ivars().content) as *mut AnyObject) }.ok_or("La pantalla del iPhone no tiene capa.")?;
    presenter.add_layer(id, Shared(layer));
    let entry = Entry { view, presenter };
    apply(&entry, webview, place);
    SCREENS.with(|s| s.borrow_mut().insert(id.to_string(), entry));
    Ok(())
}

/// # Safety
/// Llamar en el hilo de la interfaz, con `webview` = el WKWebView de la ventana.
pub unsafe fn place(webview: *mut c_void, id: &str, place: &Place) {
    let Some(webview) = (unsafe { webview.cast::<NSView>().as_ref() }) else { return };
    SCREENS.with(|s| {
        if let Some(entry) = s.borrow().get(id) {
            apply(entry, webview, place);
        }
    });
}

/// Cierra la pantalla `id`. Se llama en el hilo de la interfaz.
pub fn detach(id: &str) {
    let entry = SCREENS.with(|s| s.borrow_mut().remove(id));
    if let Some(entry) = entry {
        entry.presenter.remove_layer(id);
        entry.view.removeFromSuperview();
    }
}

/// Dibuja el gesto de un agente sobre la pantalla `id`. Se llama en el hilo de la interfaz.
pub fn mark(id: &str, mark: &crate::ios::marks::Mark) {
    SCREENS.with(|s| {
        if let Some(entry) = s.borrow().get(id) {
            let size = entry.view.bounds().size;
            // SAFETY: la capa de la vista está viva y esto corre en el hilo de la interfaz.
            unsafe { crate::ios::marks::draw(entry.view.layer(), size.width, size.height, mark) };
        }
    });
}
