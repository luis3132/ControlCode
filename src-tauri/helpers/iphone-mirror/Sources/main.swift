// cc-iphone-mirror: el helper que abre el espejo de la pantalla de un iPhone o iPad físico por CoreDevice y le
// entrega los paquetes del video a Control Code. Es un proceso aparte a propósito: las interfaces de CoreDevice
// son privadas y están escritas a mano (`stubs/`), y una firma equivocada tira abajo solo este proceso. La app
// reabre el helper y muestra "reconectando".
//
// Además de ver, le lleva al aparato lo que la app mande por stdin (toque, botón, tecla), por el HID de
// CoreDevice. No instala, no reinicia ni cambia ajustes del aparato por su cuenta.
//
// Uso: cc-iphone-mirror stream <identificador de CoreDevice> [--tunnel <IPv6 del aparato>]
//      cc-iphone-mirror version
//
// Salida (stdout), en cuadros: [tipo u8][tamaño u32 big-endian][contenido]
//   tipo 1 = evento JSON (UTF-8): connecting, started, inputReady, inputError, error, stopped
//   tipo 2 = un datagrama recibido (RTP del video o RTCP), como llegó
// Entrada (stdin), una línea por comando, ejecutadas en orden (fila serial):
//   keyframe                                   pide un cuadro clave
//   touch <start|move|end> x y [x2 y2] [edge]  toque en proporción de la pantalla (0..1, origen arriba);
//                                              edge = none|top|bottom|left|right
//   button <page> <code> <down|up>             botón HID (página y uso)
//   key <uso> <down|up>                        tecla (uso HID del teclado)
//   stop                                       corta (el fin del stdin también)
// Un comando de entrada que falla es el evento `inputError`; cuando el HID queda listo, `inputReady`.
// El stream siempre se corta en el aparato al salir (stop, fin del stdin, SIGTERM o stdout cerrado).
import Foundation
import Darwin
import CoreGraphics
@preconcurrency import CoreDevice
@preconcurrency import CoreDeviceProtocols

let VERSION_HELPER = "1"

signal(SIGPIPE, SIG_IGN)
setvbuf(stderr, nil, _IONBF, 0)

func ahora() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1e9 }
let arranque = ahora()
func log(_ s: String) { FileHandle.standardError.write((String(format: "[mirror %6.3f] ", ahora() - arranque) + s + "\n").data(using: .utf8)!) }

// ── Salida en cuadros ──

final class Salida: @unchecked Sendable {
  private let candado = NSLock()
  private(set) var cerrada = false
  var alCerrar: (() -> Void)?

  private func escribir(_ tipo: UInt8, _ cuerpo: UnsafeRawBufferPointer) {
    candado.lock()
    defer { candado.unlock() }
    if cerrada { return }
    let n = UInt32(cuerpo.count)
    var encabezado: [UInt8] = [tipo, UInt8(n >> 24), UInt8(n >> 16 & 0xFF), UInt8(n >> 8 & 0xFF), UInt8(n & 0xFF)]
    let ok = encabezado.withUnsafeMutableBytes { completo(UnsafeRawBufferPointer($0)) } && completo(cuerpo)
    if !ok {
      cerrada = true
      let f = alCerrar
      DispatchQueue.global().async { f?() }
    }
  }

  private func completo(_ b: UnsafeRawBufferPointer) -> Bool {
    var hecho = 0
    while hecho < b.count {
      let r = write(1, b.baseAddress!.advanced(by: hecho), b.count - hecho)
      if r < 0 { if errno == EINTR { continue }; return false }
      hecho += r
    }
    return true
  }

  func evento(_ campos: [String: Any]) {
    guard let datos = try? JSONSerialization.data(withJSONObject: campos) else { return }
    datos.withUnsafeBytes { escribir(1, $0) }
  }

  func datagrama(_ b: UnsafeRawBufferPointer) { escribir(2, b) }
}

let salida = Salida()

/// Sale con un error: `mensaje` es corto, para la interfaz; `detalle` (el error de CoreDevice) va solo al
/// log.
func fallar(_ codigo: String, _ mensaje: String, detalle: Any? = nil, saleCon status: Int32) -> Never {
  log("\(codigo): \(mensaje)" + (detalle.map { " — \($0)" } ?? ""))
  salida.evento(["event": "error", "code": codigo, "message": mensaje])
  exit(status)
}

// ── Argumentos ──

