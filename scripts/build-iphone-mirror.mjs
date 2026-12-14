/**
 * Compila el helper del espejo de iPhone (`src-tauri/helpers/iphone-mirror`, Swift) y lo deja en
 * `src-tauri/binaries/cc-iphone-mirror`, que `bundle.resources` lleva adentro del `.app`.
 *
 * Solo en macOS y solo con el Xcode 27, que es el que instala CoreDevice en
 * /Library/Developer/PrivateFrameworks. Sin ellos avisa y termina bien: la app compila y anda
 * igual, con los simuladores, y al elegir un iPhone físico la vista dice que falta el helper.
 *
 * - `--test`: compila y corre los tests de la parte pura (RTCP), sin generar el helper.
 * - `CC_CLI_TARGET`: el mismo triple de `stage-cli` (`aarch64-apple-darwin`, `x86_64-apple-darwin`).
 * - `CC_IPHONE_STRICT=1`: que una falla corte el build. No es `CC_CLI_STRICT` a propósito: el
 *   runner de un release puede no tener todavía el Xcode 27, y un release sin el espejo es mejor
 *   que ningún release.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "cc-iphone-mirror";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const helper = join(root, "src-tauri", "helpers", "iphone-mirror");
const sources = join(helper, "Sources");
const dest = join(root, "src-tauri", "binaries", NAME);
const frameworks = "/Library/Developer/PrivateFrameworks";
const strict = process.env.CC_IPHONE_STRICT === "1";
const testing = process.argv.includes("--test");

const triple = process.env.CC_CLI_TARGET || "";
const arch = triple ? (triple.startsWith("x86_64") ? "x86_64" : "arm64") : process.arch === "x64" ? "x86_64" : "arm64";
const target = `${arch}-apple-macos14.0`;

// El de un build anterior puede ser de otra arquitectura, o de antes de un cambio: si ahora no se
// puede compilar, que no viaje adentro del bundle.
if (!testing) rmSync(dest, { force: true });

const missing =
  process.platform !== "darwin"
    ? "no es macOS"
    : !testing && !existsSync(join(frameworks, "CoreDevice.framework"))
      ? "falta CoreDevice, que viene con el Xcode 27"
      : null;
if (missing) {
  if (process.platform === "darwin") console.warn(`[iphone-mirror] ${missing}: la app sale sin el espejo de iPhone físicos`);
  process.exit(strict && process.platform === "darwin" ? 1 : 0);
}

const work = mkdtempSync(join(tmpdir(), "cc-iphone-mirror-"));
let failed = false;
try {
  if (testing) runTests();
  else build();
} catch (error) {
  console.error(`[iphone-mirror] ${testing ? "fallaron los tests" : "no se pudo compilar el helper"}: ${error.message}`);
  failed = strict || testing;
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

function run(program, args) {
  execFileSync(program, args, { stdio: "inherit" });
}

function runTests() {
  const out = join(work, "tests");
  run("xcrun", ["swiftc", "-O", "-target", target, "-module-cache-path", join(work, "mc"), join(sources, "Rtcp.swift"), join(helper, "Tests", "main.swift"), "-o", out]);
  run(out, []);
}

function build() {
  // Las interfaces escritas a mano van con el nombre de la arquitectura pedida.
  const stubs = join(work, "stubs");
  for (const module of readdirSync(join(helper, "stubs"))) {
    const to = join(stubs, module);
    mkdirSync(to, { recursive: true });
    const text = readFileSync(join(helper, "stubs", module, "arm64-apple-macos.swiftinterface"), "utf8");
    writeFileSync(join(to, `${arch}-apple-macos.swiftinterface`), text.replace("-target arm64-apple-macos14.0", `-target ${target}`));
  }
  const object = join(work, "Negociador.o");
  run("xcrun", ["clang", "-c", "-fobjc-arc", "-O2", "-target", target, join(sources, "Negociador.m"), "-o", object]);
  const built = join(work, NAME);
  run("xcrun", [
    "swiftc", "-O", "-swift-version", "5", "-target", target, "-module-cache-path", join(work, "mc"),
    "-I", stubs, "-F", frameworks, "-framework", "CoreDevice",
    "-Xlinker", "-rpath", "-Xlinker", frameworks,
    "-import-objc-header", join(sources, "Negociador.h"),
    join(sources, "main.swift"), join(sources, "Rtcp.swift"), object, "-o", built,
  ]);
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(built, dest);
  console.log(`[iphone-mirror] ${NAME} (${arch}) listo para empaquetar`);
}
