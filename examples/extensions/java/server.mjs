// Lanza Eclipse JDT Language Server (jdtls) para Control Code.
//
// stdout es el canal LSP: todo lo demás (progreso, errores) va a stderr. Corre sobre el Java
// más nuevo que encuentre (JAVA_HOME, el PATH y las carpetas de JDK de siempre), que tiene que
// ser 21 o más. Busca jdtls en este orden: CC_JDTLS (la carpeta de una instalación), `jdtls`
// en el PATH, el que ya bajó esta extensión; si no hay ninguno, lo baja de eclipse.org a su
// carpeta de datos: el último con Java 25 o más, y el 1.61.0 con Java 21 a 24. Para
// actualizarlo, borrá esa carpeta.
//
// Cada proyecto (la carpeta en la que lo lanza la app) tiene su propio espacio de trabajo de
// Eclipse y su propia copia de la configuración: dos proyectos abiertos a la vez no se pisan.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ID = process.env.CONTROLCODE_EXT_ID || "controlcode.java";
const DATA = process.env.CONTROLCODE_EXT_DATA || path.join(os.homedir(), ".controlcode", "extensions", "data", ID);
const WIN = process.platform === "win32";
// La última versión de jdtls corre sobre Java 25; desde la 1.62.0 lo piden. La 1.61.0 es la
// última que corre sobre 21.
const LATEST = { dir: path.join(DATA, "jdtls"), url: "https://download.eclipse.org/jdtls/snapshots/jdt-language-server-latest.tar.gz", java: 25 };
const FOR_21 = { dir: path.join(DATA, "jdtls-1.61.0"), url: "https://download.eclipse.org/jdtls/milestones/1.61.0/jdt-language-server-1.61.0-202609031315.tar.gz", java: 21 };

const log = (...parts) => process.stderr.write(`[java] ${parts.join(" ")}\n`);

function onPath(name) {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    for (const ext of WIN ? ["", ".cmd", ".bat", ".exe"] : [""]) {
      const full = path.join(dir, name + ext);
      if (fs.statSync(full, { throwIfNoEntry: false })?.isFile()) return full;
    }
  }
  return null;
}

/** La versión mayor de un `java`, o 0 si no arranca. */
function javaMajor(bin) {
  const r = spawnSync(bin, ["-version"], { encoding: "utf8", timeout: 20_000, windowsHide: true });
  if (r.error || r.status !== 0) return 0;
  const version = /version "(\d+)(?:\.(\d+))?/.exec(r.stderr ?? "");
  return version ? (version[1] === "1" ? Number(version[2]) : Number(version[1])) : 0;
}

/** Los JDK instalados en los lugares de siempre, además de JAVA_HOME y el PATH. */
function javaCandidates() {
  const exe = WIN ? "java.exe" : "java";
  const homes = [];
  if (process.env.JAVA_HOME) homes.push(process.env.JAVA_HOME);
  const roots = {
    linux: ["/usr/lib/jvm", "/usr/java", "/opt/java", path.join(os.homedir(), ".sdkman/candidates/java"), path.join(os.homedir(), ".jdks")],
    darwin: ["/Library/Java/JavaVirtualMachines", path.join(os.homedir(), "Library/Java/JavaVirtualMachines"), path.join(os.homedir(), ".sdkman/candidates/java")],
    win32: ["C:\\Program Files\\Java", "C:\\Program Files\\Eclipse Adoptium", "C:\\Program Files\\Microsoft", "C:\\Program Files\\Zulu", path.join(os.homedir(), ".jdks")],
  }[process.platform] ?? [];
  for (const root of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root);
    } catch {
      continue;
    }
    for (const e of entries) homes.push(process.platform === "darwin" && root.includes("JavaVirtualMachines") ? path.join(root, e, "Contents", "Home") : path.join(root, e));
  }
  const bins = homes.map((h) => path.join(h, "bin", exe)).filter((b) => fs.existsSync(b));
  return [...bins, "java"];
}

/** El Java más nuevo que haya: jdtls corre sobre él, aunque el proyecto compile para otro. */
function java() {
  let best = null;
  // CC_JDTLS_JAVA elige uno en particular (la ruta a su `java`).
  const forced = process.env.CC_JDTLS_JAVA;
  for (const bin of forced ? [forced] : javaCandidates()) {
    const major = javaMajor(bin);
    if (major > (best?.major ?? 0)) best = { bin, major };
  }
  if (!best) throw new Error("no encontré Java. jdtls necesita Java 21 o más nuevo: instalalo o apuntá JAVA_HOME a uno");
  if (best.major < FOR_21.java) throw new Error(`jdtls necesita Java 21 o más nuevo y el más nuevo que encontré es ${best.major} (${best.bin})`);
  return best;
}

