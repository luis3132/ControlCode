# Docker: extensión de ejemplo

Un gestor de contenedores al estilo Docker Desktop, que comparten vos y tus agentes:

- **Contenedores**, agrupados por proyecto de Compose, con CPU y memoria en vivo. Iniciar, detener, reiniciar y borrar. Logs en vivo con filtro, y los detalles de cada uno: estado, salud, puertos, montajes, redes y los nombres de sus variables (los valores no, que suelen ser contraseñas).
- **Imágenes**: descargar con progreso, ejecutar una (puertos, variables, volúmenes y comando) y borrar.
- **Volúmenes**: cuáles se usan, y borrar los que no.
- **Docker Hub**: buscar imágenes con sus estrellas y descargas, ver sus tags y descargar el que elijas.

Los agentes tienen las mismas acciones como tools (`mcp__docker__ps`, `logs`, `inspect`, `stats`, `images`, `start`, `stop`, `restart`, `remove`, `run`, `exec`, `pull` y `search_hub`). Lo que hace un agente aparece en la pantalla en el momento, resaltado y con un aviso ("Un agente reinició api"). Lo que cambia por fuera (un `docker compose up` en una terminal) también, por `docker events`.

Su botón aparece en la barra de la izquierda (`"zone": "left"`), con la ballena teñida como los demás iconos y un globo con cuántos contenedores corren. Se mueve arrastrándolo, y con click derecho se saca.

El backend es Node sin dependencias y usa la CLI de `docker` (o `podman` si no hay `docker`). Es un solo proceso para todos los proyectos (`scope: global`), porque Docker es uno solo.

## Probarla

```sh
ccode ext dev ruta/a/ControlCode/examples/extensions/docker --all
```

O desde la app: **Extensiones** → **Agregar desde carpeta…**, y después **Docker** para abrir la pantalla. Para que un agente use sus tools, abrí una tab nueva y pedile, por ejemplo, "¿por qué se cae el contenedor api? Mirá sus logs".

## Comandos

- `ccode ext run controlcode.docker.prune-images`: borra las imágenes sin tag (`docker image prune`).
- `ccode ext run controlcode.docker.stop-all`: detiene todos los contenedores en ejecución.
