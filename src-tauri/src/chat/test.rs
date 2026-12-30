use serde_json::json;

use super::parse::{parse_line, transcript, ChatEvent};
use super::session::{claude_args, user_line, ChatTurn};

const TURN1: &str = include_str!("fixtures/claude_turn1.jsonl");
const TURN2: &str = include_str!("fixtures/claude_turn2.jsonl");
const SESSION: &str = include_str!("fixtures/claude_session.jsonl");

fn all(stream: &str) -> Vec<ChatEvent> {
    stream.lines().flat_map(parse_line).collect()
}

#[test]
fn un_turno_real_trae_init_herramienta_resultado_texto_y_cierre() {
    let events = all(TURN1);

    let init = events.iter().find_map(|e| match e {
        ChatEvent::Init { model, slash_commands, terminal_commands, permission_mode, .. } => {
            Some((model.clone(), slash_commands.clone(), terminal_commands.clone(), permission_mode.clone()))
        }
        _ => None,
    });
    let (model, commands, terminal, mode) = init.expect("init");
    assert_eq!(model.as_deref(), Some("claude-haiku-5-5"));
    assert!(commands.iter().any(|c| c == "compact"));
    assert!(terminal.iter().any(|c| c == "doctor"));
    assert_eq!(mode.as_deref(), Some("default"));

    // La herramienta se anuncia antes de tener su input, y después llega entera.
    let start = events.iter().position(|e| matches!(e, ChatEvent::ToolStart { name, .. } if name == "Bash"));
    let used = events.iter().position(|e| matches!(e, ChatEvent::ToolUse { .. }));
    assert!(start.unwrap() < used.unwrap());
    let ChatEvent::ToolUse { id, input, label, parent, .. } = &events[used.unwrap()] else { unreachable!() };
    assert_eq!(input["command"], "ls");
    assert_eq!(label, "Bash(ls)");
    assert!(parent.is_none());

    // El resultado apunta a la misma herramienta.
    let result = events.iter().find_map(|e| match e {
        ChatEvent::ToolResult { tool_use_id, content, is_error, .. } => Some((tool_use_id, content, is_error)),
        _ => None,
    });
    let (tool_use_id, content, is_error) = result.expect("tool_result");
    assert_eq!(tool_use_id, id);
    assert!(content.contains("a.txt"));
    assert!(!is_error);

    // El texto llega de a pedazos y después entero; los pedazos suman lo mismo.
    let deltas: String = events
        .iter()
        .filter_map(|e| match e {
            ChatEvent::TextDelta { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    let full = events.iter().find_map(|e| match e {
        ChatEvent::Text { text, .. } => Some(text.clone()),
        _ => None,
    });
    assert_eq!(Some(deltas), full);

    // El último después del medidor de contexto, que el cierre trae detrás (con la ventana
    // del modelo: así se sabe que la CLI de verdad la manda).
    assert!(events.contains(&ChatEvent::Context { used: None, window: Some(1_000_000) }));
    match events.iter().rev().find(|e| !matches!(e, ChatEvent::Context { .. })) {
        Some(ChatEvent::Result { ok, cost_usd, tokens_in, tokens_out, .. }) => {
            assert!(ok);
            assert!(cost_usd.unwrap() > 0.0);
            // Con los de caché: el `input_tokens` pelado es casi cero.
            assert!(tokens_in.unwrap() > 1000);
            assert!(tokens_out.is_some());
        }
        other => panic!("el último no es el cierre: {other:?}"),
    }
}

#[test]
fn compactar_con_p_avisa_y_trae_el_resumen() {
    let events = all(TURN2);
    assert!(events.iter().any(|e| matches!(e, ChatEvent::Status { status: Some(s) } if s == "compacting")));
    let compacted = events.iter().position(|e| *e == ChatEvent::Compacted).expect("compact_boundary");
    let summary = events.iter().position(|e| matches!(e, ChatEvent::Summary { .. })).expect("resumen");
    assert!(compacted < summary);
    assert!(events.iter().any(|e| matches!(e, ChatEvent::CommandOutput { text } if text == "Compacted")));
    // El resumen no se confunde con algo que escribió la persona.
    assert!(!events.iter().any(|e| matches!(e, ChatEvent::User { .. })));
}

#[test]
fn el_historial_trae_la_conversacion_entera_sin_lo_que_inyecta_la_cli() {
    // El medidor de contexto va aparte (tiene su test): acá se mira la conversación.
    let events: Vec<ChatEvent> =
        transcript(SESSION).into_iter().filter(|e| !matches!(e, ChatEvent::Context { .. })).collect();
    assert!(transcript(SESSION).iter().any(|e| matches!(e, ChatEvent::Context { used: Some(_), .. })));
    let kinds: Vec<&str> = events
        .iter()
        .map(|e| match e {
            ChatEvent::User { .. } => "user",
            ChatEvent::ToolUse { .. } => "tool",
            ChatEvent::ToolResult { .. } => "result",
            ChatEvent::Text { .. } => "text",
            ChatEvent::Compacted => "compacted",
            ChatEvent::Summary { .. } => "summary",
            ChatEvent::Command { .. } => "command",
            ChatEvent::CommandOutput { .. } => "output",
            _ => "other",
        })
        .collect();
    assert_eq!(kinds, ["user", "tool", "result", "text", "compacted", "summary", "command", "output"]);
    assert!(matches!(&events[0], ChatEvent::User { text, images: 0 } if text.starts_with("Run `ls`")));
    assert!(matches!(&events[6], ChatEvent::Command { name, args } if name == "compact" && args.is_empty()));
}

#[test]
fn thinking_imagenes_subagentes_y_errores() {
    let line = json!({"type":"assistant","parent_tool_use_id":"toolu_task","message":{"content":[
        {"type":"thinking","thinking":"veamos"},
        {"type":"text","text":"   "},
        {"type":"tool_use","id":"t2","name":"Read","input":{"file_path":"/a/b/c.rs"}}
    ]}});
    let events = parse_line(&line.to_string());
    assert_eq!(events.len(), 2, "el texto vacío no se dibuja");
    assert!(matches!(&events[0], ChatEvent::Thinking { text, parent: Some(p) } if text == "veamos" && p == "toolu_task"));
    assert!(matches!(&events[1], ChatEvent::ToolUse { label, .. } if label == "Read(b/c.rs)"));

    let user = json!({"type":"user","message":{"content":[
        {"type":"text","text":"mirá esto"},
        {"type":"image","source":{"type":"base64","media_type":"image/png","data":"AAAA"}}
    ]}});
    assert_eq!(parse_line(&user.to_string()), vec![ChatEvent::User { text: "mirá esto".into(), images: 1 }]);

    let big = "x".repeat(super::parse::MAX_RESULT_CHARS + 10);
    let result = json!({"type":"user","message":{"content":[
        {"type":"tool_result","tool_use_id":"t2","is_error":true,"content":[{"type":"text","text":big}]}
    ]}});
    match &parse_line(&result.to_string())[0] {
        ChatEvent::ToolResult { is_error, truncated, content, .. } => {
            assert!(*is_error && *truncated);
            assert_eq!(content.chars().count(), super::parse::MAX_RESULT_CHARS);
        }
        other => panic!("{other:?}"),
    }

    let failed = json!({"type":"result","subtype":"error_max_turns","is_error":true});
    assert!(matches!(&parse_line(&failed.to_string())[0],
        ChatEvent::Result { ok: false, error: Some(e), .. } if e == "error_max_turns"));

    let meta = json!({"type":"user","isMeta":true,"message":{"content":"<local-command-caveat>x</local-command-caveat>"}});
    assert!(parse_line(&meta.to_string()).is_empty());
    assert!(parse_line("no es json").is_empty());
}

fn turn(resume: bool) -> ChatTurn {
    ChatTurn {
        tab_id: "tab-1".into(),
        agent_id: None,
        cwd: "/p".into(),
        session_id: "s-1".into(),
        resume,
        model: Some("sonnet".into()),
        effort: Some("high".into()),
        permission_mode: Some("acceptEdits".into()),
        side: false,
        content: vec![json!({"type":"text","text":"hola"})],
        env: Default::default(),
        prelaunch: Vec::new(),
    }
}

#[test]
fn los_flags_del_turno() {
    let allowed = vec!["mcp__controlcode__browser_click".to_string()];
    let args = claude_args(&turn(true), Some(("/cfg.json", &allowed)));
    let has = |pair: [&str; 2]| args.windows(2).any(|w| w[0] == pair[0] && w[1] == pair[1]);
    assert!(has(["--resume", "s-1"]));
    assert!(has(["--model", "sonnet"]));
    assert!(has(["--permission-mode", "acceptEdits"]));
    assert!(has(["--effort", "high"]));
    assert!(has(["--permission-prompt-tool", "mcp__controlcode__approve_tool_use"]));
    assert!(has(["--permission-prompts", "host"]));
    assert!(has(["--allowedTools", "mcp__controlcode__browser_click"]));
    assert!(args.contains(&"--include-partial-messages".to_string()));

    // Sesión nueva, sin MCP, y un modo que no existe: no se le pasa a la CLI.
    let mut fresh = turn(false);
    fresh.permission_mode = Some("yolo".into());
    fresh.model = None;
    let args = claude_args(&fresh, None);
    let has = |pair: [&str; 2]| args.windows(2).any(|w| w[0] == pair[0] && w[1] == pair[1]);
    assert!(has(["--session-id", "s-1"]));
    assert!(has(["--permission-mode", "default"]));
    assert!(has(["--permission-prompts", "none"]));
    assert!(!args.contains(&"--model".to_string()));

    // Un esfuerzo que no existe tampoco viaja: la CLI lo rechazaría y el turno entero se
    // caería por un selector mal guardado.
    let mut raro = turn(true);
    raro.effort = Some("ultra".into());
    assert!(!claude_args(&raro, None).contains(&"--effort".to_string()));
}

/// Una pregunta al margen corre sobre una copia de la conversación y sin poder escribir:
/// eso es lo que la hace "al margen" y no otro turno más.
#[test]
fn una_pregunta_al_margen_forkea_y_no_escribe() {
    let mut aparte = turn(true);
    aparte.side = true;
    aparte.permission_mode = Some("bypassPermissions".into());
    let args = claude_args(&aparte, None);
    let has = |pair: [&str; 2]| args.windows(2).any(|w| w[0] == pair[0] && w[1] == pair[1]);
    assert!(args.contains(&"--fork-session".to_string()), "no toca la conversación");
    assert!(has(["--resume", "s-1"]), "pero la ve entera");
    assert!(has(["--permission-mode", "plan"]), "el modo que pidió la tab no la deja escribir");
}

#[test]
fn el_mensaje_por_stdin() {
    let line = user_line(&[json!({"type":"text","text":"hola"})]);
    let v: serde_json::Value = serde_json::from_str(&line).unwrap();
    assert_eq!(v["type"], "user");
    assert_eq!(v["message"]["role"], "user");
    assert_eq!(v["message"]["content"][0]["text"], "hola");
    assert!(!line.contains('\n'));
}

/// Un turno de punta a punta con un proceso falso que imita el stream: lo que escribe por
/// stdout llega como eventos, y al terminar avisa con el código.
#[cfg(unix)]
#[test]
fn un_turno_con_un_proceso_falso_emite_y_termina() {
    use std::sync::{Arc, Mutex};
    use tauri::Listener;

    let app = tauri::test::mock_app();
    let seen: Arc<Mutex<Vec<serde_json::Value>>> = Arc::default();
    let sink = seen.clone();
    app.listen(super::session::event_name("tab-fake"), move |e| {
        sink.lock().unwrap().push(serde_json::from_str(e.payload()).unwrap());
    });

    let dir = std::env::temp_dir().join(format!("cc-chat-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let script = dir.join("fake.sh");
    // Lee el mensaje (como `-p`), lo devuelve como texto del asistente y cierra.
    std::fs::write(
        &script,
        "read line\n\
         echo '{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"eco\"}]}}'\n\
         echo \"$line\" >&2\n\
         echo '{\"type\":\"result\",\"is_error\":false,\"total_cost_usd\":0.01}'\n",
    )
    .unwrap();

    let mut t = turn(true);
    t.tab_id = "tab-fake".into();
    t.cwd = dir.to_string_lossy().into_owned();
    tauri::async_runtime::block_on(async {
        super::session::start(app.handle(), t.clone(), "sh".into(), vec![script.to_string_lossy().into_owned()], super::dialect::Harness::Claude, Default::default())
            .unwrap();
        // Un segundo mensaje mientras corre el primero no lanza otro proceso.
        assert!(super::session::start(app.handle(), t, "sh".into(), vec![], super::dialect::Harness::Claude, Default::default()).is_err());
        for _ in 0..100 {
            if !super::session::is_running("tab-fake") {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    });

    let seen = seen.lock().unwrap();
    // En cuántas tandas llegan depende del tiempo entre líneas (con la máquina cargada
    // pueden ser dos): lo que importa es qué llegó, en orden, y que el cierre va último.
    let (ended, batches) = seen.split_last().expect("algo llegó");
    assert!(batches.iter().all(|v| v["type"] == "events"));
    let events: Vec<&serde_json::Value> = batches.iter().flat_map(|b| b["events"].as_array().unwrap()).collect();
    assert_eq!(events[0]["kind"], "text");
    assert_eq!(events[0]["text"], "eco");
    assert_eq!(events[1]["costUsd"], 0.01);
    assert_eq!(ended["type"], "ended");
    assert_eq!(ended["code"], 0);
    assert_eq!(ended["stopped"], false);
    // stdin recibió la línea del mensaje.
    assert!(ended["stderr"].as_str().unwrap().contains("\"text\":\"hola\""));
}

#[cfg(unix)]
#[test]
fn parar_un_turno_lo_mata_y_lo_marca() {
    use std::sync::{Arc, Mutex};
    use tauri::Listener;

    let app = tauri::test::mock_app();
    let seen: Arc<Mutex<Vec<serde_json::Value>>> = Arc::default();
    let sink = seen.clone();
    app.listen(super::session::event_name("tab-stop"), move |e| {
        sink.lock().unwrap().push(serde_json::from_str(e.payload()).unwrap());
    });
    let mut t = turn(true);
    t.tab_id = "tab-stop".into();
    t.cwd = std::env::temp_dir().to_string_lossy().into_owned();
    tauri::async_runtime::block_on(async {
        super::session::start(app.handle(), t, "sleep".into(), vec!["30".into()], super::dialect::Harness::Claude, Default::default()).unwrap();
        assert!(super::session::is_running("tab-stop"));
        assert!(super::session::stop("tab-stop", false));
        for _ in 0..100 {
            if !seen.lock().unwrap().is_empty() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        }
    });
    let seen = seen.lock().unwrap();
    assert_eq!(seen[0]["type"], "ended");
    assert_eq!(seen[0]["stopped"], true);
    assert!(!super::session::is_running("tab-stop"));
}

/// Con pasos previos, el turno corre en un shell que los ejecuta y termina en el programa,
/// con los argumentos intactos aunque tengan espacios o comillas.
#[cfg(unix)]
#[test]
fn los_pasos_previos_preparan_el_entorno_y_los_argumentos_llegan_enteros() {
    use super::launch::{command_for, quote};

    assert_eq!(quote("--model"), "--model");
    assert_eq!(quote("a b"), "'a b'");
    assert_eq!(quote("it's"), r"'it'\''s'");

    let args = vec!["-c".to_string(), "printf '%s|%s' \"$CC_PRE\" \"$0\"".to_string(), "con espacio 'y' comillas".to_string()];
    let out = tauri::async_runtime::block_on(async {
        command_for("sh".as_ref(), &args, &["export CC_PRE=listo".to_string()]).output().await.unwrap()
    });
    assert_eq!(String::from_utf8_lossy(&out.stdout), "listo|con espacio 'y' comillas");
}


/// Lo gastado mientras el turno corre, para el reloj de "trabajando". Las líneas son las de
/// una corrida real con `--include-partial-messages` (2.1.293, haiku).
#[test]
fn el_stream_dice_cuanto_lleva_gastado() {
    let start = json!({"type":"stream_event","event":{"type":"message_start","message":{
        "model":"claude-haiku-5-5","role":"assistant","content":[],
        "usage":{"input_tokens":2,"cache_creation_input_tokens":11878,"cache_read_input_tokens":10481}}}});
    // La entrada es TODO el contexto que viajó: lo nuevo más lo que salió de la caché, que
    // en una conversación larga es casi todo. Contar solo `input_tokens` daría 2.
    assert!(matches!(&parse_line(&start.to_string())[0],
        ChatEvent::Usage { input_tokens: Some(22361), .. }));

    let delta = json!({"type":"stream_event","event":{"type":"message_delta",
        "delta":{"stop_reason":"end_turn"},
        "usage":{"input_tokens":2,"cache_read_input_tokens":10481,"output_tokens":49}}});
    assert!(matches!(&parse_line(&delta.to_string())[0],
        ChatEvent::Usage { input_tokens: None, output_tokens: Some(49) }));

    // Un `message_start` sin uso no inventa un cero.
    let vacio = json!({"type":"stream_event","event":{"type":"message_start","message":{"role":"assistant"}}});
    assert!(parse_line(&vacio.to_string()).is_empty());
}


/// Las capas de configuración de la TUI: lo del proyecto pisa lo del usuario, y lo local
/// pisa a los dos. Es con lo que el chat dice "va a arrancar con esto".
#[test]
fn los_valores_de_fabrica_salen_de_settings_json() {
    use super::commands::merge_defaults;
    let usuario = json!({"model": "opus", "effortLevel": "xhigh", "hooks": {}});
    let proyecto = json!({"effortLevel": "medium"});
    let local = json!({"ultracode": true});

    let solo_usuario = merge_defaults(&[usuario.clone()]);
    assert_eq!(solo_usuario.model.as_deref(), Some("opus"));
    assert_eq!(solo_usuario.effort.as_deref(), Some("xhigh"));
    assert!(!solo_usuario.ultracode);

    let todo = merge_defaults(&[usuario, proyecto, local]);
    assert_eq!(todo.effort.as_deref(), Some("medium"), "la del proyecto manda");
    assert_eq!(todo.model.as_deref(), Some("opus"), "lo que la capa no dice, no lo borra");
    assert!(todo.ultracode);

    // Un settings sin nada de esto no inventa valores.
    assert_eq!(merge_defaults(&[json!({"permissions": {}})]), super::commands::ChatDefaults::default());
}

/// El modelo y el esfuerzo con que viene una sesión, de su `.jsonl` real: la última
/// respuesta manda. Un `/model` o `/effort` mandado con `-p` vale solo para ese proceso (la
/// CLI lo dice: "for this session only"), y la respuesta siguiente lo confirma.
#[test]
fn el_modelo_y_el_esfuerzo_de_la_sesion_salen_de_su_ultima_respuesta() {
    use super::parse::{session_settings, SessionSettings};
    let content = include_str!("fixtures/claude_model_session.jsonl");
    let s = session_settings(content);
    assert_eq!(s, SessionSettings { model: Some("claude-sonnet-5-5".into()), effort: Some("medium".into()) });

    // Cortado en la respuesta que corrió con `--model sonnet --effort high`.
    let upto: Vec<&str> = content.lines().take(6).collect();
    let s = session_settings(&upto.join("\n"));
    assert_eq!(s.model.as_deref(), Some("claude-sonnet-5-5"));
    assert_eq!(s.effort.as_deref(), Some("high"));

    assert_eq!(session_settings(""), SessionSettings::default());
}

/// En la TUI, `/model` y `/effort` sin argumentos abren un selector, y lo elegido sale en la
/// salida del comando. Valen para lo que sigue aunque todavía no haya respuestas con ellos.
#[test]
fn un_model_o_effort_de_la_tui_cuenta_aunque_no_haya_respondido_todavia() {
    use super::parse::session_settings;
    let user = |text: &str| json!({"type":"user","message":{"role":"user","content":text}}).to_string();
    let answer = json!({"type":"assistant","effort":"xhigh","message":{"model":"claude-opus-5-5","content":[{"type":"text","text":"hola"}]}}).to_string();
    let synthetic = json!({"type":"assistant","message":{"model":"<synthetic>","content":[{"type":"text","text":"x"}]}}).to_string();
    let lines = [
        answer.clone(),
        user("<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args></command-args>"),
        user("<local-command-stdout>Set model to Haiku 5.5</local-command-stdout>"),
        synthetic,
        user("<command-name>/effort</command-name>\n<command-args></command-args>"),
        user("<local-command-stdout>Set effort level to low (this session only): Quick</local-command-stdout>"),
    ];
    let s = session_settings(&lines.join("\n"));
    assert_eq!(s.model.as_deref(), Some("haiku"));
    assert_eq!(s.effort.as_deref(), Some("low"));

    // Con argumentos: el nombre tal cual; `default` vuelve al de la configuración.
    let typed = [answer.clone(), user("<command-name>/model</command-name><command-args>claude-opus-4-1</command-args>")];
    assert_eq!(session_settings(&typed.join("\n")).model.as_deref(), Some("claude-opus-4-1"));
    let back = [answer.clone(), user("<command-name>/model</command-name><command-args>default</command-args>")];
    assert_eq!(session_settings(&back.join("\n")).model, None);
    // Un nivel que no existe no pisa el que había.
    let bad = [answer, user("<command-name>/effort</command-name><command-args>turbo</command-args>")];
    assert_eq!(session_settings(&bad.join("\n")).effort.as_deref(), Some("xhigh"));
}

/// Una pregunta al margen corre en una copia, en modo plan y sin nada que espere a una
/// persona: sin eso el modelo preguntaba (`AskUserQuestion`) y la tarjeta quedaba colgada.
#[test]
fn una_pregunta_al_margen_no_puede_preguntar_ni_planificar() {
    let mut t = turn(true);
    t.side = true;
    let args = claude_args(&t, None);
    let has = |pair: [&str; 2]| args.windows(2).any(|w| w[0] == pair[0] && w[1] == pair[1]);
    assert!(args.contains(&"--fork-session".to_string()));
    assert!(has(["--permission-mode", "plan"]));
    assert!(has(["--disallowedTools", "AskUserQuestion,ExitPlanMode,EnterPlanMode"]));
    assert!(args.iter().any(|a| a == "--append-system-prompt"));

    // El turno normal no lleva nada de eso.
    let args = claude_args(&turn(true), None);
    assert!(!args.iter().any(|a| a == "--disallowedTools" || a == "--fork-session"));
}

/// El catálogo del selector de `/model`, tal como lo deja el bundle de la CLI: con nombre y
/// versión, y sin los retirados.
#[test]
fn el_catalogo_de_modelos_sale_del_binario_con_su_version() {
    use super::models::{scan_catalog, used_in, ModelInfo};
    let bundle = b"xx{id:\"claude-opus-5-5\",name:\"Opus 5.5\",short_name:\"Opus\",section:\"main\",cap..}\0\
{id:\"claude-opus-4-5-20251101\",name:\"Opus 4.5\",short_name:\"Opus\",section:\"deprecated\"}\
{id:\"claude-haiku-4-5-20251001\",name:\"Haiku 4.5\",short_name:\"Haiku\",section:\"main\"}\
{id:\"claude-opus-5-5\",name:\"Opus 5.5\",short_name:\"Opus\",section:\"main\"}";
    assert_eq!(
        scan_catalog(&bundle[..]),
        vec![
            ModelInfo { id: "claude-opus-5-5".into(), name: Some("Opus 5.5".into()) },
            ModelInfo { id: "claude-haiku-4-5-20251001".into(), name: Some("Haiku 4.5".into()) },
        ]
    );

    // Lo que usaron las sesiones, de su `.jsonl` (el fixture real), sin `<synthetic>`.
    let used = used_in(include_str!("fixtures/claude_model_session.jsonl"));
    assert_eq!(used, ["claude-haiku-5-5", "claude-sonnet-5-5"]);
}

/// El diff que hizo la CLI viaja con el resultado de la herramienta, del stream
/// (`tool_use_result`) y del historial (`toolUseResult`), para que el chat pinte solo lo que
/// cambió (issue #23).
#[test]
fn el_resultado_de_una_edicion_trae_el_diff_de_la_cli() {
    use super::parse::PatchHunk;
    let block = json!([{"type":"tool_result","tool_use_id":"t1","content":"ok"}]);
    let patch = json!([{"oldStart":7,"oldLines":2,"newStart":7,"newLines":2,"lines":[" igual","-sale","+entra"]}]);
    let expected = Some(vec![PatchHunk {
        old_start: 7,
        new_start: 7,
        lines: vec![" igual".into(), "-sale".into(), "+entra".into()],
    }]);

    for key in ["tool_use_result", "toolUseResult"] {
        let line = json!({"type":"user","message":{"content":block}, key: {"structuredPatch": patch}});
        match &parse_line(&line.to_string())[0] {
            ChatEvent::ToolResult { patch, .. } => assert_eq!(patch, &expected, "{key}"),
            other => panic!("{other:?}"),
        }
    }

    // Un Bash no trae diff.
    let bash = json!({"type":"user","message":{"content":block},"tool_use_result":{"stdout":"x"}});
    assert!(matches!(&parse_line(&bash.to_string())[0], ChatEvent::ToolResult { patch: None, .. }));

    // Un Write enorme no viaja entero.
    let huge: Vec<String> = (0..super::parse::MAX_PATCH_LINES + 50).map(|i| format!("+{i}")).collect();
    let line = json!({"type":"user","message":{"content":block},
        "toolUseResult":{"structuredPatch":[{"oldStart":1,"newStart":1,"lines":huge}]}});
    match &parse_line(&line.to_string())[0] {
        ChatEvent::ToolResult { patch: Some(p), .. } => assert_eq!(p[0].lines.len(), super::parse::MAX_PATCH_LINES),
        other => panic!("{other:?}"),
    }
}

/// Los pedacitos de texto que llegan en la misma tanda se pegan: el chat dibuja lo mismo con
/// muchas menos operaciones. Los de otro origen (un subagente) o de otro tipo no se mezclan.
#[test]
fn los_pedacitos_de_texto_de_una_tanda_se_pegan() {
    use super::session::push_merged;
    let delta = |t: &str, p: Option<&str>| ChatEvent::TextDelta { text: t.into(), parent: p.map(str::to_string) };
    let mut batch = Vec::new();
    push_merged(&mut batch, vec![delta("Ho", None), delta("la", None)]);
    push_merged(&mut batch, vec![delta(" mundo", None), delta("sub", Some("task"))]);
    push_merged(&mut batch, vec![ChatEvent::Usage { input_tokens: Some(10), output_tokens: Some(1) }]);
    push_merged(&mut batch, vec![ChatEvent::Usage { input_tokens: None, output_tokens: Some(5) }]);
    push_merged(&mut batch, vec![delta("!", None)]);
    assert_eq!(
        batch,
        vec![
            delta("Hola mundo", None),
            delta("sub", Some("task")),
            ChatEvent::Usage { input_tokens: Some(10), output_tokens: Some(5) },
            delta("!", None),
        ]
    );
}

/// Un proceso que escribe muchas líneas seguidas manda pocas tandas, y lo que queda al
/// final sale aunque no llegue nada más.
#[cfg(unix)]
#[test]
fn muchas_lineas_seguidas_salen_en_pocas_tandas() {
    use std::sync::{Arc, Mutex};
    use tauri::Listener;

    let app = tauri::test::mock_app();
    let seen: Arc<Mutex<Vec<serde_json::Value>>> = Arc::default();
    let sink = seen.clone();
    app.listen(super::session::event_name("tab-burst"), move |e| {
        sink.lock().unwrap().push(serde_json::from_str(e.payload()).unwrap());
    });
    let dir = std::env::temp_dir().join(format!("cc-chat-burst-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let script = dir.join("burst.sh");
    std::fs::write(
        &script,
        "read line\n\
         i=0; while [ $i -lt 200 ]; do echo '{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"a\"}}}'; i=$((i+1)); done\n",
    )
    .unwrap();
    let mut t = turn(true);
    t.tab_id = "tab-burst".into();
    t.cwd = dir.to_string_lossy().into_owned();
    tauri::async_runtime::block_on(async {
        super::session::start(app.handle(), t, "sh".into(), vec![script.to_string_lossy().into_owned()], super::dialect::Harness::Claude, Default::default()).unwrap();
        for _ in 0..200 {
            if !super::session::is_running("tab-burst") {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    });
    let seen = seen.lock().unwrap();
    let batches: Vec<&serde_json::Value> = seen.iter().filter(|v| v["type"] == "events").collect();
    let text: String = batches
        .iter()
        .flat_map(|b| b["events"].as_array().unwrap())
        .map(|e| e["text"].as_str().unwrap())
        .collect();
    assert_eq!(text, "a".repeat(200), "no se pierde nada");
    assert!(batches.len() < 20, "200 líneas no pueden ser 200 redibujados: fueron {}", batches.len());
}

/// La respuesta real de `initialize` (Claude Code 2.1.347, recortada y sin la cuenta).
const INITIALIZE: &str = include_str!("fixtures/claude_initialize.jsonl");

/// Los comandos salen de la CLI, con descripción, argumentos y alias: así el menú de `/`
/// tiene lo mismo que la TUI y los nuevos aparecen sin tocar la app.
#[test]
fn los_comandos_salen_de_la_respuesta_a_initialize() {
    let commands = super::parse::initialize_commands(INITIALIZE.trim()).expect("es la respuesta");
    let names: Vec<&str> = commands.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["compact", "clear", "usage", "code-review", "context", "docx"], "sin los internos __…");

    let compact = &commands[0];
    assert_eq!(compact.description, "Free up context by summarizing the conversation so far");
    assert_eq!(compact.argument_hint, "<optional custom summarization instructions>");
    assert!(compact.builtin);
    assert_eq!(commands[1].aliases, ["reset", "new"]);
    // La corta del menú, no el párrafo entero.
    assert_eq!(commands[3].description, "Review the current diff or a PR for bugs");
    assert!(!commands[5].builtin, "docx es una skill");
}

#[test]
fn otra_linea_no_es_la_lista_de_comandos() {
    use super::parse::initialize_commands;
    assert!(initialize_commands(r#"{"type":"system","subtype":"init"}"#).is_none());
    assert!(initialize_commands(r#"{"type":"control_response","response":{"request_id":"otro","response":{"commands":[]}}}"#).is_none());
    assert!(initialize_commands("no es json").is_none());
    let line = super::parse::initialize_line();
    assert!(line.contains(r#""subtype":"initialize""#) && line.contains(super::parse::INITIALIZE_ID));
}

/// El medidor de contexto: lo usado sale de cada mensaje del hilo principal (caché
/// incluida), la ventana del cierre del turno.
#[test]
fn el_contexto_sale_del_uso_del_mensaje_y_la_ventana_del_cierre() {
    use super::parse::{parse_line, ChatEvent};
    let msg = r#"{"type":"assistant","message":{"content":[{"type":"text","text":"hola"}],
        "usage":{"input_tokens":10,"cache_creation_input_tokens":200,"cache_read_input_tokens":20000,"output_tokens":5}}}"#;
    let events = parse_line(&msg.replace('\n', ""));
    assert!(events.contains(&ChatEvent::Context { used: Some(20_215), window: None }), "{events:?}");

    // Un subagente tiene su propio contexto: no mueve el medidor.
    let sub = r#"{"type":"assistant","parent_tool_use_id":"t1","message":{"content":[{"type":"text","text":"x"}],"usage":{"input_tokens":99}}}"#;
    assert!(!parse_line(sub).iter().any(|e| matches!(e, ChatEvent::Context { .. })));

    // La salida de un comando local viene en cero: no es contexto.
    let synthetic = r#"{"type":"assistant","message":{"content":[{"type":"text","text":"x"}],"usage":{"input_tokens":0,"output_tokens":0}}}"#;
    assert!(!parse_line(synthetic).iter().any(|e| matches!(e, ChatEvent::Context { .. })));

    let result = r#"{"type":"result","subtype":"success","is_error":false,"modelUsage":{
        "claude-haiku-5-5":{"contextWindow":200000},"claude-opus-5-5":{"contextWindow":1000000}}}"#;
    let events = parse_line(&result.replace('\n', ""));
    assert!(events.contains(&ChatEvent::Context { used: None, window: Some(1_000_000) }), "{events:?}");
}

// ── Las otras CLIs ──────────────────────────────────────────────

fn run_dialect(harness: super::dialect::Harness, lines: &str, code: Option<i32>) -> Vec<ChatEvent> {
    let mut d = harness.dialect(Some("m".into()));
    let mut out: Vec<ChatEvent> = lines.lines().flat_map(|l| d.line(l)).collect();
    out.extend(d.finish(code));
    out
}

#[test]
fn un_turno_real_de_opencode_se_dibuja_como_uno_de_claude() {
    use super::dialect::Harness;
    let events = run_dialect(Harness::OpenCode, include_str!("fixtures/opencode_turn.jsonl"), Some(0));
    // La sesión, una sola vez, con el id que inventó OpenCode.
    let inits: Vec<_> = events.iter().filter(|e| matches!(e, ChatEvent::Init { .. })).collect();
    assert_eq!(inits.len(), 1);
    assert!(matches!(inits[0], ChatEvent::Init { session_id: Some(id), .. } if id.starts_with("ses_")));
    // La herramienta con el nombre de Claude Code y su error.
    let tool = events.iter().find_map(|e| match e {
        ChatEvent::ToolUse { id, name, .. } => Some((id.clone(), name.clone())),
        _ => None,
    });
    let (id, name) = tool.expect("una herramienta");
    assert_eq!(name, "Bash");
    assert!(events.iter().any(|e| matches!(e, ChatEvent::ToolResult { tool_use_id, is_error: true, .. } if *tool_use_id == id)));
    assert!(events.iter().any(|e| matches!(e, ChatEvent::Text { .. })));
    // El cierre lo arma el adaptador: OpenCode no manda uno.
    match events.last() {
        Some(ChatEvent::Result { ok: true, tokens_in: Some(i), tokens_out: Some(o), .. }) => {
            assert_eq!((*i, *o), (8192, 87));
        }
        other => panic!("sin cierre: {other:?}"),
    }
}

#[test]
fn codex_trae_comandos_ediciones_y_tareas() {
    use super::dialect::Harness;
    let lines = r#"{"type":"thread.started","thread_id":"0199a213-81c0-7800-8aa1-bbab2a035a53"}
{"type":"turn.started"}
{"type":"item.completed","item":{"id":"item_0","type":"reasoning","text":"Mirando el repo"}}
{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"bash -lc ls","status":"in_progress"}}
{"type":"item.completed","item":{"id":"item_1","type":"command_execution","command":"bash -lc ls","aggregated_output":"docs\nsdk\n","exit_code":0,"status":"completed"}}
{"type":"item.completed","item":{"id":"item_2","type":"file_change","changes":[{"path":"src/a.rs","kind":"update"}],"status":"completed"}}
{"type":"item.started","item":{"id":"item_3","type":"todo_list","items":[{"text":"Leer","completed":true},{"text":"Arreglar","completed":false}]}}
{"type":"item.completed","item":{"id":"item_4","type":"agent_message","text":"Listo."}}
{"type":"turn.completed","usage":{"input_tokens":24763,"cached_input_tokens":24448,"output_tokens":122}}"#;
    let events = run_dialect(Harness::Codex, lines, Some(0));
    assert!(matches!(&events[0], ChatEvent::Init { session_id: Some(id), .. } if id.starts_with("0199a213")));
    let uses: Vec<&str> = events
        .iter()
        .filter_map(|e| match e {
            ChatEvent::ToolUse { name, .. } => Some(name.as_str()),
            _ => None,
        })
        .collect();
    // El comando se ve una vez aunque llegue al empezar y al terminar.
    assert_eq!(uses, ["Bash", "ApplyPatch", "TodoWrite"]);
    assert!(events.iter().any(|e| matches!(e, ChatEvent::ToolResult { content, is_error: false, .. } if content == "docs\nsdk\n")));
    let todos = events.iter().find_map(|e| match e {
        ChatEvent::ToolUse { name, input, .. } if name == "TodoWrite" => Some(input.clone()),
        _ => None,
    });
    assert_eq!(todos.unwrap()["todos"][0]["status"], "completed");
    assert!(events.iter().any(|e| matches!(e, ChatEvent::Thinking { .. })));
    assert!(matches!(events.last(), Some(ChatEvent::Result { ok: true, tokens_in: Some(24763), .. })));
}

#[test]
fn un_turno_fallido_de_codex_dice_por_que() {
    use super::dialect::Harness;
    let lines = r#"{"type":"thread.started","thread_id":"t1"}
{"type":"turn.failed","error":{"message":"stream disconnected"}}"#;
    let events = run_dialect(Harness::Codex, lines, Some(1));
    assert!(matches!(events.last(), Some(ChatEvent::Result { ok: false, error: Some(e), .. }) if e == "stream disconnected"));
    // Sin nada que decir, el cierre lo deja al stderr del proceso.
    assert!(run_dialect(Harness::Codex, r#"{"type":"turn.started"}"#, Some(1)).is_empty());
}

#[test]
fn gemini_escribe_de_a_pedazos_y_cierra_con_sus_tokens() {
    use super::dialect::Harness;
    let lines = r#"{"type":"init","timestamp":"t","session_id":"s-gem","model":"gemini-2.5-pro"}
{"type":"message","role":"user","content":"hola"}
{"type":"message","role":"assistant","content":"Voy a ","delta":true}
{"type":"message","role":"assistant","content":"leerlo.","delta":true}
{"type":"tool_use","tool_name":"read_file","tool_id":"r1","parameters":{"file_path":"a.txt"}}
{"type":"tool_result","tool_id":"r1","status":"success","output":"uno"}
{"type":"tool_use","tool_name":"replace","tool_id":"r2","parameters":{"file_path":"a.txt","old_string":"uno","new_string":"dos"}}
{"type":"tool_result","tool_id":"r2","status":"error","error":{"type":"x","message":"no existe"}}
{"type":"result","status":"success","stats":{"input_tokens":100,"output_tokens":20,"duration_ms":5}}"#;
    let events = run_dialect(Harness::Gemini, lines, Some(0));
    assert!(matches!(&events[0], ChatEvent::Init { session_id: Some(id), model: Some(m), .. } if id == "s-gem" && m == "gemini-2.5-pro"));
    assert!(events.iter().any(|e| matches!(e, ChatEvent::TextDelta { .. })));
    assert!(events.iter().any(|e| matches!(e, ChatEvent::Text { text, .. } if text == "Voy a leerlo.")));
    let edit = events.iter().find_map(|e| match e {
        ChatEvent::ToolUse { name, input, .. } if name == "Edit" => Some(input.clone()),
        _ => None,
    });
    assert_eq!(edit.unwrap()["new_string"], "dos");
    assert!(events.iter().any(|e| matches!(e, ChatEvent::ToolResult { tool_use_id, is_error: true, content, .. } if tool_use_id == "r2" && content == "no existe")));
    // Un solo cierre: el de `result`, no otro al salir.
    assert_eq!(events.iter().filter(|e| matches!(e, ChatEvent::Result { .. })).count(), 1);
}

#[test]
fn kimi_trae_mensajes_de_chat_y_la_sesion_al_final() {
    use super::dialect::Harness;
    let lines = r#"{"role":"assistant","content":"Miro el directorio.","tool_calls":[{"type":"function","id":"tc_1","function":{"name":"Bash","arguments":"{\"command\":\"ls\"}"}}]}
{"role":"tool","tool_call_id":"tc_1","content":"file1.py\nfile2.py"}
{"role":"assistant","content":"Hay dos archivos."}
{"type":"session.resume_hint","session_id":"kimi-123"}"#;
    let events = run_dialect(Harness::Kimi, lines, Some(0));
    assert!(events.iter().any(|e| matches!(e, ChatEvent::ToolUse { id, name, .. } if id == "tc_1" && name == "Bash")));
    assert!(events.iter().any(|e| matches!(e, ChatEvent::ToolResult { tool_use_id, content, .. } if tool_use_id == "tc_1" && content.contains("file2"))));
    assert!(events.iter().any(|e| matches!(e, ChatEvent::Init { session_id: Some(id), .. } if id == "kimi-123")));
    assert!(matches!(events.last(), Some(ChatEvent::Result { ok: true, .. })));
}

#[test]
fn cada_cli_recibe_el_modo_y_la_sesion_a_su_manera() {
    use super::dialect::{args, Harness, Message};
    let msg = Message { text: "-hola".into(), images: vec![] };
    let mut t = turn(true);
    t.permission_mode = Some("plan".into());
    t.model = Some("p/m".into());

    let oc = args(Harness::OpenCode, &t, &msg, &[]);
    assert_eq!(&oc[..4], ["run", "--format", "json", "--thinking"]);
    assert!(oc.windows(2).any(|w| w == ["--session", "s-1"]));
    assert!(oc.windows(2).any(|w| w == ["--agent", "plan"]));
    // El pedido va después de `--`: uno que empieza con guion no es una flag.
    assert_eq!(&oc[oc.len() - 2..], ["--", "-hola"]);

    let cx = args(Harness::Codex, &t, &msg, &["-c".into(), "mcp=1".into()]);
    assert!(cx.windows(2).any(|w| w == ["--sandbox", "read-only"]));
    // Las flags de `exec` (el MCP incluido) van antes de `resume`.
    let resume = cx.iter().position(|a| a == "resume").unwrap();
    assert!(cx.iter().position(|a| a == "mcp=1").unwrap() < resume);
    assert_eq!(&cx[resume..], ["resume", "s-1", "--", "-hola"]);

    let gm = args(Harness::Gemini, &t, &msg, &[]);
    assert!(gm.windows(2).any(|w| w == ["--approval-mode", "plan"]));
    assert!(gm.windows(2).any(|w| w == ["--resume", "s-1"]));
    assert!(gm.windows(2).any(|w| w == ["--prompt", " -hola"]));

    let new = turn(false);
    let gm = args(Harness::Gemini, &new, &msg, &[]);
    assert!(gm.windows(2).any(|w| w == ["--session-id", "s-1"]));
    // Las que inventan el id no reciben uno al empezar.
    assert!(!args(Harness::OpenCode, &new, &msg, &[]).iter().any(|a| a == "--session"));
    assert!(!args(Harness::Kimi, &new, &msg, &[]).iter().any(|a| a == "--session"));
}

#[test]
fn las_herramientas_de_cada_cli_llevan_los_nombres_de_claude() {
    use super::dialect::chat_tool;
    let (name, input) = chat_tool("edit", &serde_json::json!({"filePath": "a.ts", "oldString": "x", "newString": "y"}));
    assert_eq!(name, "Edit");
    assert_eq!(input, serde_json::json!({"file_path": "a.ts", "old_string": "x", "new_string": "y"}));
    let (name, input) = chat_tool("write_todos", &serde_json::json!({"todos": [{"description": "a", "status": "done"}]}));
    assert_eq!(name, "TodoWrite");
    assert_eq!(input["todos"][0]["content"], "a");
    assert_eq!(input["todos"][0]["status"], "completed");
    // Una que no se conoce queda con su input tal cual.
    let raw = serde_json::json!({"foo": 1});
    assert_eq!(chat_tool("whatever", &raw), ("whatever".to_string(), raw));
}

/// El teléfono sigue una sesión de la consola pidiendo solo lo nuevo; si lo ya leído
/// cambió (se rebobinó), le llega entera otra vez.
#[test]
fn el_transcript_llega_de_a_lo_que_se_agrega() {
    use super::commands::{page_since, TranscriptMark};
    use super::parse::ChatEvent;
    let ev = |t: &str| ChatEvent::User { text: t.into(), images: 0 };
    let mark = |p: &super::commands::TranscriptPage| TranscriptMark { total: p.total, digest: p.digest.clone(), stamp: p.stamp.clone() };

    let first = page_since(vec![ev("a"), ev("b")], "1".into(), None).unwrap();
    assert_eq!((first.from, first.total, first.events.len()), (0, 2, 2));
    assert!(page_since(vec![ev("a"), ev("b")], "2".into(), Some(&mark(&first))).is_none());

    let more = page_since(vec![ev("a"), ev("b"), ev("c")], "3".into(), Some(&mark(&first))).unwrap();
    assert_eq!((more.from, more.events.clone()), (2, vec![ev("c")]));

    let rewound = page_since(vec![ev("a"), ev("x"), ev("y")], "4".into(), Some(&mark(&more))).unwrap();
    assert_eq!((rewound.from, rewound.events.len()), (0, 3));
    let shorter = page_since(vec![ev("a")], "5".into(), Some(&mark(&more))).unwrap();
    assert_eq!((shorter.from, shorter.events.len()), (0, 1));
}
