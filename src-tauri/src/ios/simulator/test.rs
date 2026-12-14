use super::model::*;

fn device(name: &str, runtime: &str, state: &str) -> Device {
    Device { udid: format!("{name}-{runtime}"), name: name.into(), runtime: runtime.into(), family: family_of(name, runtime).unwrap_or("iphone").into(), state: state.into(), width: 402.0, height: 874.0 }
}

#[test]
fn solo_entran_iphone_e_ipad_con_ios() {
    assert_eq!(family_of("iPhone 18 Pro Max", "iOS 27.0"), Some("iphone"));
    assert_eq!(family_of("iPad mini (A17 Pro)", "iOS 27.0"), Some("ipad"));
    assert_eq!(family_of("Apple Watch Ultra", "watchOS 13.0"), None);
    assert_eq!(family_of("Apple TV", "tvOS 27.0"), None);
}

#[test]
fn los_iphone_van_antes_y_el_ios_mas_nuevo_primero() {
    let mut list = vec![device("iPad (A16)", "iOS 27.0", "shutdown"), device("iPhone Duo", "iOS 27.0", "shutdown"), device("iPhone Duo", "iOS 27.1", "shutdown")];
    sort_devices(&mut list);
    let order: Vec<_> = list.iter().map(|d| (d.name.as_str(), d.runtime.as_str())).collect();
    assert_eq!(order, [("iPhone Duo", "iOS 27.1"), ("iPhone Duo", "iOS 27.0"), ("iPad (A16)", "iOS 27.0")]);
}

#[test]
fn los_caracteres_pasan_a_teclas_del_teclado_estadounidense() {
    assert_eq!(char_usage('a'), Some((0x04, false)));
    assert_eq!(char_usage('Z'), Some((0x1d, true)));
    assert_eq!(char_usage('1'), Some((0x1e, false)));
    assert_eq!(char_usage('0'), Some((0x27, false)));
    assert_eq!(char_usage('@'), Some((0x1f, true)));
    assert_eq!(char_usage('.'), Some((0x37, false)));
    assert_eq!(char_usage('?'), Some((0x38, true)));
    assert_eq!(char_usage('é'), None);
    assert!(text_keys("ana@ejemplo.com").is_ok());
    assert!(text_keys("año").is_err());
}

#[test]
fn teclas_y_botones_con_nombre() {
    assert_eq!(key_usage("Enter").unwrap(), 0x28);
    assert_eq!(key_usage("backspace").unwrap(), 0x2a);
    assert_eq!(key_usage("x").unwrap(), 0x1b);
    assert!(key_usage("home").is_err());
    assert_eq!(button_source("home").unwrap(), 0);
    assert_eq!(button_source("LOCK").unwrap(), 1);
    assert!(button_source("volume").is_err());
}

#[test]
fn el_toque_pasa_a_proporcion_de_la_pantalla() {
    assert_eq!(touch_ratio(150.0, 300.0, 300.0, 600.0), Some((0.5, 0.5)));
    assert_eq!(touch_ratio(-5.0, 700.0, 300.0, 600.0), Some((0.0, 1.0)));
    assert_eq!(touch_ratio(1.0, 1.0, 0.0, 600.0), None);
    assert_eq!(point_ratio(201.0, 437.0, (402.0, 874.0)).unwrap(), (0.5, 0.5));
    assert!(point_ratio(500.0, 10.0, (402.0, 874.0)).is_err());
}

#[test]
fn el_deslizamiento_va_de_punta_a_punta_en_pasos_iguales() {
    let points = swipe_points((0.5, 0.8), (0.5, 0.2), 3);
    assert_eq!(points.len(), 4);
    assert_eq!(points[0], (0.5, 0.8));
    assert!((points[3].1 - 0.2).abs() < 1e-9);
}

#[test]
fn la_url_lleva_el_esquema_que_corresponde() {
    assert_eq!(normalize_url("localhost:5173/pedidos").unwrap(), "http://localhost:5173/pedidos");
    assert_eq!(normalize_url("192.168.0.4:3000").unwrap(), "http://192.168.0.4:3000");
    assert_eq!(normalize_url("ejemplo.com.ar").unwrap(), "https://ejemplo.com.ar");
    assert_eq!(normalize_url("https://x.dev").unwrap(), "https://x.dev");
    assert!(normalize_url("  ").is_err());
}

#[test]
fn se_toca_lo_visible_menos_el_menu_de_encima() {
    let visible = Rect { x: 0.0, y: 0.0, width: 100.0, height: 200.0 };
    let menu = Rect { x: 20.0, y: 0.0, width: 200.0, height: 50.0 };
    let parts = subtract(visible, &[menu]);
    let area: f64 = parts.iter().map(|r| r.width * r.height).sum();
    assert_eq!(area, 100.0 * 200.0 - 80.0 * 50.0);
    assert!(parts.iter().all(|r| !r.contains(50.0, 10.0)), "el punto bajo el menú queda afuera");
    assert!(parts.iter().any(|r| r.contains(10.0, 10.0)), "a la izquierda del menú todavía toca");
    assert_eq!(subtract(visible, &[Rect { x: 300.0, y: 300.0, width: 5.0, height: 5.0 }]), vec![visible]);
}

