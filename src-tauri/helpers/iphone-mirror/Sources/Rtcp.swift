// RTCP del lado de quien recibe (RFC 3550, RFC 4585 y RFC 5104): el informe de recepción que mantiene vivo
// el stream (el aparato corta la sesión sin RTCP por 15 s) y el pedido de cuadro clave después de una
// pérdida. Lógica pura, comprobada por `Tests/main.swift`.

/// Las cuentas de recepción de un SSRC: la mayor secuencia extendida y las pérdidas acumuladas.
struct Recepcion {
  private(set) var base: UInt32? = nil
  private(set) var mayor: UInt32 = 0
  private(set) var recibidos: UInt32 = 0

  /// Llegó un paquete RTP con la secuencia `seq`.
  mutating func registrar(seq: UInt16) {
    recibidos &+= 1
    guard base != nil else {
      base = UInt32(seq)
      mayor = UInt32(seq)
      return
    }
    let ciclos = mayor & 0xFFFF_0000
    let actual = UInt16(truncatingIfNeeded: mayor)
    let delta = seq &- actual
    if delta != 0 && delta < 0x8000 {
      // Adelante (con vuelta por el cero, si es el caso).
      mayor = (seq < actual ? ciclos &+ 0x1_0000 : ciclos) | UInt32(seq)
    }
  }

  /// Cuántos se esperaban y no llegaron (24 bits, como en el informe). Los atrasados que llegan después
  /// descuentan.
  var perdidos: UInt32 {
    guard let base else { return 0 }
    let esperados = mayor &- base &+ 1
    return esperados > recibidos ? min(esperados - recibidos, 0x7F_FFFF) : 0
  }
}

enum Rtcp {
  private static func be32(_ v: UInt32, _ out: inout [UInt8]) {
    out += [UInt8(v >> 24), UInt8(v >> 16 & 0xFF), UInt8(v >> 8 & 0xFF), UInt8(v & 0xFF)]
  }

  /// Receiver Report (PT 201) con un bloque sobre `fuente`. `lsr`/`dlsr`: los 32 bits del medio del NTP del
  /// último SR y la espera desde él en 1/65536 s (0 si no llegó ningún SR).
  static func informe(remitente: UInt32, fuente: UInt32, recepcion: Recepcion, lsr: UInt32, dlsr: UInt32) -> [UInt8] {
    var out: [UInt8] = [0x81, 201, 0, 7]
    be32(remitente, &out)
    be32(fuente, &out)
    be32(recepcion.perdidos & 0x00FF_FFFF, &out)  // fracción perdida 0 + pérdidas acumuladas
    be32(recepcion.mayor, &out)
    be32(0, &out)  // jitter
    be32(lsr, &out)
    be32(dlsr, &out)
    return out
  }

  /// Picture Loss Indication (PSFB, PT 206, FMT 1).
  static func pli(remitente: UInt32, fuente: UInt32) -> [UInt8] {
    var out: [UInt8] = [0x81, 206, 0, 2]
    be32(remitente, &out)
    be32(fuente, &out)
    return out
  }

  /// Full Intra Request (PSFB, PT 206, FMT 4), con el número de secuencia del pedido.
  static func fir(remitente: UInt32, fuente: UInt32, seq: UInt8) -> [UInt8] {
    var out: [UInt8] = [0x84, 206, 0, 4]
    be32(remitente, &out)
    be32(0, &out)
    be32(fuente, &out)
    out += [seq, 0, 0, 0]
    return out
  }

  /// Con RTP y RTCP en el mismo puerto (RFC 5761), RTCP tiene el 2º byte entre 192 y 223.
  static func esRtcp(_ b: [UInt8]) -> Bool {
    b.count >= 8 && (b[0] >> 6) == 2 && b[1] >= 192 && b[1] <= 223
  }

  /// Los 32 bits del medio del NTP del primer Sender Report (PT 200) de un paquete compuesto; `nil` si no
  /// hay.
  static func ntpMedioDelSR(_ b: [UInt8]) -> UInt32? {
    var off = 0
    while off + 4 <= b.count {
      let pt = b[off + 1]
      let palabras = (Int(b[off + 2]) << 8 | Int(b[off + 3])) + 1
      if pt == 200 && off + 16 <= b.count {
        return UInt32(b[off + 10]) << 24 | UInt32(b[off + 11]) << 16 | UInt32(b[off + 12]) << 8 | UInt32(b[off + 13])
      }
      off += palabras * 4
    }
    return nil
  }
}
