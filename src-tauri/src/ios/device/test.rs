use std::io::Cursor;

use super::model::*;

// ── Lista del devicectl ──

const DEVICECTL: &str = r#"{"result":{"devices":[
  {"identifier":"7952A8EA-BA88-45C7-A6A5-8329583BE075",
   "connectionProperties":{"pairingState":"paired","transportType":"sameMachine","tunnelState":"connected"},
   "deviceProperties":{"name":"iPhone 17e","osVersionNumber":"27.0"},
   "hardwareProperties":{"deviceType":"iPhone","marketingName":"iPhone 17e","platform":"iOS","reality":"simulated"}},
  {"identifier":"EC4D6C18-E117-53B6-8063-DB1821935BBB",
   "connectionProperties":{"pairingState":"paired","transportType":"localNetwork","tunnelIPAddress":"fdd6:f9d1:22d8::1","tunnelState":"connected"},
   "deviceProperties":{"name":"iPhone de Ana","osVersionNumber":"27.2","developerModeStatus":"enabled"},
   "hardwareProperties":{"deviceType":"iPhone","marketingName":"iPhone 15 Pro Max","platform":"iOS","reality":"physical","serialNumber":"X","udid":"00008110-001234567890001E"}},
  {"identifier":"11111111-2222-3333-4444-555555555555",
   "connectionProperties":{"pairingState":"paired","transportType":"wired","tunnelState":"disconnected"},
   "deviceProperties":{"name":"iPad de la sala","osVersionNumber":"26.4","developerModeStatus":"disabled"},
   "hardwareProperties":{"deviceType":"iPad","marketingName":"iPad Air","platform":"iOS","reality":"physical"}},
  {"identifier":"AAAAAAAA-2222-3333-4444-555555555555",
   "connectionProperties":{"pairingState":"unpaired"},
   "deviceProperties":{"name":"Apple Watch"},
   "hardwareProperties":{"deviceType":"appleWatch","platform":"watchOS","reality":"physical"}},
  {"identifier":"BBBBBBBB-2222-3333-4444-555555555555",
   "connectionProperties":{"pairingState":"paired"},
   "deviceProperties":{"name":"Antiguo","osVersionNumber":"18.0"},
   "hardwareProperties":{"deviceType":"iPhone","marketingName":"iPhone 12","platform":"iOS","reality":"physical"}}
]}}"#;

#[test]
fn la_lista_solo_trae_iphone_y_ipad_fisicos_con_su_transporte() {
    let list = parse_devicectl(DEVICECTL).unwrap();
    let ids: Vec<&str> = list.iter().map(|d| d.id.as_str()).collect();
    assert_eq!(ids, ["device:EC4D6C18-E117-53B6-8063-DB1821935BBB", "device:BBBBBBBB-2222-3333-4444-555555555555", "device:11111111-2222-3333-4444-555555555555"]);
    let ana = &list[0];
    assert_eq!((ana.name.as_str(), ana.model.as_str(), ana.os.as_str(), ana.family.as_str()), ("iPhone de Ana", "iPhone 15 Pro Max", "27.2", "iphone"));
    assert_eq!(ana.transport, Transport::Wifi);
    assert_eq!(ana.udid.as_deref(), Some("00008110-001234567890001E"));
    assert!(ana.tunnel && ana.paired && ana.ready());
    assert_eq!(ana.tunnel_ip.as_deref(), Some("fdd6:f9d1:22d8::1"));
}

#[test]
fn sin_modo_de_desarrollador_o_sin_camino_no_esta_listo() {
    let list = parse_devicectl(DEVICECTL).unwrap();
    let ipad = list.iter().find(|d| d.family == "ipad").unwrap();
    assert_eq!(ipad.transport, Transport::Usb);
    assert_eq!(ipad.developer_mode, Some(false));
    assert!(!ipad.ready());
    let old = list.iter().find(|d| d.name == "Antiguo").unwrap();
    assert_eq!(old.transport, Transport::None);
    assert!(!old.ready());
}

#[test]
fn la_lista_no_le_muestra_la_serie_ni_la_ip_a_la_interfaz() {
    let list = parse_devicectl(DEVICECTL).unwrap();
    let json = serde_json::to_string(&list).unwrap();
    assert!(!json.contains("serial") && !json.contains("fdd6"), "{json}");
    assert!(json.contains("\"transport\":\"wifi\"") && json.contains("\"developerMode\":true"), "{json}");
}

#[test]
fn un_json_raro_del_devicectl_es_un_error() {
    assert!(parse_devicectl("no es json").is_err());
    assert!(parse_devicectl(r#"{"result":{}}"#).is_err());
    assert_eq!(parse_devicectl(r#"{"result":{"devices":[]}}"#).unwrap(), vec![]);
}

#[test]
fn reconoce_un_aparato_usb_sin_reality_ni_marketing_name() {
    let json = r#"{"result":{"devices":[
      {"identifier":"12121212-3434-5656-7878-909090909090",
       "connectionProperties":{"pairingState":"paired","transportType":"wired","tunnelState":"disconnected"},
       "deviceProperties":{"name":"iPhone de Ana","osVersionNumber":"27.2"},
       "hardwareProperties":{"deviceType":"iPhone","platform":"iOS","productType":"iPhone16,2"}}
    ]}}"#;

    let devices = parse_devicectl(json).unwrap();
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0].name, "iPhone de Ana");
    assert_eq!(devices[0].model, "iPhone16,2");
    assert_eq!(devices[0].transport, Transport::Usb);
    assert!(devices[0].ready());
}

