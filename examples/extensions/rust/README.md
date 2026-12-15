# Rust: extensión de lenguaje

Soporte de Rust en el editor de Control Code, con [rust-analyzer](https://rust-analyzer.github.io):

- **Errores mientras escribís**, y los de `cargo clippy` cada vez que guardás, subrayados en el editor y juntos en el panel de Problemas.
- **Autocompletado**, con los imports que faltan.
- **Tipos y documentación** al pasar el mouse.
- **Ir a la definición** (F12 o Ctrl+click).
- **Formatear** con `rustfmt`.

Los agentes ven lo mismo con las tools `lsp_diagnostics`, `lsp_hover`, `lsp_definition`, `lsp_references` y `lsp_symbols`: pueden preguntar si quedó algún error sin esperar un `cargo check` entero.

Un servidor por workspace de Cargo: la carpeta más de afuera con `Cargo.toml`. rust-analyzer vigila los archivos él mismo (`files.watcher: server`), así ve lo que los agentes escriben en disco aunque no esté abierto en el editor.

## De dónde sale el servidor

`server.mjs` usa, en este orden:

1. El de `CC_RUST_ANALYZER`, si la definís.
2. `rust-analyzer` del PATH, si de verdad arranca. Ojo: `~/.cargo/bin/rust-analyzer` existe aunque el componente no esté instalado, y entonces no sirve.
3. El de rustup (`rustup component add rust-analyzer`).
4. El que ya bajó esta extensión.
5. Si no hay ninguno, baja el último de GitHub a su carpeta de datos (`~/.controlcode/extensions/data/controlcode.rust`): unos 15 MB comprimidos, segundos. Ese se renueva cada 30 días; si no hay internet, sigue el que había.

## Probarla

```sh
ccode ext dev ruta/a/ControlCode/examples/extensions/rust --all
```

O desde la app: **Extensiones** → **Agregar desde carpeta…**. Abrí un `.rs`: la primera vez rust-analyzer indexa el proyecto y sus dependencias, y en uno grande eso tarda un rato.

## Qué necesita

Node, y Rust instalado con cargo (rustup). Para clippy y el formato, los componentes `clippy` y `rustfmt`, que rustup trae por defecto.