/** Espera su turno para bajar: dos ventanas pueden arrancar a la vez. */
async function withLock(work) {
  fs.mkdirSync(DATA, { recursive: true });
  const lock = path.join(DATA, ".install.lock");
  for (let waited = 0; ; waited += 500) {
    try {
      fs.closeSync(fs.openSync(lock, "wx"));
      break;
    } catch {
      // Una descarga que lleva más de 15 minutos se murió a la mitad.
      const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > 15 * 60_000) fs.rmSync(lock, { force: true });
      else {
        if (waited % 10_000 === 0) log("esperando a que termine otra descarga…");
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }
  try {
    return await work();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

const launcherJar = (dir) => {
  const plugins = path.join(dir, "plugins");
  const jar = fs.existsSync(plugins) && fs.readdirSync(plugins).find((f) => /^org\.eclipse\.equinox\.launcher_.*\.jar$/.test(f));
  return jar ? path.join(plugins, jar) : null;
};

/** Baja jdtls y lo abre al lado; recién completo se renombra a su lugar. */
async function download(release) {
  log(`descargando ${path.basename(release.url)} de eclipse.org (unos 50 MB, una sola vez)…`);
  const started = Date.now();
  const res = await fetch(release.url, { signal: AbortSignal.timeout(10 * 60_000) });
  if (!res.ok) throw new Error(`eclipse.org contestó ${res.status}`);
  const packed = Buffer.from(await res.arrayBuffer());
  const tmp = `${release.dir}.${process.pid}.tmp`;
  const archive = `${tmp}.tar.gz`;
  try {
    fs.mkdirSync(tmp, { recursive: true });
    fs.writeFileSync(archive, packed);
    const r = spawnSync("tar", ["-xzf", archive, "-C", tmp], { encoding: "utf8", windowsHide: true });
    if (r.status !== 0) throw new Error(`no se pudo abrir el .tar.gz: ${r.stderr || r.error?.message}`);
    if (!launcherJar(tmp)) throw new Error("el paquete de jdtls no trae el launcher de Equinox");
    fs.renameSync(tmp, release.dir);
  } finally {
    fs.rmSync(archive, { force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  log(`listo: ${(packed.length / 1048576).toFixed(1)} MB en ${((Date.now() - started) / 1000).toFixed(1)} s`);
}

async function ensureOwn(release) {
  if (!launcherJar(release.dir)) {
    await withLock(async () => {
      if (launcherJar(release.dir)) return;
      fs.rmSync(release.dir, { recursive: true, force: true });
      await download(release);
    });
  }
  return release.dir;
}

/** Una carpeta por proyecto: el nombre (para reconocerla) y un hash de la ruta entera. */
function workspaceDir(root) {
  const hash = crypto.createHash("sha1").update(root).digest("hex").slice(0, 12);
  return path.join(DATA, "workspaces", `${path.basename(root).replace(/[^\w.-]/g, "_")}-${hash}`);
}

/** El espacio de trabajo de Eclipse de este proyecto, y su copia de la configuración (jdtls
 *  escribe en ella, y la instalación puede no ser escribible o la usa otro proyecto). */
function workspaceFor(install, root) {
  const dir = workspaceDir(root);
  const platform = { linux: "config_linux", darwin: "config_mac", win32: "config_win" }[process.platform] ?? "config_linux";
  const arm = process.arch === "arm64" && process.platform !== "darwin" ? "_arm" : "";
  const source = [path.join(install, platform + arm), path.join(install, platform)].find((p) => fs.existsSync(p));
  if (!source) throw new Error(`la instalación de jdtls en ${install} no trae ${platform}`);
  // Una por instalación: la de otra versión de jdtls no le sirve.
  const config = path.join(dir, `config-${path.basename(install)}`);
  if (!fs.existsSync(path.join(config, "config.ini"))) {
    fs.mkdirSync(config, { recursive: true });
    fs.cpSync(source, config, { recursive: true });
  }
  return { config, data: path.join(dir, "data") };
}

async function command() {
  const root = process.cwd();
  const own = process.env.CC_JDTLS;
  const script = !own && onPath("jdtls");
  if (script) {
    java(); // solo para avisar claro si falta
    // El `jdtls` del PATH trae su propia configuración: solo hace falta el espacio de trabajo.
    return { command: script, args: ["-data", path.join(workspaceDir(root), "data")] };
  }
  const { bin, major } = java();
  const release = major >= LATEST.java ? LATEST : FOR_21;
  if (release === FOR_21 && !own) log(`Java ${major}: se usa jdtls 1.61.0 (la última necesita Java ${LATEST.java})`);
  const install = own || (await ensureOwn(release));
  const jar = launcherJar(install);
  if (!jar) throw new Error(`${install} no parece una instalación de jdtls (falta plugins/org.eclipse.equinox.launcher_*.jar)`);
  const { config, data } = workspaceFor(install, root);
  return {
    command: bin,
    args: [
      "-Declipse.application=org.eclipse.jdt.ls.core.id1",
      "-Dosgi.bundles.defaultStartLevel=4",
      "-Declipse.product=org.eclipse.jdt.ls.core.product",
      "-Xmx1G",
      "--add-modules=ALL-SYSTEM",
      "--add-opens", "java.base/java.util=ALL-UNNAMED",
      "--add-opens", "java.base/java.lang=ALL-UNNAMED",
      "-jar", jar,
      "-configuration", config,
      "-data", data,
    ],
  };
}

function run({ command, args }) {
  const child = spawn(command, args, { stdio: "inherit", windowsHide: true, shell: WIN && /\.(cmd|bat)$/i.test(command) });
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));
  child.on("error", (e) => {
    log(`no se pudo lanzar ${command}: ${e.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}

try {
  run(await command());
} catch (e) {
  log(e.message);
  process.exit(1);
}