#[test]
fn los_errores_de_coredevice_dicen_que_hacer() {
    assert!(device_error_help("Developer Mode is disabled").contains("modo de desarrollador"));
    assert!(device_error_help("device is locked").contains("Desbloqueá"));
    assert!(device_error_help("pairing is missing").contains("Confiar en esta computadora"));
    assert!(device_error_help("CoreDevice tunnel disconnected").contains("vuelva el Wi-Fi"));
    assert!(device_error_help("Xcode developer directory missing").contains("Xcode 27"));
    assert!(device_error_help("xcrun: error: invalid active developer path").contains("Xcode 27"));
    assert!(device_error_help("iphone-mirror helper missing").contains("helper del espejo"));
    assert_eq!(device_error_help("error desconocido"), "error desconocido");
}

#[test]
fn el_id_fisico_solo_acepta_un_identificador_de_coredevice() {
    assert!(is_physical("device:EC4D6C18-E117-53B6-8063-DB1821935BBB"));
    assert!(!is_physical("EC4D6C18-E117-53B6-8063-DB1821935BBB"));
    assert_eq!(physical_identifier("device:EC4D6C18-E117-53B6-8063-DB1821935BBB"), Some("EC4D6C18-E117-53B6-8063-DB1821935BBB"));
    assert_eq!(physical_identifier("device:--tunnel"), None);
    assert_eq!(physical_identifier("device:EC4D6C18-E117-53B6-8063-DB1821935BB;"), None);
}

// ── Cuadros del helper ──

fn frame(kind: u8, body: &[u8]) -> Vec<u8> {
    let mut out = vec![kind];
    out.extend_from_slice(&(body.len() as u32).to_be_bytes());
    out.extend_from_slice(body);
    out
}