let args = CommandLine.arguments
if args.count >= 2 && args[1] == "version" {
  print("cc-iphone-mirror \(VERSION_HELPER)")
  exit(0)
}
guard args.count >= 3, args[1] == "stream", let buscado = UUID(uuidString: args[2]) else {
  FileHandle.standardError.write("uso: cc-iphone-mirror stream <identificador de CoreDevice> [--tunnel <ipv6>]\n".data(using: .utf8)!)
  exit(64)
}
var tunelPedido: String? = nil
if let i = args.firstIndex(of: "--tunnel"), i + 1 < args.count { tunelPedido = args[i + 1] }

// ── Plazos: una llamada de CoreDevice puede quedarse parada con el túnel caído ──

struct Plazo: Error {}

final class UnaVez<T>: @unchecked Sendable {
  private let candado = NSLock()
  private var cont: CheckedContinuation<T, Error>?
  init(_ c: CheckedContinuation<T, Error>) { cont = c }
  func terminar(_ r: Result<T, Error>) {
    candado.lock(); let c = cont; cont = nil; candado.unlock()
    c?.resume(with: r)
  }
}

/// Corre `op` con un plazo de `segundos`. No espera a que la operación termine después del plazo (el grupo
/// de tareas esperaría).
func conPlazo<T>(_ segundos: Double, _ op: @escaping @Sendable () async throws -> T) async throws -> T {
  try await withCheckedThrowingContinuation { (c: CheckedContinuation<T, Error>) in
    let cierre = UnaVez(c)
    Task { do { cierre.terminar(.success(try await op())) } catch { cierre.terminar(.failure(error)) } }
    Task { try? await Task.sleep(nanoseconds: UInt64(segundos * 1e9)); cierre.terminar(.failure(Plazo())) }
  }
}

// ── Lecturas de DeviceInfo y DisplayInfo (tipos opacos: se leen por reflexión) ──

/// DeviceInfo guarda los campos en un diccionario "com.apple.CoreDevice:<nombre>"; el valor sale del dump
/// de texto.
func valorInfo(_ texto: String, _ clave: String) -> String? {
  let lineas = texto.components(separatedBy: "\n")
  guard let i = lineas.firstIndex(where: { $0.hasSuffix("key: com.apple.CoreDevice:" + clave) }) else { return nil }
  for l in lineas[(i + 1)...].prefix(6) {
    if let r = l.range(of: "value: ") { return String(l[r.upperBound...]).trimmingCharacters(in: CharacterSet(charactersIn: "\"")) }
  }
  return nil
}

func campo(_ v: Any, _ nombre: String, _ hondo: Int = 0) -> Any? {
  if hondo > 6 { return nil }
  for c in Mirror(reflecting: v).children {
    if c.label == nombre { return c.value }
    if let r = campo(c.value, nombre, hondo + 1) { return r }
  }
  return nil
}

/// El tamaño en píxeles de la pantalla principal (`displays` → la de `deviceName == "primary"`; si no, la
/// primera).
func tamanoDePantalla(_ info: Any) -> (Int, Int)? {
  guard let lista = campo(info, "displays") else { return nil }
  let pantallas = Mirror(reflecting: lista).children.map { $0.value }
  let principal = pantallas.first { (campo($0, "deviceName") as? String) == "primary" } ?? pantallas.first
  guard let pantalla = principal, let bounds = campo(pantalla, "bounds") as? CGRect else { return nil }
  let (w, h) = (Int(bounds.size.width.rounded()), Int(bounds.size.height.rounded()))
  return w > 0 && h > 0 ? (w, h) : nil
}

/// La dirección de la Mac en el túnel: el mismo /64 de la dirección del aparato, en una interfaz local.
func direccionLocal(prefijoDe ip: String) -> String? {
  var buscado6 = in6_addr()
  guard inet_pton(AF_INET6, ip, &buscado6) == 1 else { return nil }
  let prefijo = withUnsafeBytes(of: buscado6) { Array($0.prefix(8)) }
  var ifa: UnsafeMutablePointer<ifaddrs>? = nil
  guard getifaddrs(&ifa) == 0 else { return nil }
  defer { freeifaddrs(ifa) }
  var p = ifa
  while let i = p {
    defer { p = i.pointee.ifa_next }
    guard let sa = i.pointee.ifa_addr, sa.pointee.sa_family == UInt8(AF_INET6) else { continue }
    var s6 = sa.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { $0.pointee }
    guard withUnsafeBytes(of: s6.sin6_addr, { Array($0.prefix(8)) }) == prefijo else { continue }
    var buf = [CChar](repeating: 0, count: 64)
    inet_ntop(AF_INET6, &s6.sin6_addr, &buf, 64)
    let s = String(cString: buf)
    if s != ip { return s }
  }
  return nil
}

