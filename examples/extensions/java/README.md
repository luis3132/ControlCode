# Java: extensión de lenguaje

Soporte de Java en el editor de Control Code, con [Eclipse JDT Language Server](https://github.com/eclipse-jdtls/eclipse.jdt.ls) (jdtls), el mismo motor que usa la extensión de Java de VS Code:

- **Errores mientras escribís**, subrayados en el editor y juntos en el panel de Problemas.
- **Autocompletado**, con los imports que faltan.
- **Tipos y Javadoc** al pasar el mouse.
- **Ir a la definición** (F12 o Ctrl+click).
- **Formatear** el archivo.

Los agentes ven lo mismo con las tools `lsp_diagnostics`, `lsp_hover`, `lsp_definition`, `lsp_references` y `lsp_symbols`.

Entiende proyectos Maven (`pom.xml`), Gradle (`build.gradle`, `settings.gradle`) y Eclipse (`.project`); sin ninguno, toma la carpeta como un proyecto suelto. Un servidor por proyecto: la carpeta más de afuera con alguno de esos archivos. La primera vez importa el proyecto y baja sus dependencias con Maven o Gradle, y eso tarda.

## De dónde sale el servidor

`server.mjs` usa, en este orden:

1. La instalación de `CC_JDTLS`, si la definís (la carpeta donde descomprimiste jdtls).
2. `jdtls` del PATH.
3. El que ya bajó esta extensión.
4. Si no hay ninguno, lo baja de eclipse.org a su carpeta de datos (`~/.controlcode/extensions/data/controlcode.java`), una sola vez: unos 50 MB. Con Java 25 o más baja el último; con Java 21 a 24, el 1.61.0, que es el último que corre sobre 21. Para actualizarlo, borrá su carpeta (`jdtls` o `jdtls-1.61.0`).

jdtls corre sobre el Java más nuevo que encuentre: `JAVA_HOME`, el del PATH y las carpetas de siempre (`/usr/lib/jvm`, `/Library/Java/JavaVirtualMachines`, `C:\Program Files\Java`, SDKMAN…). Para elegir uno, `CC_JDTLS_JAVA=/ruta/a/bin/java`. Eso es solo para el servidor: tu proyecto se compila para la versión que diga su `pom.xml` o `build.gradle`.

Cada proyecto guarda su espacio de trabajo de Eclipse (el índice) en `workspaces/` de esa misma carpeta: borrarlo lo obliga a importar de nuevo, que es lo que hay que hacer si se queda trabado.

## Probarla

```sh
ccode ext dev ruta/a/ControlCode/examples/extensions/java --all
```

O desde la app: **Extensiones** → **Agregar desde carpeta…**. Abrí un `.java`.

## Qué necesita

Node y **Java 21 o más nuevo** instalado (con 25 o más, el jdtls más reciente). Maven o Gradle no hacen falta: jdtls trae los suyos.
