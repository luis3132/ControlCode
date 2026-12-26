/**
 * Lo que corre `tauri dev` antes de la app (`beforeDevCommand`): Vite y, a la vez, la CLI.
 *
 * `tauri dev` compila solo la app, y sin esto los agentes se enchufaban a un `ccode` viejo
 * que no conocía los flags de ahora. Van en paralelo porque Tauri espera a Vite un tiempo
 * limitado, y la primera compilación puede pasarlo.
 */
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// `--no-default-features`, como compila `tauri dev`: con otras features se pisarían la caché.
const cli = spawn("cargo", ["build", "--no-default-features", "--bin", "ccode"], {
  cwd: join(root, "src-tauri"),
  stdio: "inherit",
});
const failed = (why) => console.error(`[dev] no se pudo compilar ccode (${why}): los agentes van a usar el anterior`);
cli.on("error", (e) => failed(e.message));
cli.on("exit", (code) => code && failed(`código ${code}`));

const vite = spawn("bun", ["run", "dev"], { cwd: root, stdio: "inherit" });
vite.on("error", (e) => {
  console.error(`[dev] no se pudo lanzar Vite: ${e.message}`);
  process.exit(1);
});
vite.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    cli.kill(signal);
    vite.kill(signal);
  });
}