// ── Recepción UDP: le pasa cada datagrama a la app y guarda lo que necesita el RTCP ──

final class Receptor: @unchecked Sendable {
  let fd: Int32
  let candado = NSLock()
  var recepcion = Recepcion()
  var ssrcVideo: UInt32? = nil
  var ultimoSR: (medio: UInt32, cuando: Double)? = nil
  var cortar = false

  init(fd: Int32) { self.fd = fd }

  func correr() {
    var buf = [UInt8](repeating: 0, count: 65536)
    var tv = timeval(tv_sec: 0, tv_usec: 250_000)
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
    while !cortar {
      let n = recv(fd, &buf, buf.count, 0)
      if n <= 0 { continue }
      buf.withUnsafeBytes { salida.datagrama(UnsafeRawBufferPointer(rebasing: $0[0..<n])) }
      let paquete = Array(buf[0..<n])
      candado.lock()
      if Rtcp.esRtcp(paquete) {
        if let medio = Rtcp.ntpMedioDelSR(paquete) { ultimoSR = (medio, ahora()) }
      } else if n >= 12 && (paquete[0] >> 6) == 2 {
        let ssrc = UInt32(paquete[8]) << 24 | UInt32(paquete[9]) << 16 | UInt32(paquete[10]) << 8 | UInt32(paquete[11])
        if ssrcVideo == nil { ssrcVideo = ssrc }
        if ssrc == ssrcVideo { recepcion.registrar(seq: UInt16(paquete[2]) << 8 | UInt16(paquete[3])) }
      }
      candado.unlock()
    }
  }
}

// ── La sesión ──

final class Sesion: @unchecked Sendable {
  var funciones: MediaStreamFunctions?
  var idStream: UInt32? = nil
  var ssrcAparato: UInt32 = 0
  var ssrcNuestro: UInt32 = 0
  var destino = sockaddr_in6()
  var fd: Int32 = -1
  var receptor: Receptor?
  var timerRR: DispatchSourceTimer?
  var seqFIR: UInt8 = 0
  let candado = NSLock()
  var cerrando = false

  func enviar(_ bytes: [UInt8]) {
    guard fd >= 0 else { return }
    var d = destino
    _ = bytes.withUnsafeBytes { b in
      withUnsafePointer(to: &d) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { sendto(fd, b.baseAddress, b.count, 0, $0, socklen_t(MemoryLayout<sockaddr_in6>.size)) } }
    }
  }

  func informe() {
    guard let r = receptor else { return }
    r.candado.lock()
    let rec = r.recepcion
    let sr = r.ultimoSR
    let fuente = r.ssrcVideo ?? ssrcAparato
    r.candado.unlock()
    let lsr = sr?.medio ?? 0
    let dlsr = sr.map { UInt32(min((ahora() - $0.cuando) * 65536, Double(UInt32.max))) } ?? 0
    enviar(Rtcp.informe(remitente: ssrcNuestro, fuente: fuente, recepcion: rec, lsr: lsr, dlsr: dlsr))
  }

  func pedirCuadroClave() {
    guard let r = receptor else { return }
    r.candado.lock(); let fuente = r.ssrcVideo ?? ssrcAparato; r.candado.unlock()
    seqFIR &+= 1
    enviar(Rtcp.pli(remitente: ssrcNuestro, fuente: fuente) + Rtcp.fir(remitente: ssrcNuestro, fuente: fuente, seq: seqFIR))
    log("pidió un cuadro clave (PLI + FIR \(seqFIR))")
  }

  /// Corta el stream en el aparato (con plazo) y sale. Solo vale la primera llamada.
  func cerrar(_ status: Int32 = 0) async {
    let primera = candado.withLock { () -> Bool in
      if cerrando { return false }
      cerrando = true
      return true
    }
    guard primera else { return }
    timerRR?.cancel()
    receptor?.cortar = true
    if let f = funciones, let id = idStream {
      do {
        _ = try await conPlazo(4) { try await f.stopMediaStream(with: DeviceMediaStream.StopRequest(stopAll: false, identifiers: [id])) }
        log("stream \(id) cortado en el aparato")
      } catch {
        log("no se pudo cortar el stream \(id): \(error)")
      }
    }
    salida.evento(["event": "stopped"])
    if fd >= 0 { close(fd) }
    exit(status)
  }
}

