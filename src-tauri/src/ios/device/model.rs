//! La parte pura del espejo de iPhone y iPad físicos: la lista del `devicectl`, los cuadros que manda el
//! helper, el RTP del video (HEVC, RFC 7798), el recorte de la pantalla y el estado de la conexión. Sin
//! CoreDevice, para probar en cualquier sistema.
// Fuera de macOS solo se usan la lista y el id físico (la sesión es de macOS); el resto existe para los
// tests.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::io::{self, Read};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

/// El id de un aparato físico donde la interfaz guarda la elección (el mismo campo que el UDID de los
/// simuladores): `device:<identificador de CoreDevice>`. El identificador no es el UDID.
pub const PHYSICAL_PREFIX: &str = "device:";

pub const NOT_PHYSICAL: &str = "Ese no es un aparato físico de CoreDevice.";
pub const NEEDS_XCODE: &str = "Para usar un iPhone o iPad físico hace falta el Xcode 27 en esta Mac.";
pub const NO_HELPER: &str = "Esta copia de Control Code no trae el helper del espejo de iPhone (se compila en una Mac con Xcode 27: `bun run build:iphone-mirror`).";

pub fn is_physical(id: &str) -> bool {
    id.starts_with(PHYSICAL_PREFIX)
}

/// `device:<id>` → `<id>`, si es un identificador de CoreDevice (un UUID).
pub fn physical_identifier(id: &str) -> Option<&str> {
    let rest = id.strip_prefix(PHYSICAL_PREFIX)?;
    let ok = rest.len() == 36 && rest.chars().enumerate().all(|(i, c)| if matches!(i, 8 | 13 | 18 | 23) { c == '-' } else { c.is_ascii_hexdigit() });
    ok.then_some(rest)
}

/// Traduce los errores comunes de CoreDevice al próximo paso práctico, sin esconder los mensajes
/// desconocidos.
pub fn device_error_help(raw: &str) -> String {
    let lower = raw.to_lowercase();
    if lower.contains("developer mode") || lower.contains("developermode") || lower.contains("modo de desarrollador") {
        return "Activá el modo de desarrollador en Ajustes → Privacidad y seguridad del iPhone y reinicialo.".into();
    }
    if lower.contains("locked") || lower.contains("lock state") || lower.contains("passcode") || lower.contains("bloqueado") {
        return "Desbloqueá el iPhone y probá de nuevo: CoreDevice no puede capturar ni controlar la pantalla bloqueada.".into();
    }
    if lower.contains("pair") || lower.contains("trust") || lower.contains("unpaired") || lower.contains("confiar en este") {
        return "Desbloqueá el iPhone, aceptá «Confiar en esta computadora» y probá de nuevo.".into();
    }
    if lower.contains("tunnel") || lower.contains("túnel") || lower.contains("connection") || lower.contains("conect") {
        return "Se cayó la conexión de CoreDevice. Control Code espera a que vuelva: dejá el iPhone desbloqueado y reconectá el USB, o esperá a que vuelva el Wi-Fi.".into();
    }
    if lower.contains("xcode")
        || lower.contains("developer directory")
        || lower.contains("active developer path")
        || lower.contains("unable to find utility")
        || lower.contains("xcrun: error")
    {
        return "Instalá o elegí el Xcode 27 en esta Mac y probá de nuevo.".into();
    }
    if lower.contains("helper") || lower.contains("iphone-mirror") {
        return "El helper del espejo no está disponible. Reinstalá Control Code o compilalo con `bun run build:iphone-mirror`.".into();
    }
    if raw.trim().is_empty() { "CoreDevice no dijo el motivo.".into() } else { raw.trim().to_string() }
}

/// Cómo habla el aparato con la Mac ahora.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Transport {
    Usb,
    Wifi,
    /// Conocido, pero sin camino ahora.
    None,
}

impl Transport {
    pub fn parse(raw: &str) -> Transport {
        match raw.to_ascii_lowercase().as_str() {
            "wired" | "usb" => Transport::Usb,
            "localnetwork" | "local network" | "network" | "wifi" => Transport::Wifi,
            _ => Transport::None,
        }
    }
}

/// Un iPhone o iPad de verdad que conoce CoreDevice.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PhysicalDevice {
    /// `device:<identificador de CoreDevice>`, con el que se abre el helper.
    pub id: String,
    /// UDID público estable, cuando el `devicectl` lo informa.
    pub udid: Option<String>,
    pub name: String,
    /// Nombre amigable, cuando CoreDevice lo informa; si no, el `productType` (por ejemplo, `iPhone16,2`).
    pub model: String,
    /// `27.2`.
    pub os: String,
    /// `iphone` o `ipad`.
    pub family: String,
    pub transport: Transport,
    /// La Mac y el aparato confían entre sí (la persona tocó "Confiar").
    pub paired: bool,
    /// `Some(false)`: el modo de desarrollador está apagado; `None`: el aparato no lo dijo.
    pub developer_mode: Option<bool>,
    /// El túnel de CoreDevice está en pie.
    pub tunnel: bool,
    #[serde(skip)]
    pub tunnel_ip: Option<String>,
}

impl PhysicalDevice {
    /// Se puede intentar espejar: tiene camino, confía en la Mac y no tiene apagado el modo de
    /// desarrollador.
    pub fn ready(&self) -> bool {
        self.transport != Transport::None && self.paired && self.developer_mode != Some(false)
    }
}

