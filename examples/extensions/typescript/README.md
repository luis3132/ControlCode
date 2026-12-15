# TypeScript / JavaScript: extensión de lenguaje

Soporte de TypeScript y JavaScript en el editor de Control Code, con [typescript-language-server](https://github.com/typescript-language-server/typescript-language-server), el mismo motor (tsserver) que usa VS Code:

- **Errores mientras escribís**, subrayados en el editor y juntos en el panel de Problemas.
- **Autocompletado**, con los imports que faltan.
- **Tipos y documentación** al pasar el mouse.
- **Ir a la definición** (F12 o Ctrl+click).
- **Formatear** el archivo.

Los agentes ven lo mismo con las tools `lsp_diagnostics`, `lsp_hover`, `lsp_definition`, `lsp_references` y `lsp_symbols`: antes de dar algo por terminado pueden preguntar si quedó algún error de tipos, sin correr `tsc` entero.

Cubre `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` y `.cjs`. Un servidor por proyecto: la carpeta más cercana con `tsconfig.json`, `jsconfig.json` o `package.json`.

## De dónde sale el servidor

`server.mjs` usa, en este orden:

1. El de `CC_TS_SERVER`, si la definís (la ruta a un `typescript-language-server`).
2. `typescript-language-server` del PATH.
3. El que ya instaló esta extensión.
4. Si no hay ninguno, lo instala con npm en su carpeta de datos (`~/.controlcode/extensions/data/controlcode.typescript`), una sola vez: unos 26 MB, segundos.

Usa el `typescript` de tu proyecto (el de su `node_modules`) si lo tiene, así los errores son los mismos que da tu `tsc`; si no, el que instaló.

## Probarla

```sh
ccode ext dev ruta/a/ControlCode/examples/extensions/typescript --all
```

O desde la app: **Extensiones** → **Agregar desde carpeta…**. Abrí un `.ts` y en unos segundos aparecen los errores.

## Qué necesita

Node 22.22 o más nuevo, y npm la primera vez (o un `typescript-language-server` ya instalado).