let sesion = Sesion()
salida.alCerrar = { Task { await sesion.cerrar() } }

// SIGTERM y SIGINT cortan el stream antes de salir.
let senales: [DispatchSourceSignal] = [SIGTERM, SIGINT].map { senal in
  signal(senal, SIG_IGN)
  let fuente = DispatchSource.makeSignalSource(signal: senal, queue: .global())
  fuente.setEventHandler { Task { await sesion.cerrar() } }
  fuente.resume()
  return fuente
}

// ── El HID del aparato: toque, botones y teclado ──

final class Entrada: @unchecked Sendable {
  private let candado = NSLock()
  private var toque: (any HIDDigitizer)?
  private var boton: (any HIDButton)?
  private var teclado: (any HIDKeyboard)?

  func definir(toque: (any HIDDigitizer)?, boton: (any HIDButton)?, teclado: (any HIDKeyboard)?) {
    candado.withLock { self.toque = toque; self.boton = boton; self.teclado = teclado }
  }

  private func partes(_ l: String) -> [String] { l.split(separator: " ").map(String.init) }

  /// Ejecuta una línea de entrada (en el hilo del stdin: de a una, en orden). Devuelve el error, si hay.
  func ejecutar(_ linea: String) -> String? {
    let p = partes(linea)
    let (t, b, k) = candado.withLock { (toque, boton, teclado) }
    do {
      switch p.first {
      case "touch":
        guard let t else { return "El toque del aparato todavía no está listo." }
        guard p.count >= 4, let x = Double(p[2]), let y = Double(p[3]) else { return "touch mal formado" }
        let tipo: DigitizerEventType
        switch p[1] { case "start": tipo = .start; case "move": tipo = .position; case "end": tipo = .end; default: return "fase de toque desconocida" }
        var segundo: CGPoint? = nil
        var resto = Array(p.dropFirst(4))
        if resto.count >= 2, let x2 = Double(resto[0]), let y2 = Double(resto[1]) { segundo = CGPoint(x: x2, y: y2); resto.removeFirst(2) }
        let borde: DigitizerEdge
        switch resto.first ?? "none" { case "top": borde = .top; case "bottom": borde = .bottom; case "left": borde = .left; case "right": borde = .right; default: borde = .none }
        try t.send(pointOne: CGPoint(x: x, y: y), pointTwo: segundo, eventType: tipo, edge: borde, target: .mainScreen)
        if tipo == .end { t.sendBarrier() }
      case "button":
        guard let b else { return "Los botones del aparato todavía no están listos." }
        guard p.count == 4, let pagina = Int(p[1]), let uso = Int(p[2]) else { return "button mal formado" }
        let abajo = p[3] == "down"
        try b.sendCustomButton(usagePage: pagina, usageCode: uso, state: abajo ? .down : .up)
        if !abajo { b.sendBarrier() }
      case "key":
        guard let k else { return "El teclado del aparato todavía no está listo." }
        guard p.count == 3, let uso = UInt16(p[1]) else { return "key mal formado" }
        let abajo = p[2] == "down"
        try k.send(key: HIDKeyboardUsageCode(rawValue: uso), state: abajo ? .down : .up)
        if !abajo { k.sendBarrier() }
      default:
        return "comando desconocido"
      }
    } catch {
      log("HID: \(error)")
      return "El aparato rechazó la entrada."
    }
    return nil
  }
}

let entrada = Entrada()

// Comandos por stdin, de a uno (la fila serial). Fin del stdin = la app se cerró o se cayó: corta.
Thread.detachNewThread {
  while let linea = readLine() {
    let comando = linea.trimmingCharacters(in: .whitespaces)
    switch comando {
    case "keyframe": sesion.pedirCuadroClave()
    case "stop": Task { await sesion.cerrar() }; return
    case "": break
    default:
      if let problema = entrada.ejecutar(comando) {
        salida.evento(["event": "inputError", "message": problema, "command": String(comando.prefix(80))])
      }
    }
  }
  Task { await sesion.cerrar() }
}

salida.evento(["event": "connecting", "version": VERSION_HELPER])

let gestor = DeviceManager.shared
do {
  try await conPlazo(10) { await gestor.awaitFullInitialization() }
} catch {
  fallar("coredevice", "CoreDevice no respondió.", saleCon: 10)
}
guard let aparato = gestor.devices[buscado] else { fallar("notFound", "El aparato no está conectado.", saleCon: 2) }
do {
  try await conPlazo(15) { try await aparato.connect() }
} catch {
  fallar("connect", "No se pudo conectar con el aparato.", detalle: error, saleCon: 3)
}