/// La lista de `xcrun devicectl list devices --json-output`: solo iPhone y iPad físicos (los simuladores
/// vienen por la lista del Xcode). Primero los listos, después por nombre.
pub fn parse_devicectl(json: &str) -> Result<Vec<PhysicalDevice>, String> {
    let root: Value = serde_json::from_str(json).map_err(|e| format!("el devicectl devolvió algo que no es JSON: {e}"))?;
    let list = root.pointer("/result/devices").and_then(Value::as_array).ok_or("el devicectl no devolvió la lista de aparatos.")?;
    let text = |v: &Value, path: &str| v.pointer(path).and_then(Value::as_str).unwrap_or("").to_string();
    let mut out: Vec<PhysicalDevice> = list
        .iter()
        .filter_map(|d| {
            let transport = Transport::parse(&text(d, "/connectionProperties/transportType"));
            let reality = text(d, "/hardwareProperties/reality");
            // Xcode 27.2 omite `reality` de algunos aparatos físicos en el JSON (incluidos iPhone
            // emparejados por USB). `sameMachine` identifica a los simuladores; un transporte USB o de red
            // sin `reality` es físico.
            let physical = reality == "physical" || (reality.is_empty() && transport != Transport::None);
            if !physical || text(d, "/hardwareProperties/platform") != "iOS" {
                return None;
            }
            let family = match text(d, "/hardwareProperties/deviceType").as_str() {
                "iPhone" => "iphone",
                "iPad" => "ipad",
                _ => return None,
            };
            let identifier = text(d, "/identifier");
            if identifier.is_empty() {
                return None;
            }
            let udid = text(d, "/hardwareProperties/udid");
            let marketing_name = text(d, "/hardwareProperties/marketingName");
            let model = if marketing_name.is_empty() {
                let product_type = text(d, "/hardwareProperties/productType");
                if product_type.is_empty() { text(d, "/hardwareProperties/deviceType") } else { product_type }
            } else {
                marketing_name
            };
            let name = text(d, "/deviceProperties/name");
            let developer_mode = match text(d, "/deviceProperties/developerModeStatus").as_str() {
                "enabled" => Some(true),
                "disabled" => Some(false),
                _ => None,
            };
            let tunnel_ip = Some(text(d, "/connectionProperties/tunnelIPAddress")).filter(|s| !s.is_empty());
            Some(PhysicalDevice {
                id: format!("{PHYSICAL_PREFIX}{identifier}"),
                udid: (!udid.is_empty()).then_some(udid),
                name: if name.is_empty() { model.clone() } else { name },
                model,
                os: text(d, "/deviceProperties/osVersionNumber"),
                family: family.into(),
                transport,
                paired: text(d, "/connectionProperties/pairingState") == "paired",
                developer_mode,
                tunnel: text(d, "/connectionProperties/tunnelState") == "connected",
                tunnel_ip,
            })
        })
        .collect();
    out.sort_by(|a, b| b.ready().cmp(&a.ready()).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

// ── Los cuadros del helper ──

/// Lo que manda el helper por stdout: `[tipo u8][tamaño u32 big-endian][contenido]`.
#[derive(Debug, PartialEq)]
pub enum HelperMsg {
    Event(HelperEvent),
    /// Un datagrama recibido del aparato (RTP o RTCP), como llegó.
    Datagram(Vec<u8>),
}

#[derive(Debug, Clone, PartialEq)]
pub enum HelperEvent {
    Connecting,
    /// El aparato abrió el espejo. `display` = la pantalla en píxeles.
    Started { transport: Transport, display: Option<(u32, u32)> },
    Error { code: String, message: String },
    Stopped,
    /// El HID del aparato quedó listo (lo que se pudo abrir).
    InputReady { touch: bool, buttons: bool, keyboard: bool },
    /// Una entrada no llegó al aparato.
    InputError(String),
    Other(String),
}

/// El cuadro más grande aceptado: un datagrama UDP entra en 64 KB; un evento, en mucho menos.
const MAX_FRAME: usize = 1 << 20;

/// Lee el próximo cuadro. `Ok(None)` = el helper cerró el stdout.
pub fn read_msg(r: &mut impl Read) -> io::Result<Option<HelperMsg>> {
    let mut head = [0u8; 5];
    match r.read_exact(&mut head) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    let len = u32::from_be_bytes([head[1], head[2], head[3], head[4]]) as usize;
    if len > MAX_FRAME {
        return Err(io::Error::new(io::ErrorKind::InvalidData, format!("cuadro demasiado grande del helper: {len} bytes")));
    }
    let mut body = vec![0u8; len];
    r.read_exact(&mut body)?;
    match head[0] {
        1 => Ok(Some(HelperMsg::Event(parse_event(&body)))),
        2 => Ok(Some(HelperMsg::Datagram(body))),
        other => Err(io::Error::new(io::ErrorKind::InvalidData, format!("tipo de cuadro desconocido del helper: {other}"))),
    }
}

pub fn parse_event(body: &[u8]) -> HelperEvent {
    let Ok(v) = serde_json::from_slice::<Value>(body) else {
        return HelperEvent::Other(String::from_utf8_lossy(body).into_owned());
    };
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    match s("event").as_str() {
        "connecting" => HelperEvent::Connecting,
        "started" => {
            let dim = |k: &str| v.pointer(&format!("/display/{k}")).and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok()).filter(|n| *n > 0);
            HelperEvent::Started { transport: Transport::parse(&s("transport")), display: dim("w").zip(dim("h")) }
        }
        "error" => HelperEvent::Error { code: s("code"), message: s("message") },
        "stopped" => HelperEvent::Stopped,
        "inputReady" => {
            let flag = |k: &str| v.get(k).and_then(Value::as_bool).unwrap_or(false);
            HelperEvent::InputReady { touch: flag("touch"), buttons: flag("buttons"), keyboard: flag("keyboard") }
        }
        "inputError" => HelperEvent::InputError(s("message")),
        other => HelperEvent::Other(other.to_string()),
    }
}

// ── RTP del video: HEVC (RFC 7798) ──

/// Los tipos de NAL de HEVC que importan acá.
pub mod nal {
    pub const VPS: u8 = 32;
    pub const SPS: u8 = 33;
    pub const PPS: u8 = 34;
    /// Agregación (varias NAL en un paquete) y fragmento (una NAL en varios paquetes).
    pub const AP: u8 = 48;
    pub const FU: u8 = 49;
    /// Información del contenido del payload: envuelve una NAL, un AP o un FU.
    pub const PACI: u8 = 50;

    pub fn kind(nal: &[u8]) -> u8 {
        nal.first().map(|b| (b >> 1) & 0x3f).unwrap_or(0xff)
    }

    /// Imagen de acceso aleatorio (IDR, CRA, BLA): se puede empezar a decodificar desde ella.
    pub fn is_irap(kind: u8) -> bool {
        (16..=21).contains(&kind)
    }

    pub fn is_vcl(kind: u8) -> bool {
        kind <= 31
    }
}

/// Los conjuntos de parámetros que describen el video (el decodificador nace de ellos).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ParamSets {
    pub vps: Vec<u8>,
    pub sps: Vec<u8>,
    pub pps: Vec<u8>,
}