#[test]
fn el_arbol_de_ios_sale_de_su_launchd_sim() {
    let ps = "  1     0 /sbin/launchd\n 500     1 launchd_sim /Users/x/Library/Developer/CoreSimulator/Devices/AAA/data/var/run/launchd_bootstrap.plist\n 501   500 /Runtime/SpringBoard\n 502   501 /Runtime/PosterExtension\n 600     1 launchd_sim /Users/x/Library/Developer/CoreSimulator/Devices/BBB/data/var/run/launchd_bootstrap.plist\n 601   600 /Runtime/SpringBoard\n 700     1 /Applications/Otra.app\n";
    let mut tree = process_tree(ps, "AAA");
    tree.sort();
    assert_eq!(tree, vec![500, 501, 502]);
    assert!(process_tree(ps, "CCC").is_empty());
    // El pid del launchd_sim contiene el dígito del ppid (1): el comando igual se lee entero.
    let real = "81034     1 launchd_sim /Users/x/Library/Developer/CoreSimulator/Devices/AAA/data/var/run/launchd_bootstrap.plist\n81100 81034 /cryptex/SpringBoard\n";
    assert_eq!(process_tree(real, "AAA"), vec![81034, 81100]);
}

#[test]
fn el_modo_liviano_apaga_cada_servicio_una_vez_y_la_ruta_es_segura() {
    use super::slim;
    let mut seen = std::collections::HashSet::new();
    for label in slim::LABELS {
        assert!(seen.insert(*label), "etiqueta repetida: {label}");
        assert!(label.starts_with("com.apple."), "{label}");
    }
    assert_eq!(slim::LABELS.len(), 157);
    // Los que quedan prendidos a propósito (sin ellos iOS se la pasa intentando levantarlos, o se rompe lo
    // que se prueba): push, compras y App Store, y Safari con push de sitios y universal links.
    for keep in [
        "com.apple.assistantd", "com.apple.gamed", "com.apple.sharingd", "com.apple.apsd", "com.apple.storekitd",
        "com.apple.appstored", "com.apple.itunesstored", "com.apple.webkit.webpushd", "com.apple.swcd", "com.apple.Safari.History",
    ] {
        assert!(!seen.contains(keep), "{keep} no puede salir");
    }
    let (file, original) = slim::paths("B3DECAAB-8989-4EF2-B77D-C045E026E198").unwrap();
    assert_eq!(file.to_string_lossy(), "/private/var/tmp/com.apple.CoreSimulator.SimDevice.B3DECAAB-8989-4EF2-B77D-C045E026E198/disabled.plist");
    assert!(original.ends_with("disabled.cc-original.plist"));
    assert!(slim::paths("../../etc").is_none());
    assert!(slim::paths("B3DECAAB-8989-4EF2-B77D-C045E026E19/").is_none());
}

#[test]
fn la_app_actual_sale_del_launchctl_y_prefiere_la_que_no_es_de_apple() {
    let out = "PID\tStatus\tLabel\n70010\t0\tUIKitApplication:com.apple.mobilesafari[2368][rb-legacy]\n-\t0\tcom.apple.backboardd\n71000\t0\tUIKitApplication:com.empresa.app[a1b2][rb-legacy]\n69297\t0\tUIKitApplication:com.apple.Spotlight[231e][rb-legacy]\n";
    assert_eq!(parse_foreground_app(out).as_deref(), Some("com.empresa.app"));
    let only_apple = "70010\t0\tUIKitApplication:com.apple.mobilesafari[2368][rb-legacy]\n69297\t0\tUIKitApplication:com.apple.Spotlight[231e][rb-legacy]\n";
    assert_eq!(parse_foreground_app(only_apple).as_deref(), Some("com.apple.mobilesafari"));
    assert_eq!(parse_foreground_app("PID\tStatus\tLabel\n-\t0\tcom.apple.backboardd\n"), None);
    assert_eq!(parse_foreground_app(""), None);
}

#[test]
fn el_bundle_id_solo_acepta_caracteres_seguros() {
    assert!(check_bundle("com.apple.mobilesafari").is_ok());
    assert!(check_bundle("com.mi-empresa.app_2").is_ok());
    for bad in ["", "-x", ".x", "com.x;rm", "con x", "com/x", "çom.x"] {
        assert!(check_bundle(bad).is_err(), "{bad}");
    }
}

#[test]
fn girar_da_un_cuarto_de_vuelta_y_el_mensaje_tiene_el_formato_medido() {
    assert_eq!(next_orientation(1, "left").unwrap(), 3);
    assert_eq!(next_orientation(3, "left").unwrap(), 2);
    assert_eq!(next_orientation(1, "right").unwrap(), 4);
    assert_eq!(next_orientation(4, "left").unwrap(), 1);
    assert!(next_orientation(1, "up").is_err());
    assert_eq!(orientation_name(3), "landscapeLeft");
    let msg = orientation_message(0x1234, 4);
    let word = |at: usize| u32::from_ne_bytes(msg[at..at + 4].try_into().unwrap());
    assert_eq!(msg.len(), 80);
    assert_eq!((word(0), word(4), word(8), word(20)), (19, 80, 0x1234, 0x7B));
    assert_eq!((word(24), word(72), word(76)), (50 | 0x20000, 4, 4));
}