var textoInfo = ""
dump(aparato.deviceInfo, to: &textoInfo, maxDepth: 5)
guard let tunel = valorInfo(textoInfo, "tunnelIPAddressString") ?? tunelPedido else { fallar("tunnel", "El aparato no tiene el túnel de CoreDevice.", saleCon: 4) }
let transporte = valorInfo(textoInfo, "transportType") ?? "?"
guard let ipLocal = direccionLocal(prefijoDe: tunel) else { fallar("tunnel", "La Mac no tiene dirección en el túnel del aparato (\(tunel)).", saleCon: 4) }

// El socket que recibe el video, en la dirección de la Mac adentro del túnel.
let fd = socket(AF_INET6, SOCK_DGRAM, IPPROTO_UDP)
guard fd >= 0 else { fallar("socket", "No se pudo abrir el socket UDP.", saleCon: 5) }
var buffer: Int32 = 8 << 20
setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &buffer, 4)
var local = sockaddr_in6()
local.sin6_family = sa_family_t(AF_INET6)
local.sin6_len = UInt8(MemoryLayout<sockaddr_in6>.size)
inet_pton(AF_INET6, ipLocal, &local.sin6_addr)
let escucha = withUnsafePointer(to: &local) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in6>.size)) } }
guard escucha == 0 else { fallar("socket", "No se pudo escuchar en [\(ipLocal)].", saleCon: 5) }
var tamanoLocal = socklen_t(MemoryLayout<sockaddr_in6>.size)
_ = withUnsafeMutablePointer(to: &local) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &tamanoLocal) } }
let puertoLocal = UInt16(bigEndian: local.sin6_port)
sesion.fd = fd

// El negociador local de AVConference (modo 5 = CoreDeviceScreenSharing), con las opciones que da
// CoreDevice.
var opcionesNeg: [String: Any] = [:]
for (k, v) in MediaStreamFunctions.getNegotiatorOptions(for: aparato.deviceInfo) { opcionesNeg[k] = v }
var errorNeg: NSError? = nil
guard let negociador = CCNegociadorCrear(5, opcionesNeg, &errorNeg), let oferta = CCNegociadorOferta(negociador) else {
  fallar("negotiator", "macOS no armó la negociación del video (AVConference).", detalle: errorNeg, saleCon: 5)
}

let funciones = MediaStreamFunctions(device: aparato)
sesion.funciones = funciones
// Justo después del connect, la 1ª consulta a veces se cae ("connection was invalidated"): prueba de nuevo
// antes de desistir.
var comunes: UInt64 = 0
for intento in 1...3 {
  do {
    comunes = try await conPlazo(8) { try await funciones.mediaStreamSupportInfo }.common.supportedFeatures
    break
  } catch {
    if intento == 3 { fallar("support", "El aparato no respondió al pedido de espejo.", detalle: error, saleCon: 6) }
    log("supportInfo falló (intento \(intento)): \(error)")
    try? await Task.sleep(nanoseconds: 400_000_000)
  }
}

// El tamaño de la pantalla (el video viene con bordes de alineación a la derecha y abajo).
final class Caja<T>: @unchecked Sendable { var valor: T; init(_ v: T) { valor = v } }
let pantalla = Caja<(Int, Int)?>(nil)
do {
  let info: DisplayInfo = try await conPlazo(4) {
    try await withCheckedThrowingContinuation { c in aparato.getDisplayInfo(completingOn: nil) { c.resume(with: $0) } }
  }
  pantalla.valor = tamanoDePantalla(info)
} catch {
  log("sin DisplayInfo: \(error)")
}

let receptor = Receptor(fd: fd)
sesion.receptor = receptor
Thread.detachNewThread { receptor.correr() }

let claveCallID = CCNegociadorConstante("kAVCMediaStreamOptionCallID") ?? "avcMediaStreamOptionCallID"
let opciones: [String: CodableValue] = [
  DeviceMediaStream.kAVCMediaStreamOptionClientName: .string("Control Code"),
  // Tiene que ser `.uuid`: con `.string` el aparato responde 9005 ("Missing ClientName, CallID, or
  // ClientSessionID").
  DeviceMediaStream.kAVCMediaStreamOptionClientSessionID: .uuid(UUID()),
  claveCallID: .int(Int(arc4random_uniform(1_000_000)) + 1),
]
let pedido = DeviceMediaStream.StartRequest(timeout: 15, type: .video, direction: .output, negotiatorOffer: oferta,
  clientSupportedFeatures: comunes, receiverIP: ipLocal, receiverPort: puertoLocal, options: opciones)
