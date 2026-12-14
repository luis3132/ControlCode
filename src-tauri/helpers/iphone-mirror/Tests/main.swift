// Tests de la parte pura del helper (RTCP), sin XCTest: `bun run build:iphone-mirror --test`.
import Darwin

var fallas = 0
func comprobar(_ ok: Bool, _ nombre: String, linea: Int = #line) {
  if ok { print("ok   \(nombre)") } else { fallas += 1; print("FALLÓ \(nombre) (línea \(linea))") }
}

do {
  var r = Recepcion()
  for s in [100, 101, 102] as [UInt16] { r.registrar(seq: s) }
  comprobar(r.mayor == 102 && r.perdidos == 0, "secuencia sin pérdida")
  r.registrar(seq: 105)
  comprobar(r.mayor == 105 && r.perdidos == 2, "pérdida de dos paquetes")
  r.registrar(seq: 103)
  comprobar(r.mayor == 105 && r.perdidos == 1, "uno atrasado que llega descuenta")
}
do {
  var r = Recepcion()
  r.registrar(seq: 65534); r.registrar(seq: 65535); r.registrar(seq: 0); r.registrar(seq: 1)
  comprobar(r.mayor == 0x1_0001 && r.perdidos == 0, "la vuelta por el cero cuenta un ciclo")
}
do {
  var r = Recepcion()
  r.registrar(seq: 7)
  let rr = Rtcp.informe(remitente: 0xAABBCCDD, fuente: 0x11223344, recepcion: r, lsr: 0x01020304, dlsr: 0x10000)
  comprobar(rr.count == 32, "el RR tiene 32 bytes")
  comprobar(Array(rr[0..<4]) == [0x81, 201, 0, 7], "encabezado del RR")
  comprobar(Array(rr[4..<12]) == [0xAA, 0xBB, 0xCC, 0xDD, 0x11, 0x22, 0x33, 0x44], "SSRC del RR")
  comprobar(Array(rr[16..<20]) == [0, 0, 0, 7], "mayor secuencia en el RR")
  comprobar(Array(rr[24..<32]) == [1, 2, 3, 4, 0, 1, 0, 0], "LSR y DLSR")
  comprobar(Rtcp.esRtcp(rr), "el RR es RTCP")
}
do {
  let pli = Rtcp.pli(remitente: 1, fuente: 2)
  comprobar(pli == [0x81, 206, 0, 2, 0, 0, 0, 1, 0, 0, 0, 2], "PLI")
  let fir = Rtcp.fir(remitente: 1, fuente: 2, seq: 9)
  comprobar(fir == [0x84, 206, 0, 4, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 2, 9, 0, 0, 0], "FIR")
  comprobar(!Rtcp.esRtcp([0x90, 100, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]), "el RTP del video no es RTCP")
}
do {
  // SR (28 bytes) seguido de SDES, como lo manda el aparato.
  var sr: [UInt8] = [0x80, 200, 0, 6, 0, 0, 0, 1, 0xE9, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]
  sr += [UInt8](repeating: 0, count: 12)
  let sdes: [UInt8] = [0x81, 202, 0, 1, 0, 0, 0, 1]
  comprobar(Rtcp.ntpMedioDelSR(sr + sdes) == 0x0203_0405, "medio del NTP del SR")
  comprobar(Rtcp.ntpMedioDelSR(sdes) == nil, "sin SR")
  comprobar(Rtcp.ntpMedioDelSR([0x80, 200, 0]) == nil, "SR cortado")
}

print(fallas == 0 ? "pasaron todos los tests" : "\(fallas) fallas")
exit(fallas == 0 ? 0 : 1)
