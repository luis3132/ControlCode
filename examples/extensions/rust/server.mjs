// Lanza rust-analyzer para Control Code.
//
// stdout es el canal LSP: todo lo demás (progreso, errores) va a stderr. Busca un
// rust-analyzer que ande, en este orden: CC_RUST_ANALYZER, el del PATH, el de rustup, el que ya
// bajó esta extensión; si no hay ninguno, baja el último de GitHub a su carpeta de datos. Ese se
// renueva cada 30 días (si no se puede, sigue el que había). Después lo lanza con la misma
// entrada y salida (sin copiar nada) y termina con su código.
//
// "Que ande" importa: `~/.cargo/bin/rust-analyzer` existe aunque el componente no esté
// instalado, y entonces solo dice "Unknown binary 'rust-analyzer'".
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const ID = process.env.CONTROLCODE_EXT_ID || "controlcode.rust";
const DATA = process.env.CONTROLCODE_EXT_DATA || path.join(os.homedir(), ".controlcode", "extensions", "data", ID);
const WIN = process.platform === "win32";
const OWN = path.join(DATA, WIN ? "rust-analyzer.exe" : "rust-analyzer");
const REFRESH_MS = 30 * 24 * 3600_000;

const log = (...parts) => process.stderr.write(`[rust] ${parts.join(" ")}\n`);

function works(command) {
  const r = spawnSync(command, ["--version"], { encoding: "utf8", timeout: 20_000, windowsHide: true });
  return r.status === 0;
}

function fromRustup() {
  const r = spawnSync("rustup", ["which", "rust-analyzer"], { encoding: "utf8", timeout: 20_000, windowsHide: true });
  const found = r.status === 0 ? r.stdout.trim() : "";
  return found && works(found) ? found : null;
}

function triple() {
  const arch = { x64: "x86_64", arm64: "aarch64" }[process.arch];
  const os_ = { linux: "unknown-linux-gnu", darwin: "apple-darwin", win32: "pc-windows-msvc" }[process.platform];
  if (!arch || !os_) throw new Error(`no hay rust-analyzer para ${process.platform}-${process.arch}: instalalo y ponelo en el PATH`);
  return `${arch}-${os_}`;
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
      // Una descarga que lleva más de 10 minutos se murió a la mitad.
      const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > 10 * 60_000) fs.rmSync(lock, { force: true });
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

/** Baja el último rust-analyzer. Se escribe al lado y se renombra: uno a medio bajar nunca
 *  queda en el lugar del bueno. */
async function download() {
  const name = `rust-analyzer-${triple()}${WIN ? ".zip" : ".gz"}`;
  const url = `https://github.com/rust-lang/rust-analyzer/releases/latest/download/${name}`;
  log(`descargando ${name}…`);
  const started = Date.now();
  const res = await fetch(url, { signal: AbortSignal.timeout(5 * 60_000) });
  if (!res.ok) throw new Error(`GitHub contestó ${res.status} para ${url}`);
  const packed = Buffer.from(await res.arrayBuffer());
  const tmp = `${OWN}.${process.pid}.tmp`;
  try {
    if (WIN) {
      // El .zip trae rust-analyzer.exe; `tar` de Windows 10+ abre zips.
      const dir = `${tmp}.d`;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(`${dir}.zip`, packed);
      const r = spawnSync("tar", ["-xf", `${dir}.zip`, "-C", dir], { windowsHide: true });
      fs.rmSync(`${dir}.zip`, { force: true });
      if (r.status !== 0) throw new Error("no se pudo abrir el .zip");
      fs.renameSync(path.join(dir, "rust-analyzer.exe"), tmp);
      fs.rmSync(dir, { recursive: true, force: true });
    } else {
      fs.writeFileSync(tmp, zlib.gunzipSync(packed), { mode: 0o755 });
    }
    if (!works(tmp)) throw new Error("el rust-analyzer descargado no arranca");
    fs.renameSync(tmp, OWN);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  log(`listo: ${(packed.length / 1048576).toFixed(1)} MB en ${((Date.now() - started) / 1000).toFixed(1)} s`);
}

async function ensureOwn() {
  await withLock(async () => {
    const age = Date.now() - (fs.statSync(OWN, { throwIfNoEntry: false })?.mtimeMs ?? 0);
    if (fs.existsSync(OWN) && age < REFRESH_MS) return;
    try {
      await download();
    } catch (e) {
      if (!fs.existsSync(OWN)) throw new Error(`no se pudo descargar rust-analyzer: ${e.message}`);
      log(`no se pudo renovar (${e.message}); sigue el que había`);
      fs.utimesSync(OWN, new Date(), new Date());
    }
  });
  return OWN;
}

async function findServer() {
  const own = process.env.CC_RUST_ANALYZER;
  if (own) return own;
  if (works("rust-analyzer")) return "rust-analyzer";
  return fromRustup() ?? (await ensureOwn());
}

function run(command) {
  const child = spawn(command, [], { stdio: "inherit", windowsHide: true });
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
