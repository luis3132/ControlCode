# Plan: extensión `computer` (controlar el PC)

> Plan, sin implementar. Primera versión: **GNOME y KDE en Wayland**. X11, Windows y macOS quedan para después, con las mismas tools.

## Qué es
- Una extensión del repo `controlcode-extensions`, con backend en Rust: no necesita Node.
- Tools: `computer_start`, `computer_stop`, `computer_screenshot`, `computer_watch`, `computer_snapshot`, `computer_click`, `computer_move`, `computer_drag`, `computer_scroll`, `computer_type`, `computer_key`, `computer_open`, `computer_wait`.
- El código separa las tools del sistema: cada sistema nuevo es un módulo más y las tools no cambian.

## Cómo funciona en GNOME y KDE
- **Mouse y teclado:** portal `RemoteDesktop`, con el crate `ashpd`. Es el mismo en los dos escritorios.
- **Pantalla:** portal `ScreenCast` en la misma sesión, leyendo la imagen por PipeWire.
- **Botones y textos:** accesibilidad (AT-SPI). Se accionan por su acción y no por coordenadas, porque en Wayland una app no sabe en qué lugar de la pantalla está.
- **Si una app no da accesibilidad:** captura y clic por coordenadas, convertidas según la escala y el monitor.

## Memoria de pantalla (`computer_watch`)
- Mientras hay una sesión, se guardan en memoria los últimos **10 segundos a 60 fps**, como máximo. Nunca en disco, y se borran al terminar la sesión.
- Se configura en la vista de la extensión: segundos (0 a 10; 0 la apaga) y fps (hasta 60). Más fps que los del monitor no se puede.
- Sin comprimir serían unos 5 GB en 1080p (600 cuadros de 8,3 MB). Cada cuadro se guarda en JPEG: unos 100 a 200 MB, a medir en la fase 1.
- Hay un tope de memoria (256 MB): si se llena, se descartan los cuadros más viejos. Si la pantalla no cambia, no se guardan cuadros repetidos.
- **Guardar a 60 fps no es mandar 60 fps al modelo.** El agente pide un tramo, los fps y, si quiere, una zona; recibe hasta 20 cuadros por llamada, cada uno con su tiempo.
- También puede esperar: "avisame cuando algo cambie en esta zona".
- Van como imágenes, porque MCP no tiene video: sirve para cualquier modelo que vea imágenes.

## Permiso y seguridad
- Viene apagada. Se autoriza **por sesión** y vale solo para el agente que la pidió (supuesto, a confirmar).
- El sistema muestra su diálogo la primera vez. Para no repetirlo se guarda su token, que es de un solo uso y se renueva en cada sesión.
- Aunque el sistema ya no pregunte, la app pregunta siempre: hace falta agregar `ui.confirm` a la API de extensiones.
- Cortar: atajo global (portal `GlobalShortcuts`), botón en la barra de la app y cierre solo tras 5 minutos sin uso.
- Un agente a la vez, registro de cada acción, y nunca se leen campos de contraseña.

## Fases
1. **Prueba corta:** un programa suelto que pide permiso, captura, mueve el mouse y escribe `ñ` y `@`. Mide también cuánta CPU y memoria cuesta guardar 10 s a 60 fps. Si algo falla en GNOME o KDE, se ajusta el plan acá.
2. **Control básico:** sesión, captura, mouse, teclado, varios monitores, escala fraccionaria y `computer_watch`.
3. **Seguridad:** `ui.confirm`, atajo para cortar, botón con aviso y registro. Antes de esto no se publica.
4. **Accesibilidad:** `computer_snapshot` con referencias, y clic por referencia.
5. **Publicar:** la app baja solo el binario del sistema de cada uno y verifica su hash. Se compila en GitHub para Linux x64 y ARM64.

## Cómo se prueba
- Automático: conversión de coordenadas, teclas, permisos, corte y el límite de la memoria de pantalla, con un sistema falso.
- A mano en los dos escritorios: abrir una app, escribir, guardar, cortar a la mitad y volver a autorizar.
- GNOME 50 está en esta máquina. KDE no: hace falta una máquina virtual o una sesión de Plasma.

## Riesgos
- **Consumo:** comprimir 60 cuadros por segundo usa CPU todo el tiempo que dure la sesión, más en 4K. Si la fase 1 da mucho, se guarda a menor tamaño antes que bajar los fps.
- **KDE:** hay reportes de que a veces olvida el permiso. En ese caso se vuelve a mostrar el diálogo.
- **Accesibilidad:** está apagada en esta máquina, y algunas apps quizás haya que reiniciarlas al activarla.
- **Instrucciones escondidas** en páginas o correos: el permiso por sesión y el corte reducen el daño, no lo evitan.

## Por decidir
- ¿Permiso por sesión, como está acá, o por acción?
- ¿KDE se prueba en una máquina virtual o instalando Plasma al lado de GNOME?
- ¿Puede ver todos los monitores o solo el que se elija? Propuesta: solo el elegido.

## Fuentes
- [Tipos de contenido de MCP](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)
- [ashpd: RemoteDesktop](https://docs.rs/ashpd/latest/src/ashpd/desktop/remote_desktop.rs.html) y [ScreenCast](https://docs.rs/crate/ashpd/latest/source/src/desktop/screencast.rs)
- KDE: [token de un solo uso](https://bugs.kde.org/show_bug.cgi?id=480235) y [permiso que se pierde a veces](https://bugs.kde.org/show_bug.cgi?id=490988)
- [Accesibilidad y coordenadas en Wayland](https://gitlab.gnome.org/GNOME/accerciser/-/merge_requests/33)
