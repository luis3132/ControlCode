# iOS en Control Code: ver y usar simuladores y iPhone, la persona y los agentes

## Contexto

Es lo mismo que ya se hace con Android (ver [ADB.md](ADB.md)), con los dispositivos de Apple:
**el dispositivo es un lugar compartido.**
- La persona ve la pantalla en vivo en un tab, y la usa con el mouse como dedo y con el teclado.
- Los agentes la usan como lo haría una persona: la leen, tocan, deslizan, escriben, abren apps y leen el log.
- Los toques de un agente se dibujan con su color (`agentPaint`).

Sirve para los **simuladores** del Xcode, sin abrir la app Simulator, y para un **iPhone o iPad físico** por cable o
por Wi-Fi.

**Es solo de macOS.** En Linux y en Windows, y en una Mac sin Xcode, no aparece nada: ni el botón, ni la vista, ni las
tools.

> **Este código todavía no corrió en una Mac.** Se portó en Linux desde ADE-AGS, donde sí está probado, y acá compila y
> pasa sus tests, pero nadie lo vio andar. Qué falta probar y cómo: [al final](#sin-probar).

### De dónde viene

El código que habla con Apple (`simulator/`, `device/` y el helper en Swift) viene de
[ADE-AGS](https://github.com/tonalenar/ADE-AGS), un fork de este proyecto, también con licencia Apache-2.0. Se portó
tal cual en lo que toca APIs privadas, y se adaptó lo que lo une a la app. Los números medidos que cita este documento
son de ellos.

## Requisitos

| Para | Hace falta |
|---|---|
| Que aparezca | macOS con el Xcode instalado (las Command Line Tools solas no traen ni simuladores ni `devicectl`) |
| Simuladores | Un runtime de iOS y al menos un simulador creado en el Xcode |
| Un iPhone o iPad físico | El **Xcode 27** (instala `CoreDevice` y `AVConference` como los usa el helper) y el helper `cc-iphone-mirror` dentro de la app |
| … y en el aparato | Tocar **Confiar** al conectarlo, y activar el **modo de desarrollador** (Ajustes → Privacidad y seguridad) |

El Xcode se busca con `xcode-select -p`, y si ese no sirve, en `/Applications/Xcode.app`.

Abrir la app **no** levanta los servicios de CoreSimulator: solo mira si el Xcode está. Los dispositivos se listan
recién al abrir la vista o cuando un agente usa una tool.

## Arquitectura

```
Agente ─ ios_* (ccode mcp) ─> ios.run (IPC) ─> ios::agent ─> ios::ops ─┬─> simulator::ops ─> CoreSimulator (privado) / simctl
                                   │                                   └─> device::ops ───> helper / devicectl
                                   ├─ emit "ios-agent" → la ventana abre la vista (sin activarla)
                                   └─ emit "ios-touch" → la vista marca el gesto en el color del agente

Persona ─ mouse y teclado ─> NSView por encima del webview ─> HID del simulador o del aparato
        └ IosTab ─ ios_place (dónde va la pantalla) ─> la misma NSView
```

### La pantalla no es parte de la página

En Android la pantalla es un canvas. Acá es una **vista nativa de macOS por encima del webview**: su capa muestra
directo la `IOSurface` donde dibuja el simulador (o el video decodificado del iPhone), sin copiarla. Con la pantalla
quieta no gasta nada, y el mouse y el teclado van de la vista al dispositivo sin pasar por JavaScript.

El precio es que esa vista no sabe nada del DOM. `NativeScreen.tsx` reserva el lugar y en cada cuadro mide
(`place.ts`):
- dónde está ese lugar;
- qué parte se ve, según los paneles que lo recortan;
- qué tiene la app por encima (un menú, un diálogo, un rótulo), para que la vista le deje un **hueco**.

Solo avisa cuando algo cambió. Por lo mismo, los toques de los agentes los dibuja macOS (`marks.rs`), y el cartel de
quién está usando el dispositivo va arriba de la pantalla y no encima.

Cada vez que se abre una pantalla lleva un `id` nuevo: si se cerró antes de que terminara de conectarse, no se muestra.

### El simulador

Es el mismo camino que usa la app Simulator, llamado desde acá.

| Parte | Con qué | Dónde |
|---|---|---|
| Qué simuladores hay | `SimServiceContext` → `SimDeviceSet` → `SimDevice` | `simulator/native/device.rs` |
| Encender y apagar | `bootWithOptions:error:` con `persist: NO`; `shutdownWithError:` | ídem |
| Pantalla | El puerto de IO con un `SimScreen` de tipo LCD, y su `framebufferSurface` | `simulator/native/{screen,view}.rs` |
| Toque, botones y teclado | El servicio `dtuhidd` de adentro de iOS, por XPC | `simulator/native/dtu.rs` |
| Lo mismo, con un Xcode anterior al 27 | Los mensajes Indigo de `SimDeviceLegacyHIDClient` | `simulator/native/{hid,kit}.rs` |
| Girar | Un `GSEvent` a la `PurpleWorkspacePort` | `simulator/native/purple.rs` |
| Apps, URLs, instalar, log | `xcrun simctl` (público) | `simulator/ops.rs` |

Por qué cada cosa es como es. Lo que sigue costó encontrarlo, y conviene leerlo antes de "simplificar" algo:
- **`persist: NO`:** el simulador queda atado al proceso de Control Code y se apaga con él, aunque se caiga. Ninguno
  queda huérfano gastando memoria.
- **`objc_msgSend` a mano** (`native/objc.rs`): los objetos de la pantalla son proxies remotos, que reenvían los
  mensajes. El `msg_send!` de objc2 entra en pánico porque el método no está en la clase. Las firmas se comprobaron en
  el binario del Xcode 27 (con `inspect_macho`).
- **`dtuhidd`:** desde el Xcode 27, iOS descarta los botones y las teclas que llegan por Indigo. Se prueba hasta tres
  veces, y si no contesta se usa el viejo.
- **Los bloques llevan su firma** (`RcBlock::with_encoding`): el servicio los serializa por ella, y sin la firma lanza
  una excepción de Objective-C que Rust no puede atrapar: se cae la app entera.
- **Los cuadros van por una cola propia**, no por el hilo de la interfaz: el servicio espera a que se atienda uno para
  mandar el siguiente.
- **El `seed` de la superficie:** en un 13% de los avisos el cuadro todavía no está escrito. Se vuelve a mirar a los 1,
  1, 2, 4, 8 y 16 ms.

**Arranque liviano** (apagado salvo que se pida): enciende iOS sin widgets, Siri, iCloud, Mapas, Salud y otros
servicios. Con un iPhone 17 e iOS 27.0, a los dos minutos son 106 procesos en vez de 288, y 1% de CPU en vez de 495%.
`launchd_sim` lee al arrancar qué servicios no levantar, de un archivo en la Mac; se le cambia para ese arranque y se
devuelve el original (`simulator/slim.rs`). Viene apagado porque una app que use algo de eso fallaría sin decir por qué.

### El iPhone físico

```
devicectl (público) ─> qué aparatos hay
Control Code ─ spawn ─> cc-iphone-mirror (Swift) ─ CoreDevice + AVConference (privados) ─> el aparato
     │   stdin: touch / button / key / keyframe / stop
     │   stdout: estados y los paquetes de video
     └─ arma los cuadros (RTP, HEVC) ─> VideoToolbox ─> la misma clase de vista que el simulador
```

- **Por qué un helper aparte:** las interfaces de `CoreDevice` son privadas, y solo se conocen por unas
  `.swiftinterface` escritas a mano (`helpers/iphone-mirror/stubs`). Una firma equivocada no da un error: se cae el
  proceso. Si se cae el helper, la app lo ve, dice "Reconectando…" y lo abre de nuevo. Además, así Control Code compila
  donde `CoreDevice` no existe.
- **No se instala nada en el aparato**, ni WebDriverAgent ni otra cosa.
- **Se corta solo:** a los 15 s de que nadie mire (ni un agente lo use), al cerrar la vista y al cerrar la app. El
  helper corta el video en el aparato cuando se cierra su entrada, así que alcanza incluso si la app se cae.
- **Con una pérdida de paquetes** se deja la última imagen buena y se pide un cuadro entero.
- **`stopMediaStream`, `.uuid` y otros detalles** del protocolo están comentados en `Sources/main.swift`.

### Si falta una clase o un símbolo

Lo privado de Apple cambia entre versiones. Los frameworks se abren con `dlopen` y cada clase y cada símbolo se busca
antes de usarlo: si no está, la operación contesta qué falta. Lo que **no** se puede detectar así es que un método siga
existiendo con otra firma. Con un Xcode nuevo hay que volver a probar.

### Cómo se lee la pantalla

Android tiene `uiautomator`. En iOS, el árbol de accesibilidad solo se lee con un test instalado en el aparato, así que
la pantalla **se lee con OCR** (Vision, el de macOS; nada sale de la Mac). Cada texto es una línea con su centro y una
ref (`i1`, `i2`…). Lo que no tiene texto no aparece: para eso está `ios_screenshot`.

Las coordenadas son **puntos de iOS**, no píxeles.

### Convivencia

Igual que en Android: si la persona tocó el dispositivo en los últimos 4 s, el resultado se lo dice al agente. Con
varios dispositivos, cada agente sigue con el último que usó, o con el que la persona tiene en su vista.

### Archivos

| Dónde | Qué |
|---|---|
| `src-tauri/src/ios/mod.rs` | Si se puede usar, la lista de dispositivos, quién tocó último, soltar todo al cerrar |
| `src-tauri/src/ios/agent.rs` | Cada operación de las tools, con el estado compartido |
| `src-tauri/src/ios/ops.rs` | Usar un dispositivo sin importar si es simulador o físico. Afuera de macOS contesta que no se puede |
| `src-tauri/src/ios/{ocr,capture}.rs`, `ocr.swift` | Leer la pantalla, y la foto para el modelo |
| `src-tauri/src/ios/commands.rs` | Los comandos de la vista (`ios_status`, `ios_attach`, `ios_place`, `ios_boot`…) |
| `src-tauri/src/ios/marks.rs` | Los toques de los agentes, dibujados por macOS |
| `src-tauri/src/ios/simulator/` | El simulador: `model.rs` (puro), `slim.rs` (el arranque liviano), `native/` (lo privado) |
| `src-tauri/src/ios/device/` | El aparato físico: `model.rs` (puro: RTP, HEVC, la conexión), `session.rs` (el espejo), `native/` (VideoToolbox y la vista) |
| `src-tauri/helpers/iphone-mirror/` | El helper en Swift, y las interfaces de `CoreDevice` |
| `scripts/build-iphone-mirror.mjs` | Compila el helper |
| `src-tauri/src/ipc/commands/ios.rs`, `ipc/mcp/ios.rs` | `ios.run` y la tabla de tools, solo listada si se puede |
| `src/features/ios/` | `IosTab.tsx` (la vista), `NativeScreen.tsx` y `place.ts` (el lugar de la pantalla nativa), `store.ts`, `geometry.ts` |

## Tools MCP

| Tool | Qué hace | Aprobación |
|---|---|---|
| `ios_devices` | iPhone y iPad conectados, y los simuladores | sola |
| `ios_simulator` | Enciende un simulador y espera a que esté listo (hasta 150 s), o lo apaga | pide |
| `ios_snapshot` | El texto de la pantalla, con refs `i1`, `i2`… | sola |
| `ios_screenshot` | La imagen reducida, con el factor para pasar a puntos | sola |
| `ios_tap` | Por ref, por texto o por coordenadas. `hold_ms` y `double` | sola |
| `ios_swipe` | `direction` para desplazar; `from_*`/`to_*` para arrastrar exacto (volver atrás es arrastrar desde el borde) | sola |
| `ios_type` | Escribe, tocando antes el campo si se dice cuál. Acepta `clear` y `submit` | sola |
| `ios_key` | enter, delete, escape, tab, flechas… varias separadas por coma | sola |
| `ios_button` | home, lock, siri; girar en un simulador; volumen y gestos del sistema en uno físico | sola |
| `ios_app` | launch, stop, open_url, list, current (esta última solo en simuladores) | sola |
| `ios_install` | Instalar un `.app` o `.ipa`, o desinstalar | pide |
| `ios_wait` | Que aparezca o desaparezca un texto, o que la pantalla deje de cambiar | sola |
| `ios_log` | El log de un simulador, por app, errores o regex | sola |

No hay equivalente a `android_shell`: iOS no tiene una shell.

## La vista "Simulador"

- Es un view tab (`kind: "ios"`), **uno por workspace**. Se abre con el ícono de iPhone de la barra, o sola y sin
  activarse la primera vez que un agente usa un dispositivo.
- **Barra:** el dispositivo (conectados, encendidos y apagados), inicio, bloquear, girar (simulador), volumen (físico),
  captura (se guarda en Imágenes) y apagar (simulador).
- **Pantalla:** el click es un toque, en vivo; mantener y arrastrar son lo que parecen; la rueda o dos dedos en el
  trackpad desplazan; el teclado escribe con la pantalla en foco. En un aparato físico, además, pellizcar el trackpad
  amplía, y ⌘↑, ⌘↓, ⌘L y ⌘⇧H son volumen, bloquear e inicio.
- **Con un simulador apagado:** el botón para encenderlo, y la opción de arranque liviano.
- **Si al iPhone le falta algo:** dice qué (conectarlo, confiar, el modo de desarrollador, el Xcode 27).

## El helper: compilarlo y empaquetarlo

- `bun run build:iphone-mirror` lo deja en `src-tauri/binaries/cc-iphone-mirror`. `tauri build` lo hace solo
  (`stage-cli`), y viaja en la app junto a `ccode`. **En desarrollo hay que correrlo a mano** para usar un iPhone
  físico; los simuladores no lo necesitan.
- Donde no es macOS, o no está el Xcode 27, avisa y termina bien: la app sale igual, sin los aparatos físicos.
  `CC_IPHONE_STRICT=1` hace que en una Mac eso corte el build.
- **El release lo arma el runner `macos-latest` de GitHub.** Si ese runner no trae el Xcode 27, el release sale sin el
  helper, y la vista dice que falta. Hay que mirar el log del build.
- `bun run build:iphone-mirror --test` corre los tests de su parte pura (RTCP).

## Limitaciones conocidas

- **Los íconos no se leen** (es OCR). El agente tiene que mirar la captura y tocar por coordenadas.
- **Sin acentos, ñ ni emojis al escribir:** se manda como un teclado físico de EE. UU. Lo que queda afuera se avisa.
- **Los simuladores se apagan al cerrar Control Code.**
- **Un iPhone físico no se puede girar** desde acá, ni se lee su log.
- **Face ID, los datos de otras apps** y lo que iOS solo le deja confirmar a la persona siguen protegidos.
- **Un mismo aparato en dos programas a la vez:** solo el último que lo abrió recibe el video.
- **Si se reinicia `CoreSimulatorService`,** la pantalla del simulador desaparece hasta volver a abrir la vista o la app.
- **No puede ir a la App Store:** usa APIs privadas.

## Diagnóstico

| Variable | Qué hace |
|---|---|
| `CC_SIMULATOR_FPS=1` | Cada segundo, en el log: cuadros mostrados, el intervalo más largo y los atrasos |
| `CC_IPHONE_FPS=1` | Lo mismo para un aparato físico, con las pérdidas de paquetes |
| `CC_SIMULATOR_HID=legacy` | Fuerza el camino viejo del toque, para comparar |

## Verificación

- **Rust, en cualquier sistema:** tests de la lógica pura: la lista de `devicectl`, armar el video, la conexión y sus
  reintentos, los puntos y las proporciones, el teclado, el archivo del arranque liviano, la lectura con refs y las
  aprobaciones de las tools.
- **El código de macOS,** con `cargo check --target aarch64-apple-darwin`: los tipos están bien. No se enlazó ni se
  corrió.
- **Vitest:** el tamaño de la pantalla, el recorte y los huecos, y cuándo hay que avisar.

### Sin probar

Nada de lo que sigue se vio andar, porque no había una Mac:
- todo lo que pasa por `native/`: encender un simulador, verlo, tocarlo, girarlo;
- las marcas de los agentes (`marks.rs`), que son código nuevo y no vienen de ADE-AGS;
- **compilar el helper en Swift.** Se tradujeron sus textos y sus nombres. Se comparó con el original token por token
  y solo cambian nombres, textos y comentarios, pero ningún compilador lo confirmó;
- un iPhone físico, por cable y por Wi-Fi;
- el OCR sobre capturas reales;
- la vista, con los menús y diálogos de la app por encima;
- el build para Mac con Intel y el `.app` firmado, con el helper adentro.

### Cómo probarlo

En una Mac con Xcode, en este orden:

1. `bun install`, `bun run build:iphone-mirror` y `bun run build:iphone-mirror --test`. Con el Xcode 27 tiene que dejar
   `src-tauri/binaries/cc-iphone-mirror`.
2. `bun tauri dev`. En la barra de tabs tiene que aparecer el ícono de iPhone.
3. **Simulador:** elegir uno apagado y encenderlo. Tocar, arrastrar, usar la rueda, escribir en un campo, girar,
   bloquear y volver al inicio, sacar una captura.
4. **Lo que va por encima:** abrir un menú y un diálogo sobre la pantalla (tienen que verse enteros), cambiar de tab,
   dividir el panel, achicar la ventana.
5. **Un agente:** pedirle "encendé un simulador, abrí Ajustes y entrá en General". Tiene que pedir aprobación para
   encenderlo, y sus toques tienen que verse en su color. Probar también con la vista cerrada.
6. **Un iPhone:** conectarlo por cable, confiar y activar el modo de desarrollador. Repetir el paso 3 y desenchufarlo a
   mitad de camino: tiene que decir "Reconectando…" y volver solo.
7. **Cerrar la app** con un simulador y un iPhone en pantalla: el simulador se apaga, y no queda ningún
   `cc-iphone-mirror` corriendo (`pgrep cc-iphone-mirror`).
8. Con `CC_SIMULATOR_FPS=1`, desplazar una lista: cerca de 60 cuadros por segundo.