/// Un cuadro completo: las NAL de imagen (sin los conjuntos de parámetros) y su hora RTP.
#[derive(Debug, Clone, PartialEq)]
pub struct AccessUnit {
    pub ts: u32,
    pub nals: Vec<Vec<u8>>,
    pub irap: bool,
    /// Los conjuntos de parámetros vigentes, cuando este cuadro trajo alguno nuevo.
    pub params: Option<ParamSets>,
}

impl AccessUnit {
    /// Las NAL con su tamaño de 4 bytes adelante (el formato que lee VideoToolbox).
    pub fn avcc(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.nals.iter().map(|n| n.len() + 4).sum());
        for n in &self.nals {
            out.extend_from_slice(&(n.len() as u32).to_be_bytes());
            out.extend_from_slice(n);
        }
        out
    }
}

/// Lo que produjo un paquete.
#[derive(Debug, Default, PartialEq)]
pub struct Pushed {
    /// Faltó un paquete antes de este (el cuadro en curso se descartó).
    pub gap: bool,
    pub unit: Option<AccessUnit>,
}

/// Junta los paquetes RTP del video en cuadros. Se queda con el primer SSRC de video que ve; ignora RTCP.
#[derive(Debug, Default)]
pub struct Depacketizer {
    ssrc: Option<u32>,
    last_seq: Option<u16>,
    ts: Option<u32>,
    nals: Vec<Vec<u8>>,
    fu: Option<Vec<u8>>,
    /// El cuadro en curso perdió un pedazo: no sale.
    damaged: bool,
    params: ParamSets,
    params_new: bool,
    /// Cuadros descartados por incompletos (para el diagnóstico).
    pub dropped: u64,
    kinds: std::collections::BTreeMap<u8, u64>,
}

/// RTP y RTCP en el mismo puerto (RFC 5761): RTCP tiene el 2º byte entre 192 y 223.
pub fn is_rtcp(pkt: &[u8]) -> bool {
    pkt.len() >= 8 && pkt[0] >> 6 == 2 && (192..=223).contains(&pkt[1])
}

impl Depacketizer {
    pub fn push(&mut self, pkt: &[u8]) -> Pushed {
        let mut out = Pushed::default();
        if pkt.len() < 12 || pkt[0] >> 6 != 2 || is_rtcp(pkt) {
            return out;
        }
        let padding = pkt[0] & 0x20 != 0;
        let extension = pkt[0] & 0x10 != 0;
        let csrcs = usize::from(pkt[0] & 0x0f);
        let marker = pkt[1] & 0x80 != 0;
        let seq = u16::from_be_bytes([pkt[2], pkt[3]]);
        let ts = u32::from_be_bytes([pkt[4], pkt[5], pkt[6], pkt[7]]);
        let ssrc = u32::from_be_bytes([pkt[8], pkt[9], pkt[10], pkt[11]]);
        if *self.ssrc.get_or_insert(ssrc) != ssrc {
            return out;
        }
        let mut start = 12 + 4 * csrcs;
        if extension {
            if start + 4 > pkt.len() {
                return out;
            }
            start += 4 + 4 * usize::from(u16::from_be_bytes([pkt[start + 2], pkt[start + 3]]));
        }
        let mut end = pkt.len();
        if padding {
            end = end.saturating_sub(usize::from(pkt[pkt.len() - 1]));
        }
        if start + 2 > end {
            return out;
        }

        if let Some(last) = self.last_seq {
            let ahead = seq.wrapping_sub(last);
            if ahead == 0 || ahead >= 0x8000 {
                // Repetido o atrasado: su cuadro ya pasó.
                return out;
            }
            if ahead != 1 {
                out.gap = true;
                self.damaged = true;
                self.fu = None;
            }
        }
        self.last_seq = Some(seq);
        if self.ts != Some(ts) {
            // Cuadro nuevo sin el marcador del anterior: el anterior quedó incompleto.
            if !self.nals.is_empty() || self.fu.is_some() {
                self.dropped += 1;
            }
            self.start_unit(ts);
            // Los paquetes perdidos pueden ser el comienzo de este cuadro: en la duda, no sale.
            self.damaged = out.gap;
        }

        self.payload(&pkt[start..end]);

        if marker {
            out.unit = self.finish(ts);
        }
        out
    }

    /// Cuántos paquetes de cada tipo de payload llegaron (48 = AP, 49 = FU, 50 = PACI; el resto, NAL
    /// simple): para el diagnóstico.
    pub fn packet_kinds(&self) -> &std::collections::BTreeMap<u8, u64> {
        &self.kinds
    }

    /// El contenido de un paquete RTP: NAL simple, agregación (AP), fragmento (FU) o PACI, que envuelve uno
    /// de los tres.
    fn payload(&mut self, payload: &[u8]) {
        let kind = nal::kind(payload);
        *self.kinds.entry(kind).or_insert(0) += 1;
        match kind {
            nal::PACI => {
                // RFC 7798 §4.4.4: después del PayloadHdr, A(1) cType(6) PHSsize(5) F0-2(3) Y(1) y PHSsize
                // bytes de PHES. El paquete de adentro reutiliza el PayloadHdr con el tipo cambiado por
                // cType y la F por la A.
                if payload.len() < 4 {
                    self.damaged = true;
                    return;
                }
                let a = payload[2] >> 7;
                let ctype = (payload[2] >> 1) & 0x3f;
                let phs = usize::from(((payload[2] & 1) << 4) | (payload[3] >> 4));
                let start = 4 + phs;
                if start > payload.len() || ctype == nal::PACI {
                    self.damaged = true;
                    return;
                }
                let mut inner = Vec::with_capacity(2 + payload.len() - start);
                inner.push((a << 7) | (ctype << 1) | (payload[0] & 1));
                inner.push(payload[1]);
                inner.extend_from_slice(&payload[start..]);
                // Cuenta solo el de adentro (el PACI ya entró en la cuenta de arriba).
                self.payload_inner(&inner);
            }
            _ => self.payload_inner(payload),
        }
    }

