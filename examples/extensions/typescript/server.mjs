// Lanza typescript-language-server para Control Code.
//
// stdout es el canal LSP: todo lo demás (progreso, errores) va a stderr. Busca un servidor
// que ande, en este orden: CC_TS_SERVER, el del PATH, el que ya instaló esta extensión; si no
// hay ninguno, lo instala con npm en su carpeta de datos. Después lo lanza con la misma
// entrada y salida (sin copiar nada) y termina con su código.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ID = process.env.CONTROLCODE_EXT_ID || "controlcode.typescript";
const DATA = process.env.CONTROLCODE_EXT_DATA || path.join(os.homedir(), ".controlcode", "extensions", "data", ID);
// typescript 7 ya no trae tsserver.js (es nativo): el servidor necesita la 6.
const PACKAGES = ["typescript-language-server@^6.1", "typescript@^6.0"];
const CLI = path.join(DATA, "node_modules", "typescript-language-server", "lib", "cli.mjs");
const WIN = process.platform === "win32";

const log = (...parts) => process.stderr.write(`[typescript] ${parts.join(" ")}\n`);

function works(command, args) {
  const r = spawnSync(command, args, { encoding: "utf8", timeout: 20_000, windowsHide: true, shell: WIN });
  return r.status === 0;
}

/** Espera su turno para instalar: dos ventanas pueden arrancar a la vez. */
async function withLock(work) {
  fs.mkdirSync(DATA, { recursive: true });
  const lock = path.join(DATA, ".install.lock");
  for (let waited = 0; ; waited += 500) {
    try {
      fs.closeSync(fs.openSync(lock, "wx"));
      break;
    } catch {
      // Una instalación que lleva más de 10 minutos se murió a la mitad.
      const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > 10 * 60_000) fs.rmSync(lock, { force: true });
      else {
        if (waited % 10_000 === 0) log("esperando a que termine otra instalación…");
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

function install() {
  const npm = WIN ? "npm.cmd" : "npm";
  log(`instalando ${PACKAGES.join(" y ")} en ${DATA} (una sola vez)…`);
  const started = Date.now();
  // stdout de npm a stderr: el nuestro es del protocolo.
  const r = spawnSync(npm, ["install", "--prefix", DATA, "--no-audit", "--no-fund", "--no-save", "--loglevel=error", ...PACKAGES], {
    stdio: ["ignore", 2, 2],
    windowsHide: true,
    shell: WIN,
  });
  if (r.status !== 0 || !fs.existsSync(CLI)) {
    throw new Error(`npm install falló (código ${r.status ?? r.error?.message}). ¿Hay Node y npm, y conexión a internet?`);
  }
  log(`listo en ${((Date.now() - started) / 1000).toFixed(1)} s`);
}

async function findServer() {
  const own = process.env.CC_TS_SERVER;
  if (own) return { command: own, args: ["--stdio"] };
  if (works("typescript-language-server", ["--version"])) return { command: "typescript-language-server", args: ["--stdio"] };
  if (!fs.existsSync(CLI)) await withLock(async () => fs.existsSync(CLI) || install());
  return { command: process.execPath, args: [CLI, "--stdio"] };
}

function run({ command, args }) {
  const child = spawn(command, args, { stdio: "inherit", windowsHide: true });
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));
  child.on("error", (e) => {
    log(`no se pudo lanzar ${command}: ${e.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}

try {
  run(await findServer());
} catch (e) {
  log(e.message);
  process.exit(1);
}
