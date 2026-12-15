# Notes: extensión de ejemplo

Notas del proyecto, compartidas entre vos y tus agentes. Usa todas las piezas de la API de extensiones:

- **Tools para los agentes** (`add_note`, `list_notes`, `delete_note`), en su propio servidor MCP, `notes`.
- **Una vista** (`ui/index.html`) que se actualiza en vivo: cuando un agente agrega una nota, aparece en el momento.
- **Un comando** (`clear`), desde la página de extensiones o con `ccode ext run controlcode.notes.clear`.
- **Storage** por proyecto, con la API del host (`host/storage.*`).

El backend es Node sin dependencias y habla JSON-RPC por stdin y stdout. Va en `.mjs` para que sea un módulo ES siempre, haya o no un `package.json` alrededor.

## Probarla

Desde la carpeta de tu proyecto:

```sh
ccode ext dev ruta/a/ControlCode/examples/extensions/notes
```

O desde la app: **Extensiones** → **Agregar desde carpeta…**

Después abrí una tab nueva de un agente y pedile "agregá una nota que diga hola". Abrí la vista **Notes** desde la página de extensiones para verla aparecer.

Cómo escribir una: [`docs/extensiones-guia.md`](../../../docs/extensiones-guia.md).