    fn payload_inner(&mut self, payload: &[u8]) {
        match nal::kind(payload) {
            nal::AP => {
                let mut i = 2;
                while i + 2 <= payload.len() {
                    let size = usize::from(u16::from_be_bytes([payload[i], payload[i + 1]]));
                    i += 2;
                    if size == 0 || i + size > payload.len() {
                        self.damaged = true;
                        break;
                    }
                    self.add(payload[i..i + size].to_vec());
                    i += size;
                }
            }
            nal::FU => {
                if payload.len() < 3 {
                    self.damaged = true;
                } else {
                    let header = payload[2];
                    let (first, last, kind) = (header & 0x80 != 0, header & 0x40 != 0, header & 0x3f);
                    if first {
                        // El encabezado de la NAL original: F y LayerId del encabezado del FU, con el tipo
                        // de adentro.
                        self.fu = Some(vec![(payload[0] & 0x81) | (kind << 1), payload[1]]);
                    }
                    match self.fu.as_mut() {
                        Some(fu) => fu.extend_from_slice(&payload[3..]),
                        None => self.damaged = true,
                    }
                    if last {
                        if let Some(done) = self.fu.take() {
                            self.add(done);
                        }
                    }
                }
            }
            // 51 a 63: tipos sin definición en el RTP de HEVC. Un cuadro con ellos queda incompleto, y eso
            // se tiene que notar.
            k if k > nal::PACI => self.damaged = true,
            _ => self.add(payload.to_vec()),
        }
    }

    fn start_unit(&mut self, ts: u32) {
        self.ts = Some(ts);
        self.nals.clear();
        self.fu = None;
        self.damaged = false;
    }

    fn add(&mut self, unit: Vec<u8>) {
        match nal::kind(&unit) {
            nal::VPS => self.set_param(0, unit),
            nal::SPS => self.set_param(1, unit),
            nal::PPS => self.set_param(2, unit),
            k if nal::is_vcl(k) => self.nals.push(unit),
            _ => {} // SEI y parecidos: el decodificador no los necesita
        }
    }

    fn set_param(&mut self, which: usize, unit: Vec<u8>) {
        let slot = match which {
            0 => &mut self.params.vps,
            1 => &mut self.params.sps,
            _ => &mut self.params.pps,
        };
        if *slot != unit {
            *slot = unit;
            self.params_new = true;
        }
    }

    fn finish(&mut self, ts: u32) -> Option<AccessUnit> {
        let nals = std::mem::take(&mut self.nals);
        let damaged = std::mem::replace(&mut self.damaged, false) || self.fu.take().is_some();
        // El próximo paquete, aunque tenga la misma hora, empieza otro cuadro.
        self.ts = None;
        if damaged || nals.is_empty() {
            self.dropped += u64::from(damaged);
            return None;
        }
        let complete = !self.params.vps.is_empty() && !self.params.sps.is_empty() && !self.params.pps.is_empty();
        let params = (self.params_new && complete).then(|| {
            self.params_new = false;
            self.params.clone()
        });
        let irap = nals.iter().any(|n| nal::is_irap(nal::kind(n)));
        Some(AccessUnit { ts, nals, irap, params })
    }
}

/// Después de una pérdida, los cuadros siguientes dependen de lo que se perdió: espera un cuadro clave
/// (IRAP). Le pide uno al aparato (PLI/FIR) cada `RESEND`; sin respuesta en `GIVE_UP`, la sesión se rehace
/// (un stream nuevo empieza con un cuadro clave). Los tiempos son milisegundos de un reloj cualquiera, para
/// probar sin un reloj de verdad.
#[derive(Debug, Default)]
pub struct KeyframeGate {
    /// Desde cuándo espera (`None` = decodificando normal). Empieza esperando: el 1er cuadro tiene que ser
    /// IRAP.
    waiting_since: Option<u64>,
    last_ask: Option<u64>,
    started: bool,
}

pub const KEYFRAME_RESEND: Duration = Duration::from_millis(700);
pub const KEYFRAME_GIVE_UP: Duration = Duration::from_millis(2500);
/// Aunque no haya pérdida, un cuadro clave nuevo cada tanto: limita cualquier desvío que el armado no haya
/// visto (se observó una vez, con otra sesión del mismo aparato todavía cerrándose). Cuesta ~1 IDR por
/// intervalo.
pub const KEYFRAME_REFRESH: Duration = Duration::from_secs(10);

#[derive(Debug, PartialEq, Eq)]
pub enum GateAction {
    /// Mandar el cuadro al decodificador.
    Decode,
    /// Descartarlo (esperando el cuadro clave).
    Drop,
}

impl KeyframeGate {
    /// Llegó un paquete después de una pérdida.
    pub fn on_gap(&mut self, now_ms: u64) {
        if self.waiting_since.is_none() {
            self.waiting_since = Some(now_ms);
            self.last_ask = None;
        }
    }

    /// El decodificador se (re)creó en este cuadro: si no es IRAP, los siguientes no tienen referencia.
    pub fn on_new_decoder(&mut self, unit: &AccessUnit, now_ms: u64) {
        if !unit.irap {
            self.on_gap(now_ms);
        }
    }

    pub fn on_unit(&mut self, unit: &AccessUnit, now_ms: u64) -> GateAction {
        if !self.started {
            self.started = true;
            if !unit.irap {
                self.waiting_since = Some(now_ms);
            }
        }
        if self.waiting_since.is_some() && unit.irap {
            self.waiting_since = None;
            self.last_ask = None;
        }
        if self.waiting_since.is_some() { GateAction::Drop } else { GateAction::Decode }
    }