#[test]
fn lee_eventos_y_datagramas_del_helper_hasta_el_final() {
    let mut bytes = frame(1, br#"{"event":"connecting","version":"1"}"#);
    bytes.extend(frame(2, &[0x80, 100, 0, 1]));
    bytes.extend(frame(1, br#"{"event":"started","transport":"Local Network","display":{"w":1290,"h":2796}}"#));
    bytes.extend(frame(1, br#"{"event":"error","code":"connect","message":"caiu"}"#));
    let mut r = Cursor::new(bytes);
    assert_eq!(read_msg(&mut r).unwrap(), Some(HelperMsg::Event(HelperEvent::Connecting)));
    assert_eq!(read_msg(&mut r).unwrap(), Some(HelperMsg::Datagram(vec![0x80, 100, 0, 1])));
    assert_eq!(read_msg(&mut r).unwrap(), Some(HelperMsg::Event(HelperEvent::Started { transport: Transport::Wifi, display: Some((1290, 2796)) })));
    assert_eq!(read_msg(&mut r).unwrap(), Some(HelperMsg::Event(HelperEvent::Error { code: "connect".into(), message: "caiu".into() })));
    assert_eq!(read_msg(&mut r).unwrap(), None);
}

#[test]
fn un_cuadro_cortado_o_gigante_del_helper_es_un_error() {
    let mut cut = frame(2, &[1, 2, 3, 4]);
    cut.truncate(7);
    assert!(read_msg(&mut Cursor::new(cut)).is_err());
    let mut huge = vec![2];
    huge.extend_from_slice(&(64u32 << 20).to_be_bytes());
    assert!(read_msg(&mut Cursor::new(huge)).is_err());
    assert!(read_msg(&mut Cursor::new(frame(9, b"x"))).is_err());
}

#[test]
fn started_sin_pantalla_y_un_evento_desconocido_no_rompen() {
    assert_eq!(parse_event(br#"{"event":"started","transport":"wired"}"#), HelperEvent::Started { transport: Transport::Usb, display: None });
    assert_eq!(parse_event(br#"{"event":"started","display":{"w":0,"h":10}}"#), HelperEvent::Started { transport: Transport::None, display: None });
    assert_eq!(parse_event(br#"{"event":"novo"}"#), HelperEvent::Other("novo".into()));
    assert_eq!(parse_event(b"lixo"), HelperEvent::Other("lixo".into()));
}

// ── RTP / HEVC ──

const SSRC: u32 = 0xd920_998c;

/// Un paquete RTP con la extensión de Apple (perfil 0x9001, 1 palabra), como llega del aparato.
fn rtp(seq: u16, ts: u32, marker: bool, payload: &[u8]) -> Vec<u8> {
    let mut p = vec![0x90, 100 | if marker { 0x80 } else { 0 }];
    p.extend_from_slice(&seq.to_be_bytes());
    p.extend_from_slice(&ts.to_be_bytes());
    p.extend_from_slice(&SSRC.to_be_bytes());
    p.extend_from_slice(&[0x90, 0x01, 0x00, 0x01, 0xaa, 0xbb, 0xcc, 0xdd]);
    p.extend_from_slice(payload);
    p
}

/// Una NAL de tipo `kind` con cuerpo `body` (encabezado de 2 bytes de HEVC).
fn nal_of(kind: u8, body: &[u8]) -> Vec<u8> {
    let mut n = vec![kind << 1, 1];
    n.extend_from_slice(body);
    n
}

/// Un paquete de agregación (AP) con estas NAL.
fn ap(nals: &[Vec<u8>]) -> Vec<u8> {
    let mut p = vec![nal::AP << 1, 1];
    for n in nals {
        p.extend_from_slice(&(n.len() as u16).to_be_bytes());
        p.extend_from_slice(n);
    }
    p
}

/// Los fragmentos (FU) de una NAL, `parts` pedazos.
fn fus(unit: &[u8], parts: usize) -> Vec<Vec<u8>> {
    let kind = nal::kind(unit);
    let body = &unit[2..];
    let size = body.len().div_ceil(parts);
    body.chunks(size)
        .enumerate()
        .map(|(i, chunk)| {
            let mut header = kind;
            if i == 0 {
                header |= 0x80;
            }
            if (i + 1) * size >= body.len() {
                header |= 0x40;
            }
            let mut p = vec![(unit[0] & 0x81) | (nal::FU << 1), unit[1], header];
            p.extend_from_slice(chunk);
            p
        })
        .collect()
}

fn params() -> Vec<Vec<u8>> {
    vec![nal_of(nal::VPS, b"vps"), nal_of(nal::SPS, b"sps"), nal_of(nal::PPS, b"pps")]
}

#[test]
fn junta_un_ap_con_parametros_y_un_idr_en_fragmentos() {
    let mut d = Depacketizer::default();
    let idr = nal_of(20, &[7u8; 3000]);
    let mut seq = 41817u16;
    assert_eq!(d.push(&rtp(seq, 1000, false, &ap(&params()))), Pushed::default());
    let parts = fus(&idr, 3);
    let mut last = Pushed::default();
    for (i, part) in parts.iter().enumerate() {
        seq += 1;
        last = d.push(&rtp(seq, 1000, i + 1 == parts.len(), part));
    }
    let unit = last.unit.expect("quadro");
    assert!(!last.gap);
    assert!(unit.irap);
    assert_eq!(unit.nals, vec![idr.clone()]);
    assert_eq!(unit.params, Some(ParamSets { vps: params()[0].clone(), sps: params()[1].clone(), pps: params()[2].clone() }));
    let avcc = unit.avcc();
    assert_eq!(&avcc[..4], &(idr.len() as u32).to_be_bytes());
    assert_eq!(&avcc[4..], &idr[..]);

    // El cuadro siguiente (P, NAL simple) sale sin repetir los parámetros.
    let p = nal_of(1, b"delta");
    let next = d.push(&rtp(seq + 1, 1400, true, &p)).unit.unwrap();
    assert_eq!((next.irap, next.params.is_none(), next.nals), (false, true, vec![p]));
}

#[test]
fn ignora_rtcp_otro_ssrc_y_un_paquete_repetido() {
    let mut d = Depacketizer::default();
    let sr = [0x80, 200, 0, 6, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0];
    assert_eq!(d.push(&sr), Pushed::default());
    let p = nal_of(1, b"a");
    assert!(d.push(&rtp(10, 1, true, &p)).unit.is_some());
    // Repetido: nada.
    assert_eq!(d.push(&rtp(10, 1, true, &p)), Pushed::default());
    // Otro SSRC: nada.
    let mut other = rtp(11, 2, true, &p);
    other[8] ^= 0xff;
    assert_eq!(d.push(&other), Pushed::default());
    // El próximo de nuestro SSRC sigue sin salto.
    let next = d.push(&rtp(11, 2, true, &p));
    assert!(!next.gap && next.unit.is_some());
}

#[test]
fn una_perdida_en_el_medio_descarta_el_cuadro_y_avisa() {
    let mut d = Depacketizer::default();
    let unit = nal_of(1, &[3u8; 900]);
    let parts = fus(&unit, 3);
    d.push(&rtp(100, 5, false, &parts[0]));
    // Falta el 101.
    let out = d.push(&rtp(102, 5, true, &parts[2]));
    assert!(out.gap);
    assert_eq!(out.unit, None);
    // El cuadro siguiente, entero, sale.
    let p = nal_of(1, b"ok");
    let next = d.push(&rtp(103, 6, true, &p));
    assert!(!next.gap);
    assert_eq!(next.unit.unwrap().nals, vec![p]);
}

#[test]
fn una_perdida_en_la_frontera_descarta_el_cuadro_nuevo() {
    let mut d = Depacketizer::default();
    d.push(&rtp(1, 10, true, &nal_of(1, b"a")));
    // El 2 y el 3 se perdieron; el 4 ya es de otra hora y puede haber perdido el comienzo.
    let out = d.push(&rtp(4, 20, true, &nal_of(1, b"b")));
    assert!(out.gap);
    assert_eq!(out.unit, None);
}

#[test]
fn un_cuadro_sin_marcador_se_descarta_al_empezar_el_proximo() {
    let mut d = Depacketizer::default();
    let unit = nal_of(1, &[3u8; 600]);
    let parts = fus(&unit, 2);
    d.push(&rtp(1, 10, false, &parts[0]));
    // El segundo fragmento llegó sin el marcador (y sin el final del FU): empieza el cuadro 20.
    let p = nal_of(1, b"novo");
    let out = d.push(&rtp(2, 20, true, &p));
    assert!(!out.gap);
    assert_eq!(out.unit.unwrap().nals, vec![p]);
}

#[test]
fn la_secuencia_que_vuelve_a_cero_no_es_una_perdida() {
    let mut d = Depacketizer::default();
    let p = nal_of(1, b"a");
    d.push(&rtp(65535, 1, true, &p));
    let out = d.push(&rtp(0, 2, true, &p));
    assert!(!out.gap && out.unit.is_some());
}

#[test]
fn se_respetan_el_relleno_y_los_csrc() {
    let mut d = Depacketizer::default();
    let p = nal_of(1, b"abc");
    let mut pkt = vec![0xA1, 0x80 | 100, 0, 9, 0, 0, 0, 1];
    pkt.extend_from_slice(&SSRC.to_be_bytes());
    pkt.extend_from_slice(&[1, 2, 3, 4]); // 1 CSRC
    pkt.extend_from_slice(&p);
    pkt.extend_from_slice(&[0, 0, 3]); // 3 bytes de relleno
    assert_eq!(d.push(&pkt).unit.unwrap().nals, vec![p]);
}

#[test]
fn un_paquete_corto_o_un_ap_roto_no_tira_nada() {
    let mut d = Depacketizer::default();
    assert_eq!(d.push(&[0x80, 100, 0]), Pushed::default());
    let mut broken = ap(&params());
    broken.truncate(6);
    assert_eq!(d.push(&rtp(1, 1, true, &broken)).unit, None);
    // Sigue andando después.
    assert!(d.push(&rtp(2, 2, true, &nal_of(1, b"x"))).unit.is_some());
}

// ── Espera del cuadro clave ──

fn unit(irap: bool) -> AccessUnit {
    AccessUnit { ts: 0, nals: vec![nal_of(if irap { 20 } else { 1 }, b"x")], irap, params: None }
}

#[test]
fn empieza_esperando_el_idr_y_despues_decodifica_todo() {
    let mut g = KeyframeGate::default();
    assert_eq!(g.on_unit(&unit(false), 0), GateAction::Drop);
    assert!(g.should_ask(0));
    assert_eq!(g.on_unit(&unit(true), 50), GateAction::Decode);
    assert_eq!(g.on_unit(&unit(false), 66), GateAction::Decode);
    assert!(!g.should_ask(66));
}

#[test]
fn despues_de_una_perdida_pide_un_cuadro_clave_y_al_final_desiste() {
    let mut g = KeyframeGate::default();
    assert_eq!(g.on_unit(&unit(true), 0), GateAction::Decode);
    g.on_gap(1000);
    assert!(g.should_ask(1000));
    assert!(!g.should_ask(1300));
    assert!(g.should_ask(1700));
    assert_eq!(g.on_unit(&unit(false), 1800), GateAction::Drop);
    assert!(!g.gave_up(3400));
    assert!(g.gave_up(3500));
    // Llegó el IDR: vuelve a lo normal.
    assert_eq!(g.on_unit(&unit(true), 3501), GateAction::Decode);
    assert!(!g.waiting() && !g.gave_up(9999));
}

#[test]
fn un_decodificador_nuevo_espera_un_idr_aunque_no_haya_perdida() {
    let mut g = KeyframeGate::default();
    assert_eq!(g.on_unit(&unit(true), 0), GateAction::Decode);
    // Cambiaron los parámetros y el decodificador se rehízo en un cuadro P: sin referencia, saldría basura.
    g.on_new_decoder(&unit(false), 500);
    assert!(g.waiting());
    assert_eq!(g.on_unit(&unit(false), 500), GateAction::Drop);
    assert_eq!(g.on_unit(&unit(true), 540), GateAction::Decode);
    // Rehecho ya en un IDR: sigue normal.
    g.on_new_decoder(&unit(true), 600);
    assert!(!g.waiting());
}

#[test]
fn otra_perdida_no_reinicia_el_reloj_de_la_espera() {
    let mut g = KeyframeGate::default();
    g.on_unit(&unit(true), 0);
    g.on_gap(100);
    g.on_gap(2000);
    assert!(g.gave_up(2600));
}

#[test]
fn la_foto_es_confiable_recien_despues_del_cuadro_clave() {
    let fence = CaptureFence::default();
    assert!(!fence.trusts(10), "no hay cuadro confiable antes del primer IDR");

    fence.on_keyframe(20);
    assert!(!fence.trusts(19), "un cuadro viejo no puede volver a ser confiable");
    assert!(fence.trusts(20));
    assert!(fence.trusts(21));

    fence.invalidate();
    assert!(!fence.trusts(21), "una pérdida o una falla invalida los cuadros hasta el próximo IDR");
    fence.on_keyframe(45);
    assert!(!fence.trusts(44));
    assert!(fence.trusts(45));
}

// ── Recorte ──

#[test]
fn el_recorte_saca_los_bordes_de_alineacion() {
    let (x, y, w, h) = contents_rect((1296, 2816), Some((1290, 2796)));
    assert_eq!(x, 0.0);
    assert!((w - 1290.0 / 1296.0).abs() < 1e-12);
    assert!((h - 2796.0 / 2816.0).abs() < 1e-12);
    // Con el origen abajo, el recorte empieza arriba de las 20 filas de borde.
    assert!((y - 20.0 / 2816.0).abs() < 1e-12);
}

#[test]
fn la_medida_de_la_pantalla_sigue_la_orientacion_de_los_cuadros() {
    assert_eq!(display_for_frame((1290, 2796), (1296, 2816)), (1290, 2796));
    assert_eq!(display_for_frame((1290, 2796), (2816, 1296)), (2796, 1290));
    assert_eq!(display_for_frame((2796, 1290), (1296, 2816)), (1290, 2796));
    assert_eq!(display_for_frame((0, 0), (1296, 2816)), (0, 0));
}

#[test]
fn sin_pantalla_o_con_una_mas_grande_que_el_video_se_ve_todo() {
    assert_eq!(contents_rect((1296, 2816), None), (0.0, 0.0, 1.0, 1.0));
    assert_eq!(contents_rect((1296, 2816), Some((1400, 2796))), (0.0, 0.0, 1.0, 1.0));
    assert_eq!(contents_rect((0, 0), Some((1290, 2796))), (0.0, 0.0, 1.0, 1.0));
    assert_eq!(contents_rect((1290, 2796), Some((1290, 2796))), (0.0, 0.0, 1.0, 1.0));
}

// ── Conexión ──

#[test]
fn la_conexion_va_de_conectando_a_conectado_y_reconecta() {
    let mut link = Link::default();
    link.on_spawn();
    assert_eq!(link.state, LinkState::Connecting);
    link.on_started(Transport::Wifi, Some((1290, 2796)));
    assert_eq!((link.state, link.transport, link.display), (LinkState::Live, Some(Transport::Wifi), Some((1290, 2796))));
    assert_eq!(link.on_lost("sin cuadros"), backoff(1));
    assert_eq!(link.state, LinkState::Reconnecting);
    link.on_spawn();
    assert_eq!(link.state, LinkState::Reconnecting);
    // Conectó de nuevo: los intentos vuelven a cero; la pantalla conocida queda.
    link.on_started(Transport::Usb, None);
    assert_eq!((link.state, link.attempt, link.display), (LinkState::Live, 0, Some((1290, 2796))));
}

#[test]
fn despues_de_varios_intentos_queda_sin_conexion_y_espera_mas() {
    let mut link = Link::default();
    let mut waits = Vec::new();
    for _ in 0..OFFLINE_AFTER + 1 {
        link.on_spawn();
        waits.push(link.on_lost("no abrió"));
    }
    assert_eq!(link.state, LinkState::Offline);
    assert_eq!(waits.iter().map(|d| d.as_millis()).collect::<Vec<_>>(), [500, 1000, 2000, 4000, 8000]);
    // Sigue sin conexión mientras prueba.
    link.on_spawn();
    assert_eq!(link.state, LinkState::Offline);
    assert_eq!(link.error.as_deref(), Some("no abrió"));
}

#[test]
fn sin_xcode_queda_sin_conexion_ya_y_la_pausa_vuelve_a_cero() {
    let mut link = Link::default();
    link.on_spawn();
    assert_eq!(link.on_fatal("necesita el Xcode").as_secs(), 30);
    assert_eq!(link.state, LinkState::Offline);
    link.on_paused();
    assert_eq!((link.state, link.attempt), (LinkState::Paused, 0));
    link.on_spawn();
    assert_eq!(link.state, LinkState::Connecting);
    assert!(is_fatal("coredevice") && !is_fatal("connect"));
}

#[test]
fn la_salida_del_helper_es_una_frase() {
    assert!(exit_reason(Some(2), None).contains("no está conectado"));
    assert!(exit_reason(None, Some(11)).contains("señal 11"));
    assert!(exit_reason(Some(77), None).contains("77"));
}

// ── Entrada (toque, botones, teclado) ──

#[test]
fn el_toque_es_una_linea_con_la_proporcion_entre_0_y_1() {
    assert_eq!(touch_line(TouchPhase::Start, (0.5, 0.25), None, Edge::None), "touch start 0.5000 0.2500 none");
    assert_eq!(touch_line(TouchPhase::Move, (1.2, -0.1), None, Edge::Bottom), "touch move 1.0000 0.0000 bottom");
    assert_eq!(touch_line(TouchPhase::End, (0.1, 0.2), Some((0.3, 0.4)), Edge::Top), "touch end 0.1000 0.2000 0.3000 0.4000 top");
    assert_eq!(touch_line(TouchPhase::Move, (f64::NAN, 0.5), None, Edge::None), "touch move 0.0000 0.5000 none");
}

#[test]
fn el_clic_es_una_proporcion_y_el_borde_de_abajo_el_gesto_de_inicio() {
    // La vista muestra la pantalla ya recortada (sin los bordes de alineación del video): la proporción es
    // la de la vista.
    assert_eq!(view_touch(215.0, 466.0, 430.0, 932.0), Some(((0.5, 0.5), Edge::None)));
    let (_, edge) = view_touch(215.0, 931.0, 430.0, 932.0).unwrap();
    assert_eq!(edge, Edge::Bottom);
    let (_, edge) = view_touch(215.0, 2.0, 430.0, 932.0).unwrap();
    assert_eq!(edge, Edge::Top);
    assert_eq!(view_touch(10.0, 10.0, 0.0, 932.0), None);
}

#[test]
fn los_puntos_de_ios_son_proporcion_de_la_pantalla() {
    assert_eq!(point_ratio(215.0, 466.0, (430.0, 932.0)).unwrap(), (0.5, 0.5));
    assert!(point_ratio(500.0, 10.0, (430.0, 932.0)).is_err());
    assert!(point_ratio(10.0, 10.0, (0.0, 0.0)).is_err());
    assert_eq!(display_points((1290, 2796), "iphone"), (430.0, 932.0));
    assert_eq!(display_points((750, 1334), "iphone"), (375.0, 667.0));
    assert_eq!(display_points((1640, 2360), "ipad"), (820.0, 1180.0));
}

#[test]
fn los_botones_tienen_su_pagina_y_uso_hid() {
    assert_eq!(button_usage("home"), Some((0x0C, 0x40)));
    assert_eq!(button_usage("lock"), Some((0x0C, 0x30)));
    assert_eq!(button_usage("side"), Some((0x0C, 0x30)));
    assert_eq!(button_usage("volumeUp"), Some((0x0C, 0xE9)));
    assert_eq!(button_usage("volume-down"), Some((0x0C, 0xEA)));
    assert_eq!(button_usage("mute"), Some((0x0C, 0xE2)));
    assert_eq!(button_usage("siri"), Some((0x0C, 0xCF)));
    assert_eq!(button_usage("reboot"), None);
    assert_eq!(button_lines("home").unwrap(), ["button 12 64 down", "button 12 64 up"]);
    assert!(button_lines("borrar todo").is_err());
}

#[test]
fn los_gestos_del_sistema_salen_del_borde_correcto() {
    let cc = gesture("controlCenter").unwrap();
    assert!(cc.from.0 > 0.8 && cc.from.1 < 0.02 && cc.to.1 > 0.3 && cc.edge == Edge::Top);
    let nc = gesture("notificationCenter").unwrap();
    assert!(nc.from.0 < 0.3 && nc.from.1 < 0.02 && nc.edge == Edge::Top);
    let sp = gesture("spotlight").unwrap();
    assert!((sp.from.0 - 0.5).abs() < 0.01 && sp.from.1 > 0.2 && sp.to.1 > sp.from.1 && sp.edge == Edge::None);
    let home = gesture("home").unwrap();
    assert!(home.from.1 > 0.98 && home.to.1 < 0.9 && home.edge == Edge::Bottom);
    assert!(gesture("desligar").is_none());
}

#[test]
fn deslizar_es_empezar_pasos_y_terminar_con_el_mismo_borde() {
    let lines = swipe_lines((0.8, 0.6), (0.2, 0.6), 4, Edge::None);
    assert_eq!(lines.len(), 6);
    assert_eq!(lines[0], "touch start 0.8000 0.6000 none");
    assert_eq!(lines[1], "touch move 0.6500 0.6000 none");
    assert_eq!(lines[4], "touch move 0.2000 0.6000 none");
    assert_eq!(lines[5], "touch end 0.2000 0.6000 none");
}

#[test]
fn el_texto_son_teclas_con_shift_y_rechaza_lo_que_no_esta() {
    assert_eq!(text_lines("aB").unwrap(), ["key 4 down", "key 4 up", "key 225 down", "key 5 down", "key 5 up", "key 225 up"]);
    assert!(text_lines("ç").is_err());
    assert_eq!(key_lines("enter").unwrap(), ["key 40 down", "key 40 up"]);
}

#[test]
fn el_recorte_de_la_foto_saca_los_bordes_del_video() {
    assert_eq!(crop_size((1296, 2816), Some((1290, 2796))), (1290, 2796));
    assert_eq!(crop_size((1296, 2816), None), (1296, 2816));
    assert_eq!(crop_size((1296, 2816), Some((2000, 2796))), (1296, 2816));
}

#[test]
fn eventos_del_hid_del_helper() {
    assert_eq!(parse_event(br#"{"event":"inputReady","touch":true,"buttons":true,"keyboard":false}"#), HelperEvent::InputReady { touch: true, buttons: true, keyboard: false });
    assert_eq!(parse_event(br#"{"event":"inputReady"}"#), HelperEvent::InputReady { touch: false, buttons: false, keyboard: false });
    assert_eq!(parse_event(r#"{"event":"inputError","message":"El aparato rechazó la entrada.","command":"touch start"}"#.as_bytes()), HelperEvent::InputError("El aparato rechazó la entrada.".into()));
}

/// Un paquete PACI (RFC 7798 §4.4.4) que envuelve `inner` (un paquete sin el encabezado de 2 bytes, que el
/// PACI reutiliza con el tipo `ctype`), con `phes` bytes de extensión.
fn paci(ctype: u8, inner_body: &[u8], phes: &[u8]) -> Vec<u8> {
    let mut p = vec![50 << 1, 1];
    let phs = phes.len() as u8;
    // A(1) | cType(6) | PHSsize(5) | F0 F1 F2 (3) | Y(1)
    p.push((ctype << 1) | (phs >> 4));
    p.push((phs & 0x0f) << 4);
    p.extend_from_slice(phes);
    p.extend_from_slice(inner_body);
    p
}

#[test]
fn un_paci_con_una_nal_simple_entra_al_cuadro() {
    let mut d = Depacketizer::default();
    // Un cuadro P (tipo 1) entero, envuelto en un PACI con 3 bytes de extensión.
    let out = d.push(&rtp(1, 10, true, &paci(1, b"delta", &[9, 9, 9])));
    let unit = out.unit.expect("el cuadro del PACI tiene que salir");
    assert_eq!(unit.nals, vec![nal_of(1, b"delta")]);
    assert_eq!(d.packet_kinds().get(&50), Some(&1));
}

#[test]
fn un_paci_con_un_fragmento_arma_la_nal() {
    let mut d = Depacketizer::default();
    let unit = nal_of(1, &[5u8; 900]);
    let parts = fus(&unit, 3);
    // El primer fragmento viene envuelto en un PACI (sin el encabezado de 2 bytes del FU, que el PACI
    // reutiliza).
    d.push(&rtp(1, 20, false, &paci(nal::FU, &parts[0][2..], &[])));
    d.push(&rtp(2, 20, false, &parts[1]));
    let out = d.push(&rtp(3, 20, true, &parts[2]));
    assert_eq!(out.unit.unwrap().nals, vec![unit]);
}

#[test]
fn un_tipo_de_paquete_desconocido_deja_el_cuadro_incompleto() {
    let mut d = Depacketizer::default();
    let mut weird = vec![60 << 1, 1];
    weird.extend_from_slice(b"???");
    // El paquete raro cierra el cuadro: no sale (dañado) y cuenta como descartado.
    assert_eq!(d.push(&rtp(1, 30, true, &weird)).unit, None);
    assert_eq!(d.dropped, 1);
}

// ── Desplazamiento del trackpad y pellizco ──

const VIEW: (f64, f64) = (430.0, 932.0);

#[test]
fn el_desplazamiento_con_fases_es_un_dedo_que_baja_anda_y_suelta() {
    let mut s = ScrollDrag::default();
    // Los dedos empiezan en el medio; el contenido sube (delta negativo en el desplazamiento natural): el
    // dedo en el aparato sube con él.
    assert_eq!(s.event(ScrollPhase::Began, false, (200.0, 500.0), (0.0, -10.0), true, VIEW), vec![(TouchPhase::Start, (200.0, 500.0)), (TouchPhase::Move, (200.0, 490.0))]);
    assert_eq!(s.event(ScrollPhase::Changed, false, (0.0, 0.0), (5.0, -20.0), true, VIEW), vec![(TouchPhase::Move, (205.0, 470.0))]);
    // Soltar: iOS aplica su inercia por la velocidad del arrastre.
    assert_eq!(s.event(ScrollPhase::Ended, false, (0.0, 0.0), (0.0, 0.0), true, VIEW), vec![(TouchPhase::End, (205.0, 470.0))]);
    // La inercia de la Mac queda afuera (si no, el dedo volvería a bajar).
    assert!(s.event(ScrollPhase::None, true, (0.0, 0.0), (0.0, -30.0), true, VIEW).is_empty());
}

#[test]
fn el_desplazamiento_horizontal_no_sale_de_la_pantalla() {
    let mut s = ScrollDrag::default();
    s.event(ScrollPhase::Began, false, (420.0, 10.0), (0.0, 0.0), true, VIEW);
    let out = s.event(ScrollPhase::Changed, false, (0.0, 0.0), (50.0, -50.0), true, VIEW);
    assert_eq!(out, vec![(TouchPhase::Move, (429.0, 1.0))]);
}

#[test]
fn la_rueda_del_mouse_es_un_arrastre_corto() {
    let mut s = ScrollDrag::default();
    let out = s.event(ScrollPhase::None, false, (100.0, 400.0), (0.0, -1.0), false, VIEW);
    assert_eq!(out, vec![(TouchPhase::Start, (100.0, 400.0)), (TouchPhase::Move, (100.0, 388.0)), (TouchPhase::End, (100.0, 388.0))]);
    // Un cambio que llegó sin el "empezó" (la Mac a veces lo pierde): empieza ahí mismo.
    let out = s.event(ScrollPhase::Changed, false, (50.0, 50.0), (0.0, 10.0), true, VIEW);
    assert_eq!(out, vec![(TouchPhase::Start, (50.0, 50.0)), (TouchPhase::Move, (50.0, 60.0))]);
}

#[test]
fn el_pellizco_abre_y_cierra_dos_dedos_alrededor_del_cursor() {
    let mut p = Pinch::default();
    let start = p.event(ScrollPhase::Began, (215.0, 466.0), 0.0, VIEW).unwrap();
    assert_eq!(start.0, TouchPhase::Start);
    let (a, b) = (start.1, start.2);
    assert!((a.1 - 466.0).abs() < 1e-9 && (b.1 - 466.0).abs() < 1e-9 && a.0 < 215.0 && b.0 > 215.0);
    let spread0 = b.0 - a.0;
    // Ampliar 50%: los dedos se separan en la misma proporción, alrededor del mismo centro.
    let (phase, a2, b2) = p.event(ScrollPhase::Changed, (0.0, 0.0), 0.5, VIEW).unwrap();
    assert_eq!(phase, TouchPhase::Move);
    assert!(((b2.0 - a2.0) - spread0 * 1.5).abs() < 1e-9 && ((a2.0 + b2.0) / 2.0 - 215.0).abs() < 1e-9);
    let (phase, ..) = p.event(ScrollPhase::Ended, (0.0, 0.0), 0.0, VIEW).unwrap();
    assert_eq!(phase, TouchPhase::End);
    assert!(p.event(ScrollPhase::Changed, (0.0, 0.0), 0.1, VIEW).is_none());
}

#[test]
fn el_toque_con_dos_dedos_lleva_el_segundo_punto() {
    assert_eq!(touch_line(TouchPhase::Move, (0.4, 0.5), Some((0.6, 0.5)), Edge::None), "touch move 0.4000 0.5000 0.6000 0.5000 none");
}

#[test]
fn el_selector_de_apps_sube_desde_el_borde_y_se_queda() {
    let g = gesture("appSwitcher").unwrap();
    assert!(g.from.1 > 0.98 && g.to.1 < 0.8 && g.edge == Edge::Bottom && g.hold_ms >= 300);
    assert_eq!(gesture("home").unwrap().hold_ms, 0);
}

#[test]
fn un_boton_mantenido_baja_y_sube_en_lineas_separadas() {
    assert_eq!(button_state_line("lock", true).unwrap(), "button 12 48 down");
    assert_eq!(button_state_line("volumeUp", false).unwrap(), "button 12 233 up");
    assert!(button_state_line("formatar", true).is_err());
}

#[test]
fn los_atajos_con_command_son_botones() {
    // Códigos de tecla de la Mac: 126 = flecha arriba, 125 = abajo, 37 = L, 4 = H.
    assert_eq!(shortcut(126, true, false), Some(Shortcut::Button("volumeUp")));
    assert_eq!(shortcut(125, true, false), Some(Shortcut::Button("volumeDown")));
    assert_eq!(shortcut(37, true, false), Some(Shortcut::Button("lock")));
    assert_eq!(shortcut(4, true, true), Some(Shortcut::Home));
    assert_eq!(shortcut(126, false, false), None);
    assert_eq!(shortcut(4, true, false), None);
}

// ── Cuándo soltar un cuadro mostrado (el pool de VideoToolbox reutiliza la superficie) ──

#[test]
fn solo_suelta_el_cuadro_que_la_pantalla_ya_no_usa() {
    // Del más viejo al más nuevo: ¿en uso por la pantalla?
    let plan = release_plan(&[false, true, false, true, false], 16);
    // Los dos más nuevos se quedan siempre; de los otros, solo sale el que la pantalla soltó.
    assert_eq!(plan.release, vec![0, 2]);
    assert_eq!(plan.forced, 0);
    // La regla vieja (guardar 3) habría soltado el índice 1, todavía en pantalla: es el peligro que muestra
    // la cuenta.
    assert_eq!(plan.unsafe_before, 1);
}

#[test]
fn con_demasiados_cuadros_retenidos_suelta_los_mas_viejos() {
    let plan = release_plan(&[true; 20], 16);
    assert_eq!(plan.release, vec![0, 1, 2, 3]);
    assert_eq!(plan.forced, 4);
}

#[test]
fn solo_se_cierra_el_ejecutable_principal_de_la_app() {
    let app = "/private/var/containers/Bundle/Application/X/Tienda.app";
    assert!(is_app_executable(&format!("{app}/Tienda"), app, "com.x.tienda"));
    assert!(!is_app_executable(&format!("{app}/PlugIns/Aviso.appex/Aviso"), app, "com.x.tienda"));
    assert!(!is_app_executable("/usr/libexec/locationd", app, "com.x.tienda"));
}