let respuesta: DeviceMediaStream.StartResponse
do {
  respuesta = try await conPlazo(20) { try await funciones.startMediaStream(with: pedido) }
} catch {
  fallar("start", "El aparato no abrió el espejo.", detalle: error, saleCon: 6)
}
if let recursos = campo(respuesta.connection.streamConfig, "TxCodecFeatureListString") as? String {
  let cuadros = campo(respuesta.connection.streamConfig, "Framerate").map { String(describing: $0) } ?? "?"
  log("Video negociado: \(cuadros) fps · \(recursos)")
}
// El id que acepta el stop es el RemoteSSRC (el SSRC del lado de la Mac); el LocalSSRC es el del video del
// aparato.
if let id = campo(respuesta.connection.streamConfig, "RemoteSSRC") as? UInt32 { sesion.idStream = id; sesion.ssrcNuestro = id }
if let s = campo(respuesta.connection.streamConfig, "LocalSSRC") as? UInt32 { sesion.ssrcAparato = s }
var errorResp: NSError? = nil
if !CCNegociadorDefinirRespuesta(negociador, respuesta.negotiatorAnswer, &errorResp) {
  log("el negociador rechazó la respuesta: \(String(describing: errorResp))")
}

// A dónde va el RTCP: la dirección y el puerto desde donde manda el aparato (RTP y RTCP en el mismo
// puerto).
let remitente = respuesta.connection.sender
var destino = sockaddr_in6()
destino.sin6_family = sa_family_t(AF_INET6)
destino.sin6_len = UInt8(MemoryLayout<sockaddr_in6>.size)
destino.sin6_port = remitente.port.bigEndian
inet_pton(AF_INET6, remitente.ipv6Address, &destino.sin6_addr)
sesion.destino = destino

// Informe de recepción cada segundo: sin RTCP por 15 s, el aparato corta la sesión.
let timer = DispatchSource.makeTimerSource(queue: .global())
timer.schedule(deadline: .now() + 0.5, repeating: 1.0)
timer.setEventHandler { sesion.informe() }
timer.resume()
sesion.timerRR = timer

// El HID: se pide después de que abre el video (el túnel ya está en pie). Sin él, el espejo sigue solo para
// ver.
@Sendable func implementacion<A: DeviceCapability>(_ miembro: CapabilityStaticMember<A>) async throws -> Any {
  // Adentro del genérico, el tipo devuelto viene del propio framework: la conversión de abajo se hace en
  // tiempo de ejecución.
  try await aparato.getImplementation(for: miembro)
}
Task {
  var listo: [String: Any] = ["event": "inputReady"]
  var toque: (any HIDDigitizer)? = nil, boton: (any HIDButton)? = nil, teclado: (any HIDKeyboard)? = nil
  do { toque = try await conPlazo(10) { try await implementacion(CapabilityStaticMember<HIDDeviceCapability>.digitizer) } as? any HIDDigitizer } catch { log("sin toque: \(error)") }
  do { boton = try await conPlazo(10) { try await implementacion(CapabilityStaticMember<HIDDeviceCapability>.button) } as? any HIDButton } catch { log("sin botones: \(error)") }
  do { teclado = try await conPlazo(10) { try await implementacion(CapabilityStaticMember<HIDDeviceCapability>.keyboard) } as? any HIDKeyboard } catch { log("sin teclado: \(error)") }
  entrada.definir(toque: toque, boton: boton, teclado: teclado)
  listo["touch"] = toque != nil; listo["buttons"] = boton != nil; listo["keyboard"] = teclado != nil
  salida.evento(listo)
  log("HID: toque=\(toque != nil) botones=\(boton != nil) teclado=\(teclado != nil)")
}

var iniciado: [String: Any] = ["event": "started", "transport": transporte, "stream": Int(sesion.idStream ?? 0)]
if let (w, h) = pantalla.valor { iniciado["display"] = ["w": w, "h": h] }
salida.evento(iniciado)
log("espejando \(buscado) por \(transporte): [\(ipLocal)]:\(puertoLocal) ← [\(remitente.ipv6Address)]:\(remitente.port)")

// Se queda en pie hasta un stop (stdin, señal o stdout cerrado).
while true { try? await Task.sleep(nanoseconds: 3_600_000_000_000) }