    /// ¿Es hora de pedir otra vez un cuadro clave? Se llama con cada paquete; anota el pedido cuando dice
    /// que sí.
    pub fn should_ask(&mut self, now_ms: u64) -> bool {
        if self.waiting_since.is_none() {
            return false;
        }
        let due = self.last_ask.is_none_or(|t| now_ms.saturating_sub(t) >= KEYFRAME_RESEND.as_millis() as u64);
        if due {
            self.last_ask = Some(now_ms);
        }
        due
    }

    /// Esperó demasiado: rehacer la sesión.
    pub fn gave_up(&self, now_ms: u64) -> bool {
        self.waiting_since.is_some_and(|t| now_ms.saturating_sub(t) >= KEYFRAME_GIVE_UP.as_millis() as u64)
    }

    pub fn waiting(&self) -> bool {
        self.waiting_since.is_some()
    }
}

/// Impide usar como foto de un agente un cuadro que depende de referencias perdidas. El límite es la hora
/// monotónica del IDR que recuperó el video; los cuadros anteriores se siguen rechazando aunque
/// VideoToolbox los entregue tarde. `u64::MAX` quiere decir que todavía no hay ningún cuadro confiable.
pub struct CaptureFence(AtomicU64);

impl Default for CaptureFence {
    fn default() -> Self {
        Self(AtomicU64::new(u64::MAX))
    }
}

impl CaptureFence {
    pub fn invalidate(&self) {
        self.0.store(u64::MAX, Ordering::Release);
    }

    pub fn on_keyframe(&self, arrived_ns: u64) {
        self.0.store(arrived_ns, Ordering::Release);
    }

    pub fn trusts(&self, frame_ns: u64) -> bool {
        let boundary = self.0.load(Ordering::Acquire);
        boundary != u64::MAX && frame_ns >= boundary
    }
}

// ── La pantalla: recorte y tamaño ──

/// El video viene con bordes de alineación a la derecha y abajo (medido: 1296×2816 para una pantalla de
/// 1290×2796). El recorte de la pantalla en unidades de la capa (`contentsRect`), con el origen abajo (el
/// de Core Animation en macOS): `(x, y, ancho, alto)`. Sin el tamaño de la pantalla, o con uno más grande
/// que el video, muestra el video entero.
pub fn contents_rect(coded: (u32, u32), display: Option<(u32, u32)>) -> (f64, f64, f64, f64) {
    let (cw, ch) = coded;
    match display {
        Some((dw, dh)) if cw > 0 && ch > 0 && dw > 0 && dh > 0 && dw <= cw && dh <= ch => {
            let (w, h) = (f64::from(dw) / f64::from(cw), f64::from(dh) / f64::from(ch));
            // La pantalla queda en la parte de arriba del cuadro; con el origen abajo, el recorte empieza
            // en 1 − alto.
            (0.0, 1.0 - h, w, h)
        }
        _ => (0.0, 0.0, 1.0, 1.0),
    }
}

/// Ajusta la orientación conocida de la pantalla cuando el video pasa de vertical a apaisado (o vuelve).
/// `coded` incluye el pequeño borde de alineación del encoder, así que solo importa qué lado es más largo.
pub fn display_for_frame(display: (u32, u32), coded: (u32, u32)) -> (u32, u32) {
    if display.0 == 0 || display.1 == 0 || coded.0 == 0 || coded.1 == 0 {
        return display;
    }
    let display_landscape = display.0 > display.1;
    let frame_landscape = coded.0 > coded.1;
    if display_landscape != frame_landscape { (display.1, display.0) } else { display }
}

// ── La conexión: conectado, reconectando, sin conexión ──

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum LinkState {
    /// Abriendo por primera vez.
    Connecting,
    /// Llegan cuadros.
    Live,
    /// Se cayó (el túnel de CoreDevice a veces se cae por Wi-Fi): probando de nuevo.
    Reconnecting,
    /// Varios intentos sin éxito, o falta algo en la Mac. Sigue probando, más despacio.
    Offline,
    /// Nadie mirando: el espejo paró para no gastar el aparato.
    Paused,
}

/// Después de cuántos intentos seguidos sin éxito la interfaz pasa a decir "sin conexión".
pub const OFFLINE_AFTER: u32 = 4;
/// Sin ningún datagrama por este tiempo con el espejo abierto: se cayó.
pub const STALL_AFTER: Duration = Duration::from_secs(3);
/// El helper tiene este tiempo para abrir el espejo.
pub const START_TIMEOUT: Duration = Duration::from_secs(25);
/// Nadie mirando por este tiempo: se para el espejo.
pub const IDLE_GRACE: Duration = Duration::from_secs(15);

/// El estado de la conexión de un aparato y cuánto esperar antes del próximo intento.
#[derive(Debug, Clone, PartialEq)]
pub struct Link {
    pub state: LinkState,
    /// Intentos seguidos sin llegar a conectar.
    pub attempt: u32,
    pub transport: Option<Transport>,
    pub display: Option<(u32, u32)>,
    pub error: Option<String>,
}

impl Default for Link {
    fn default() -> Self {
        Link { state: LinkState::Connecting, attempt: 0, transport: None, display: None, error: None }
    }
}

impl Link {
    /// Abrió el helper (de nuevo).
    pub fn on_spawn(&mut self) {
        self.state = match self.state {
            LinkState::Live | LinkState::Reconnecting => LinkState::Reconnecting,
            LinkState::Offline if self.attempt > 0 => LinkState::Offline,
            _ if self.attempt > 0 => LinkState::Reconnecting,
            _ => LinkState::Connecting,
        };
    }

    pub fn on_started(&mut self, transport: Transport, display: Option<(u32, u32)>) {
        self.state = LinkState::Live;
        self.attempt = 0;
        self.error = None;
        self.transport = Some(transport);
        if display.is_some() {
            self.display = display;
        }
    }

    /// Se cayó o no abrió. Devuelve cuánto esperar antes de probar de nuevo.
    pub fn on_lost(&mut self, reason: impl Into<String>) -> Duration {
        self.attempt = self.attempt.saturating_add(1);
        self.error = Some(reason.into());
        self.state = if self.attempt >= OFFLINE_AFTER { LinkState::Offline } else { LinkState::Reconnecting };
        backoff(self.attempt)
    }