#[test]
fn apaisado_el_toque_vuelve_a_la_superficie_vertical() {
    // El "+" de Safari, medido: en la superficie vertical (0.913, 0.853); en la pantalla derecha, girada
    // hacia la izquierda (3), aparece en (0.853, 0.087).
    let (x, y) = native_ratio((0.853, 0.087), 3);
    assert!((x - 0.913).abs() < 1e-9 && (y - 0.853).abs() < 1e-9);
    assert_eq!(native_ratio((0.25, 0.1), 1), (0.25, 0.1));
    assert_eq!(native_ratio((0.25, 0.1), 4), (0.1, 0.75));
    assert_eq!(native_ratio((0.25, 0.1), 2), (0.75, 0.9));
    // Las cuatro esquinas de la pantalla derecha caen en las cuatro esquinas de la superficie.
    for o in 1..=4 {
        let mut corners: Vec<(f64, f64)> = [(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (1.0, 1.0)].iter().map(|c| native_ratio(*c, o)).collect();
        corners.sort_by(|a, b| a.partial_cmp(b).unwrap());
        assert_eq!(corners, vec![(0.0, 0.0), (0.0, 1.0), (1.0, 0.0), (1.0, 1.0)], "orientación {o}");
    }
    assert_eq!(display_quarter_turns(3), -1);
    assert_eq!(display_quarter_turns(4), 1);
    assert_eq!(display_quarter_turns(2), 2);
    assert_eq!(display_quarter_turns(1), 0);
    assert_eq!(oriented_size((390.0, 844.0), 4), (844.0, 390.0));
    assert_eq!(oriented_size((390.0, 844.0), 2), (390.0, 844.0));
}

#[test]
fn el_toque_en_la_barra_de_inicio_sale_del_borde_de_abajo() {
    assert_eq!(touch_edge((0.5, 0.998)), EDGE_BOTTOM);
    assert_eq!(touch_edge((0.5, 0.985)), EDGE_BOTTOM);
    assert_eq!(touch_edge((0.5, 0.98)), 0);
    assert_eq!(touch_edge((0.5, 0.2)), 0);
}

#[test]
fn solo_un_iphone_sin_boton_usa_el_gesto_de_inicio() {
    assert!(has_home_indicator((402.0, 874.0)));
    assert!(has_home_indicator((390.0, 844.0)));
    assert!(!has_home_indicator((375.0, 667.0)), "el iPhone SE tiene botón");
    assert!(!has_home_indicator((1024.0, 1366.0)), "iPad con proporción baja");
    assert!(!has_home_indicator((0.0, 844.0)), "pantalla sin tamaño");
}

#[test]
fn el_gesto_de_inicio_sale_del_borde_y_sube_derecho() {
    let points = home_gesture_points();
    assert_eq!(touch_edge(points[0]), EDGE_BOTTOM);
    assert!(points.last().unwrap().1 < 0.5, "sube más allá del medio");
    assert!(points.windows(2).all(|w| w[1].1 < w[0].1 && w[1].0 == w[0].0));
}

#[test]
fn las_apps_instaladas_salen_de_la_property_list_de_texto() {
    let out = r#"{
    "com.apple.mobilesafari" =     {
        ApplicationType = System;
        CFBundleDisplayName = Safari;
        CFBundleExecutable = MobileSafari;
        CFBundleIdentifier = "com.apple.mobilesafari";
        GroupContainers =         {
            "group.com.apple.safari" = "file:///x/";
            CFBundleIdentifier = "no.es.esta";
        };
        SBAppTags =         (
        );
    };
    "com.empresa.app" =     {
        ApplicationType = User;
        CFBundleExecutable = "Mi App";
        CFBundleIdentifier = "com.empresa.app";
        CFBundleName = "Mi App";
        GroupContainers =         {
        };
    };
}
"#;
    assert_eq!(
        parse_listapps(out),
        vec![
            App { bundle: "com.apple.mobilesafari".into(), name: "Safari".into(), executable: "MobileSafari".into(), user: false },
            App { bundle: "com.empresa.app".into(), name: "Mi App".into(), executable: "Mi App".into(), user: true },
        ]
    );
    assert!(parse_listapps("").is_empty());
}

#[test]
fn el_log_se_filtra_por_app_y_por_errores() {
    assert_eq!(log_args(60, None, false, false), ["--style", "compact", "--last", "60s"]);
    let args = log_args(5, Some(("com.empresa.app", "Mi \"App")), true, true);
    assert_eq!(args[3..6], ["5s", "--info", "--debug"]);
    assert_eq!(
        args.last().unwrap(),
        "(subsystem BEGINSWITH \"com.empresa.app\" OR process == \"Mi App\") AND messageType IN {\"error\", \"fault\"}"
    );
    assert_eq!(log_args(0, Some(("a.b", "")), false, false).last().unwrap(), "subsystem BEGINSWITH \"a.b\"");
}
