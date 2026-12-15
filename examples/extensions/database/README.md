# Bases de datos: extensión de ejemplo

Un gestor de bases de datos que comparten vos y tus agentes: **PostgreSQL**, **MySQL/MariaDB** y **SQLite**.

- **El panel lateral** (Databases) muestra tus conexiones con su motor y su estado, y adentro sus schemas, tablas y vistas. Arriba, un buscador filtra las tablas de todas las conexiones. Al pasar por una conexión: nueva consulta, editar y desconectar. Tocá una tabla y se abre en la pestaña.
- **La pestaña** tiene tres modos:
  - **SQL**: un editor con colores y números de línea (Ctrl+Enter ejecuta todo, o solo lo seleccionado), su historial y un interruptor de **solo lectura** para mirar sin miedo. Su alto se arrastra.
  - **Tabla**: la tabla paginada, ordenada por la columna que toques y filtrada con un `WHERE`. Las columnas se ensanchan arrastrando su borde. Si tiene clave primaria se edita ahí mismo: doble click (o Enter) en una celda, **+ Fila** para agregar y la papelera (dos clicks) para borrar. Las flechas mueven la celda elegida, y abajo se ve su valor entero (el JSON, ordenado) con un botón para copiarlo.
  - **Conexión**: el formulario para agregar o editar una, con **Probar** antes de guardar.
- **Docker**: las bases que corren en contenedores aparecen solas en el panel y en el formulario. Tocar una completa el formulario con el puerto, el usuario, la base y la contraseña que tiene el contenedor.

La interfaz no usa controles nativos (en Linux la app es WebKitGTK, que los dibuja con GTK) y trae su fuente monoespaciada, JetBrains Mono (licencia OFL, en `ui/fonts/`): el iframe de la vista no ve las fuentes que carga la app.

Las contraseñas van al llavero del sistema (permiso `secrets`), nunca al storage de la app.

## Para los agentes

El servidor MCP `db` les da cuatro tools: `mcp__db__connections`, `schema`, `query` y `execute`.

- `schema` les da el esquema de verdad (columnas, tipos, claves, índices) para que no lo adivinen. Si la base es chica va entera.
- `query` corre en una transacción **de solo lectura**: un agente puede mirar todo lo que quiera sin poder cambiar nada. Trae hasta 50 filas (o las que pida, hasta 2000) y avisa si hay más.
- `execute` es la que cambia cosas. Va marcada como destructiva, así los agentes que piden permiso por tool te la preguntan antes de usarla.

Lo que hace un agente se ve en la pantalla en el momento: un aviso violeta, la tabla abierta se recarga sola si la tocó, y lo que consultó lo podés ver con **Ver**.

## Probarla

```sh
ccode ext dev ruta/a/ControlCode/examples/extensions/database --all
```

O desde la app: **Extensiones** → **Agregar desde carpeta…**. El panel **Databases** aparece en la barra de la izquierda; la pestaña **Database** se abre al tocar una tabla, o fijando su botón desde la tarjeta de la extensión.

La primera vez que te conectes a Postgres o MySQL instala sus drivers (`pg` y `mysql2`) con `npm` en su carpeta de datos; tarda unos segundos y se ve en el panel. SQLite viene con Node (hace falta Node 22.5 o más nuevo).

## Comandos

- `ccode ext run controlcode.database.refresh`: cierra las conexiones y vuelve a buscar bases en Docker.
- `ccode ext run controlcode.database.disconnect-all`: cierra todas las conexiones.

## Límites

- MySQL 8 sin SSL pide la clave pública del servidor para la contraseña. Se acepta solo si el servidor está en esta máquina (`127.0.0.1`, `localhost`); a uno remoto conectate con **Usar SSL**.
- SQLite corre dentro del proceso: una consulta muy lenta no se puede cortar a la mitad, y mientras corre el resto espera.
- Varias sentencias juntas funcionan en Postgres y SQLite; en MySQL, de a una.