    /// Falta algo que probar de nuevo no resuelve pronto (el helper, el Xcode): "sin conexión" ya.
    pub fn on_fatal(&mut self, reason: impl Into<String>) -> Duration {
        self.attempt = self.attempt.max(OFFLINE_AFTER);
        self.error = Some(reason.into());
        self.state = LinkState::Offline;
        Duration::from_secs(30)
    }

    pub fn on_paused(&mut self) {
        self.state = LinkState::Paused;
        self.attempt = 0;
    }
}

/// 0,5 s, 1 s, 2 s, 4 s y después 8 s entre los intentos.
pub fn backoff(attempt: u32) -> Duration {
    let steps = [500u64, 1000, 2000, 4000];
    Duration::from_millis(steps.get(attempt.saturating_sub(1) as usize).copied().unwrap_or(8000))
}

/// Un error del helper que probar enseguida no resuelve.
pub fn is_fatal(code: &str) -> bool {
    matches!(code, "coredevice" | "negotiator")
}

/// Qué quiere decir el código de salida del helper, para la interfaz.
pub fn exit_reason(code: Option<i32>, signal: Option<i32>) -> String {
    match (code, signal) {
        (Some(0), _) => "El espejo terminó.".into(),
        (Some(2), _) => "El aparato no está conectado.".into(),
        (Some(3), _) => "No se pudo conectar con el aparato.".into(),
        (Some(4), _) => "El aparato no tiene el túnel de CoreDevice.".into(),
        (Some(6), _) => "El aparato no abrió el espejo.".into(),
        (Some(c), _) => format!("El helper del espejo salió con el código {c}."),
        (None, Some(s)) => format!("El helper del espejo se cayó (señal {s})."),
        (None, None) => "El helper del espejo salió.".into(),
    }
}

// ── Entrada: toque, botones, teclado (las líneas que el helper lee por stdin) ──

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TouchPhase {
    Start,
    Move,
    End,
}

/// De qué borde sale el dedo: el de abajo es la barra de inicio; el de arriba, los centros de control y de
/// notificaciones.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Edge {
    None,
    Top,
    Bottom,
}

impl Edge {
    fn word(self) -> &'static str {
        match self {
            Edge::None => "none",
            Edge::Top => "top",
            Edge::Bottom => "bottom",
        }
    }
}

fn unit(v: f64) -> f64 {
    if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 }
}

/// Un toque en proporción de la pantalla (0..1, origen arriba, la pantalla derecha). `second` = el segundo
/// dedo (pellizco).
pub fn touch_line(phase: TouchPhase, point: (f64, f64), second: Option<(f64, f64)>, edge: Edge) -> String {
    let word = match phase {
        TouchPhase::Start => "start",
        TouchPhase::Move => "move",
        TouchPhase::End => "end",
    };
    let mut line = format!("touch {word} {:.4} {:.4}", unit(point.0), unit(point.1));
    if let Some((x, y)) = second {
        line.push_str(&format!(" {:.4} {:.4}", unit(x), unit(y)));
    }
    line.push(' ');
    line.push_str(edge.word());
    line
}

/// El último 1,5% de la pantalla cuenta como el borde: un arrastre que empieza ahí es el gesto de la barra
/// de inicio (abajo) o de los centros (arriba), como en el aparato.
const EDGE_ZONE: f64 = 0.015;

/// Un clic en la pantalla espejada (coordenadas de la vista, origen arriba): la proporción y el borde. La
/// vista muestra la pantalla ya recortada (sin los bordes de alineación del video), así que la proporción
/// de la vista es la de la pantalla.
pub fn view_touch(x: f64, y: f64, width: f64, height: f64) -> Option<((f64, f64), Edge)> {
    let ratio = crate::ios::simulator::model::touch_ratio(x, y, width, height)?;
    let edge = if ratio.1 >= 1.0 - EDGE_ZONE {
        Edge::Bottom
    } else if ratio.1 <= EDGE_ZONE {
        Edge::Top
    } else {
        Edge::None
    };
    Some((ratio, edge))
}

/// Puntos de iOS → proporción de la pantalla.
pub fn point_ratio(x: f64, y: f64, size: (f64, f64)) -> Result<(f64, f64), String> {
    if size.0 <= 0.0 || size.1 <= 0.0 {
        return Err("Todavía no se conoce el tamaño de la pantalla del aparato.".into());
    }
    crate::ios::simulator::model::point_ratio(x, y, size)
}

/// La pantalla en puntos de iOS: @3x en los iPhone grandes, @2x en los chicos (hasta 828 px) y en los iPad.
/// La misma cuenta del frontend (`features/ios/geometry.ts`).
pub fn display_points(display: (u32, u32), family: &str) -> (f64, f64) {
    let scale = if family == "ipad" || display.0 <= 828 { 2.0 } else { 3.0 };
    ((f64::from(display.0) / scale).round(), (f64::from(display.1) / scale).round())
}

/// Los botones físicos: página y uso HID. Página 0x0C (consumo): inicio 0x40, bloquear/lateral 0x30,
/// volumen 0xE9/0xEA, silencio 0xE2 (el botón de acción), Siri 0xCF.
pub fn button_usage(name: &str) -> Option<(u16, u16)> {
    let key: String = name.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_ascii_lowercase();
    Some(match key.as_str() {
        "home" => (0x0C, 0x40),
        "lock" | "side" | "power" => (0x0C, 0x30),
        "volumeup" | "volup" => (0x0C, 0xE9),
        "volumedown" | "voldown" => (0x0C, 0xEA),
        "mute" | "action" => (0x0C, 0xE2),
        "siri" => (0x0C, 0xCF),
        _ => return None,
    })
}

/// Apretar y soltar un botón.
pub fn button_lines(name: &str) -> Result<[String; 2], String> {
    let (page, code) = button_usage(name)
        .ok_or_else(|| format!("Botón desconocido: \"{name}\". Usá home, lock, volume_up, volume_down, mute o siri."))?;
    Ok([format!("button {page} {code} down"), format!("button {page} {code} up")])
}

/// Un gesto del sistema: de dónde a dónde va el dedo, el borde y cuánto tarda.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Gesture {
    pub from: (f64, f64),
    pub to: (f64, f64),
    pub edge: Edge,
    pub ms: u64,
    /// Cuánto se queda quieto el dedo al final antes de soltar (el selector de apps pide el dedo quieto).
    pub hold_ms: u64,
}

/// Centro de Control (de arriba, a la derecha), Centro de Notificaciones (de arriba, a la izquierda),
/// búsqueda (hacia abajo en el medio de la pantalla de inicio) e inicio (de abajo hacia arriba, por la
/// barra).
pub fn gesture(name: &str) -> Option<Gesture> {
    let key: String = name.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_ascii_lowercase();
    Some(match key.as_str() {
        "controlcenter" => Gesture { from: (0.9, 0.005), to: (0.9, 0.45), edge: Edge::Top, ms: 350, hold_ms: 0 },
        "notificationcenter" | "notifications" | "notificationcentre" => Gesture { from: (0.2, 0.005), to: (0.2, 0.6), edge: Edge::Top, ms: 350, hold_ms: 0 },
        "spotlight" | "search" => Gesture { from: (0.5, 0.35), to: (0.5, 0.6), edge: Edge::None, ms: 300, hold_ms: 0 },
        "home" => Gesture { from: (0.5, 0.995), to: (0.5, 0.7), edge: Edge::Bottom, ms: 250, hold_ms: 0 },
        "appswitcher" | "apps" => Gesture { from: (0.5, 0.995), to: (0.5, 0.62), edge: Edge::Bottom, ms: 350, hold_ms: 450 },
        _ => return None,
    })
}

/// Un deslizamiento en `steps` pasos: el dedo baja, anda y sube, siempre con el mismo borde.
pub fn swipe_lines(from: (f64, f64), to: (f64, f64), steps: u32, edge: Edge) -> Vec<String> {
    let points = crate::ios::simulator::model::swipe_points(from, to, steps);
    let mut lines = Vec::with_capacity(points.len() + 1);
    lines.push(touch_line(TouchPhase::Start, points[0], None, edge));
    for p in &points[1..] {
        lines.push(touch_line(TouchPhase::Move, *p, None, edge));
    }
    lines.push(touch_line(TouchPhase::End, *points.last().unwrap_or(&to), None, edge));
    lines
}

/// Uso HID del Shift izquierdo.
const SHIFT: u32 = 0xE1;

/// Texto → teclas (teclado estadounidense; solo ASCII), con Shift cuando hace falta.
pub fn text_lines(text: &str) -> Result<Vec<String>, String> {
    let mut lines = Vec::new();
    for (usage, shift) in crate::ios::simulator::model::text_keys(text)? {
        if shift {
            lines.push(format!("key {SHIFT} down"));
        }
        lines.push(format!("key {usage} down"));
        lines.push(format!("key {usage} up"));
        if shift {
            lines.push(format!("key {SHIFT} up"));
        }
    }
    Ok(lines)
}

/// Una tecla con nombre (`enter`, `esc`, `tab`, flechas…).
pub fn key_lines(name: &str) -> Result<[String; 2], String> {
    let usage = crate::ios::simulator::model::key_usage(name)?;
    Ok([format!("key {usage} down"), format!("key {usage} up")])
}

/// Uso HID del ⌘ izquierdo.
const COMMAND: u32 = 0xE3;

/// ⌘A, para seleccionar todo lo que hay en un campo.
pub fn select_all_lines() -> Vec<String> {
    let a = 0x04;
    vec![format!("key {COMMAND} down"), format!("key {a} down"), format!("key {a} up"), format!("key {COMMAND} up")]
}

/// Si `executable` es el ejecutable principal de la app: cuelga directo de su carpeta (`app_path`, según la lista de
/// apps) o de una `<bundle>.app`. Lo que esté más adentro es una extensión, que no se cierra.
pub fn is_app_executable(executable: &str, app_path: &str, bundle: &str) -> bool {
    let directly = |tail: &str| !tail.is_empty() && !tail.contains('/');
    let app_path = app_path.trim_end_matches('/');
    if !app_path.is_empty() && executable.strip_prefix(app_path).and_then(|t| t.strip_prefix('/')).is_some_and(directly) {
        return true;
    }
    let marker = format!("/{bundle}.app/");
    executable.find(&marker).is_some_and(|at| directly(&executable[at + marker.len()..]))
}

/// El tamaño de la foto sacada del cuadro decodificado: la pantalla, sin los bordes de alineación (derecha
/// y abajo).
pub fn crop_size(coded: (u32, u32), display: Option<(u32, u32)>) -> (u32, u32) {
    match display {
        Some((w, h)) if w > 0 && h > 0 && w <= coded.0 && h <= coded.1 => (w, h),
        _ => coded,
    }
}

// ── Desplazamiento del trackpad y pellizco: pasan a ser dedos en el digitalizador ──
// El HID de desplazamiento de CoreDevice es el del dial y la Digital Crown
// (`ScrollTarget.dial/digitalCrown`), no el del contenido del iPhone: el desplazamiento con dos dedos pasa
// a ser un dedo arrastrando, como en el simulador.

/// La fase de un evento de desplazamiento o de pellizco de la Mac. `None` = rueda del mouse (sin fases).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScrollPhase {
    None,
    Began,
    Changed,
    Ended,
}

/// Un dedo que sigue el desplazamiento del trackpad. Coordenadas de la vista (origen arriba).
#[derive(Debug, Default)]
pub struct ScrollDrag {
    finger: Option<(f64, f64)>,
}

/// Cuánto arrastra un clic de la rueda del mouse (sin deltas precisos), en puntos.
const WHEEL_STEP: f64 = 12.0;

impl ScrollDrag {
    fn clamp(p: (f64, f64), size: (f64, f64)) -> (f64, f64) {
        (p.0.clamp(1.0, (size.0 - 1.0).max(1.0)), p.1.clamp(1.0, (size.1 - 1.0).max(1.0)))
    }

    /// Un evento de desplazamiento → los toques a mandar. La dirección ya viene de la preferencia de la Mac
    /// (desplazamiento natural): el dedo en el aparato va con el contenido. La inercia de la Mac
    /// (`momentum`) queda afuera: iOS aplica la suya cuando el dedo suelta.
    pub fn event(&mut self, phase: ScrollPhase, momentum: bool, cursor: (f64, f64), delta: (f64, f64), precise: bool, size: (f64, f64)) -> Vec<(TouchPhase, (f64, f64))> {
        if momentum {
            return Vec::new();
        }
        let scale = if precise { 1.0 } else { WHEEL_STEP };
        let step = |from: (f64, f64)| Self::clamp((from.0 + delta.0 * scale, from.1 + delta.1 * scale), size);
        match phase {
            ScrollPhase::None => {
                let start = Self::clamp(cursor, size);
                let end = step(start);
                vec![(TouchPhase::Start, start), (TouchPhase::Move, end), (TouchPhase::End, end)]
            }
            ScrollPhase::Began | ScrollPhase::Changed => {
                let mut out = Vec::new();
                let from = match self.finger {
                    Some(p) => p,
                    None => {
                        let start = Self::clamp(cursor, size);
                        out.push((TouchPhase::Start, start));
                        start
                    }
                };
                let next = step(from);
                if next != from || out.len() == 1 {
                    out.push((TouchPhase::Move, next));
                }
                self.finger = Some(next);
                out
            }
            ScrollPhase::Ended => self.finger.take().map(|p| vec![(TouchPhase::End, p)]).unwrap_or_default(),
        }
    }
}

/// Dos dedos que siguen el pellizco del trackpad, alrededor del cursor.
#[derive(Debug, Default)]
pub struct Pinch {
    center: Option<(f64, f64)>,
    scale: f64,
}

/// La distancia inicial entre los dedos, en proporción del ancho de la pantalla.
const PINCH_START: f64 = 0.2;

impl Pinch {
    fn fingers(&self, size: (f64, f64)) -> ((f64, f64), (f64, f64)) {
        let c = self.center.unwrap_or((size.0 / 2.0, size.1 / 2.0));
        let half = (size.0 * PINCH_START * self.scale / 2.0).clamp(4.0, size.0 / 2.0);
        let clamp = |x: f64| x.clamp(1.0, (size.0 - 1.0).max(1.0));
        ((clamp(c.0 - half), c.1), (clamp(c.0 + half), c.1))
    }

    /// Un evento de pellizco (`magnification` = cuánto cambió desde el anterior) → la fase y los dos dedos.
    pub fn event(&mut self, phase: ScrollPhase, cursor: (f64, f64), magnification: f64, size: (f64, f64)) -> Option<(TouchPhase, (f64, f64), (f64, f64))> {
        match phase {
            ScrollPhase::Began => {
                self.center = Some(ScrollDrag::clamp(cursor, size));
                self.scale = (1.0 + magnification).max(0.1);
                let (a, b) = self.fingers(size);
                Some((TouchPhase::Start, a, b))
            }
            ScrollPhase::Changed => {
                self.center?;
                self.scale = (self.scale + magnification).max(0.1);
                let (a, b) = self.fingers(size);
                Some((TouchPhase::Move, a, b))
            }
            ScrollPhase::Ended => {
                self.center?;
                let (a, b) = self.fingers(size);
                self.center = None;
                Some((TouchPhase::End, a, b))
            }
            ScrollPhase::None => None,
        }
    }
}


/// Un botón apretado o suelto (para mantenerlo: el lateral mantenido llama a Siri, el volumen mantenido
/// sigue).
pub fn button_state_line(name: &str, down: bool) -> Result<String, String> {
    let (page, code) = button_usage(name).ok_or_else(|| format!("Botón desconocido: \"{name}\"."))?;
    Ok(format!("button {page} {code} {}", if down { "down" } else { "up" }))
}

/// Qué hace un atajo con ⌘ en el espejo con foco.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shortcut {
    Button(&'static str),
    Home,
}

/// ⌘↑ y ⌘↓ = volumen, ⌘L = bloquear (botón lateral), ⌘⇧H = inicio. `key` = código de tecla de la Mac.
pub fn shortcut(key: u16, command: bool, shift: bool) -> Option<Shortcut> {
    if !command {
        return None;
    }
    match (key, shift) {
        (126, _) => Some(Shortcut::Button("volumeUp")),
        (125, _) => Some(Shortcut::Button("volumeDown")),
        (37, false) => Some(Shortcut::Button("lock")),
        (4, true) => Some(Shortcut::Home),
        _ => None,
    }
}


// ── Cuándo soltar un cuadro ya mostrado ──

/// Qué soltar de la fila de cuadros mostrados (del más viejo al más nuevo).
#[derive(Debug, Default, PartialEq)]
pub struct ReleasePlan {
    /// Los índices a soltar.
    pub release: Vec<usize>,
    /// Cuántos salieron todavía en uso por la pantalla, por exceso (pasaron de `cap`).
    pub forced: usize,
    /// Cuántos habría soltado la regla vieja (guardar solo los 3 últimos) con la pantalla todavía
    /// usándolos: el peligro medido.
    pub unsafe_before: usize,
}

/// Los dos cuadros más nuevos se quedan siempre; los otros salen recién cuando la pantalla ya no los usa
/// (`IOSurfaceIsInUse`): si no, el pool de VideoToolbox escribe el cuadro siguiente en una superficie que
/// la GPU todavía compone, y aparecen bloques de dos cuadros mezclados. Pasando de `cap`, los más viejos
/// salen aunque estén en uso (la memoria no crece sin fin).
pub fn release_plan(in_use: &[bool], cap: usize) -> ReleasePlan {
    const KEEP: usize = 2;
    const OLD_HELD: usize = 3;
    let n = in_use.len();
    let mut plan = ReleasePlan::default();
    let older = n.saturating_sub(KEEP);
    let over = n.saturating_sub(cap);
    for (i, used) in in_use.iter().enumerate().take(older) {
        if i < over {
            plan.release.push(i);
            plan.forced += usize::from(*used);
        } else if !used {
            plan.release.push(i);
        }
    }
    plan.unsafe_before = in_use.iter().take(n.saturating_sub(OLD_HELD)).filter(|u| **u).count();
    plan
}
