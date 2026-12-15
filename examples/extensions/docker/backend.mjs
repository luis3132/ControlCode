// Backend de la extensión de Docker: JSON-RPC 2.0, un mensaje por línea, por stdin/stdout.
//
// Todo pasa por la CLI de `docker` (o `podman` si no hay docker), sin dependencias. Es un
// solo proceso para todos los proyectos (`scope: global`): Docker es uno solo.
//
// Lo que cambia en Docker —lo haga la persona, un agente o alguien desde otra terminal— le
// llega a la vista por `docker events`, así la pantalla siempre muestra lo que hay.
import { execFile, spawn } from "node:child_process";
import readline from "node:readline";

// ------------------------------------------------------------------ protocolo

let nextId = 1;
const waiting = new Map();
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const notify = (method, params) => send({ method, params });
const emit = (event, data) => notify("ui/emit", { event, data });
const log = (...parts) => console.error("[docker]", ...parts);

const host = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    send({ id, method: `host/${method}`, params });
  });

// ------------------------------------------------------------------ la CLI

const BIN = await findBinary();

async function findBinary() {
  for (const bin of ["docker", "podman"]) {
    try {
      await run(bin, ["--version"], { timeout: 5000 });
      return bin;
    } catch {}
  }
  return null;
}

function run(bin, args, { timeout = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        const why = (stderr || error.message).trim().split("\n").slice(-3).join("\n");
        reject(new Error(error.killed ? `docker ${args[0]} took too long` : why));
      } else resolve(stdout);
    });
  });
}

function docker(args, opts) {
  if (!BIN) return Promise.reject(new Error("Docker is not installed (no `docker` or `podman` in the PATH)"));
  return run(BIN, args, opts);
}

const jsonLines = (out) =>
  out
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));

// Nombres e ids de contenedores e imágenes: lo que venga de un agente no puede ser un flag.
function ref(value, what = "container") {
  if (typeof value !== "string" || !value.trim()) throw new Error(`missing ${what}`);
  if (value.startsWith("-")) throw new Error(`invalid ${what}: ${value}`);
  return value.trim();
}

// ------------------------------------------------------------------ lecturas

const PS_FORMAT =
  '{"id":{{json .ID}},"name":{{json .Names}},"image":{{json .Image}},"state":{{json .State}},' +
  '"status":{{json .Status}},"ports":{{json .Ports}},"created":{{json .CreatedAt}},"running":{{json .RunningFor}},' +
  '"project":{{json (.Label "com.docker.compose.project")}},"service":{{json (.Label "com.docker.compose.service")}}}';

async function containers(all = true) {
  const out = await docker(["ps", ...(all ? ["-a"] : []), "--no-trunc", "--format", PS_FORMAT]);
  return jsonLines(out).map((c) => ({ ...c, id: c.id.slice(0, 12) }));
}

async function stats() {
  const out = await docker(["stats", "--no-stream", "--format", "{{json .}}"], { timeout: 30_000 });
  const byId = {};
  for (const s of jsonLines(out)) {
    byId[s.ID.slice(0, 12)] = {
      cpu: s.CPUPerc,
      mem: s.MemUsage,
      memPerc: s.MemPerc,
      net: s.NetIO,
      block: s.BlockIO,
      pids: s.PIDs,
    };
  }
  return byId;
}

async function images() {
  const out = await docker(["images", "--format", "{{json .}}"]);
  const used = new Set((await containers(true)).map((c) => c.image));
  return jsonLines(out).map((i) => {
    const name = i.Tag && i.Tag !== "<none>" ? `${i.Repository}:${i.Tag}` : i.Repository;
    return {
      id: i.ID,
      repository: i.Repository,
      tag: i.Tag,
      name,
      size: i.Size,
      created: i.CreatedSince,
      inUse: used.has(name) || used.has(i.ID) || (i.Tag === "latest" && used.has(i.Repository)),
    };
  });
}

async function volumes() {
  const out = await docker(["volume", "ls", "--format", "{{json .}}"]);
  const mounted = new Set();
  const ids = (await containers(true)).map((c) => c.id);
  // Un solo `inspect` para todos: de a uno, con decenas de contenedores, tardaba segundos.
  if (ids.length) {
    try {
      for (const info of JSON.parse(await docker(["inspect", "--type", "container", ...ids]))) {
        for (const m of info.Mounts ?? []) if (m.Name) mounted.add(m.Name);
      }
    } catch (e) {
      log("inspect for volumes failed:", e.message);
    }
  }
  return jsonLines(out).map((v) => ({ name: v.Name, driver: v.Driver, inUse: mounted.has(v.Name) }));
}

async function inspect(container) {
  const [info] = JSON.parse(await docker(["inspect", ref(container)]));
  const state = info.State ?? {};
  const ports = Object.entries(info.NetworkSettings?.Ports ?? {}).map(([inside, bound]) =>
    bound?.length ? bound.map((b) => `${b.HostIp || "0.0.0.0"}:${b.HostPort} -> ${inside}`).join(", ") : inside,
  );
  return {
    id: info.Id?.slice(0, 12),
    name: info.Name?.replace(/^\//, ""),
    image: info.Config?.Image,
    state: state.Status,
    running: state.Running,
    exitCode: state.ExitCode,
    error: state.Error || undefined,
    startedAt: state.StartedAt,
    finishedAt: state.FinishedAt,
    health: state.Health?.Status,
    lastHealthCheck: state.Health?.Log?.at(-1)?.Output?.trim(),
    restartCount: info.RestartCount,
    restartPolicy: info.HostConfig?.RestartPolicy?.Name,
    command: [...(info.Config?.Entrypoint ?? []), ...(info.Config?.Cmd ?? [])].join(" "),
    workingDir: info.Config?.WorkingDir || undefined,
    // Solo los nombres: los valores suelen ser contraseñas.
    env: (info.Config?.Env ?? []).map((e) => e.split("=")[0]),
    ports,
    mounts: (info.Mounts ?? []).map((m) => `${m.Name || m.Source} -> ${m.Destination}${m.RW ? "" : " (ro)"}`),
    networks: Object.keys(info.NetworkSettings?.Networks ?? {}),
    project: info.Config?.Labels?.["com.docker.compose.project"],
    service: info.Config?.Labels?.["com.docker.compose.service"],
  };
}

async function logs(container, { tail = 200, since, grep } = {}) {
  const n = Math.min(Math.max(Number(tail) || 200, 1), 2000);
  const args = ["logs", "--tail", String(n), "--timestamps"];
  if (since) args.push("--since", String(since));
  // Los logs de un contenedor van por stdout Y stderr: se juntan.
  const out = await new Promise((resolve, reject) => {
    if (!BIN) return reject(new Error("Docker is not installed"));
    execFile(BIN, [...args, ref(container)], { maxBuffer: 64 * 1024 * 1024, timeout: 30_000 }, (error, stdout, stderr) => {
      if (error && !stdout && !stderr) reject(new Error(error.message));
      else if (error && /No such container/i.test(stderr)) reject(new Error(stderr.trim()));
      else resolve(merge(stdout, stderr));
    });
  });
  const lines = out.split("\n").filter(Boolean);
  return grep ? lines.filter((l) => l.toLowerCase().includes(String(grep).toLowerCase())) : lines;
}

// Con --timestamps cada línea empieza con su hora: se ordenan las dos salidas por eso.
const merge = (a, b) =>
  [...a.split("\n"), ...b.split("\n")]
    .filter(Boolean)
    .sort()
    .join("\n");

// ------------------------------------------------------------------ Docker Hub

async function searchHub(query) {
  const q = String(query ?? "").trim();
  if (!q) return [];
  try {
    const res = await fetch(`https://hub.docker.com/v2/search/repositories/?query=${encodeURIComponent(q)}&page_size=25`);
    if (!res.ok) throw new Error(`Docker Hub answered ${res.status}`);
    const body = await res.json();
    const results = body.results.map((r) => ({
      name: r.repo_name,
      description: r.short_description,
      stars: r.star_count,
      pulls: r.pull_count,
      official: r.is_official,
    }));
    // Las oficiales primero, como las muestra Docker Hub.
    return results.sort((a, b) => Number(b.official) - Number(a.official));
  } catch (e) {
    // Sin la API (un proxy, una red rara): lo que sabe buscar Docker mismo.
    log("Docker Hub API failed, falling back to docker search:", e.message);
    const out = await docker(["search", "--limit", "25", "--format", "{{json .}}", q]);
    return jsonLines(out).map((r) => ({
      name: r.Name,
      description: r.Description,
      stars: Number(r.StarCount) || 0,
      pulls: null,
      official: r.IsOfficial === "[OK]" || r.IsOfficial === true,
    }));
  }
}

async function hubTags(name) {
  const repo = String(name).includes("/") ? name : `library/${name}`;
  const res = await fetch(`https://hub.docker.com/v2/repositories/${repo}/tags?page_size=30&ordering=last_updated`);
  if (!res.ok) throw new Error(`Docker Hub answered ${res.status}`);
  const body = await res.json();
  return body.results.map((t) => ({
    tag: t.name,
    updated: t.last_updated,
    size: t.full_size,
    archs: [...new Set((t.images ?? []).map((i) => i.architecture).filter((a) => a && a !== "unknown"))],
  }));
}

// ------------------------------------------------------------------ acciones

// Quién hizo qué: la vista lo muestra ("el agente reinició api"), así se nota que es la
// misma Docker para los dos.
function activity(by, action, target, extra = {}) {
  emit("activity", { by, action, target, at: Date.now(), ...extra });
}

async function containerAction(action, container, by, opts = {}) {
  const target = ref(container);
  const args = {
    start: ["start", target],
    stop: ["stop", target],
    restart: ["restart", target],
    pause: ["pause", target],
    unpause: ["unpause", target],
    remove: ["rm", ...(opts.force ? ["-f"] : []), target],
  }[action];
  if (!args) throw new Error(`unknown action ${action}`);
  await docker(args, { timeout: 120_000 });
  activity(by, action, target);
  return `${action} ${target}: done`;
}

// Los pull en curso, para mostrar su progreso y no lanzar dos del mismo.
const pulls = new Map();

function pull(image, by) {
  const target = ref(image, "image");
  if (pulls.has(target)) return pulls.get(target);
  activity(by, "pull", target, { phase: "start" });
  const promise = new Promise((resolve, reject) => {
    if (!BIN) return reject(new Error("Docker is not installed"));
    const child = spawn(BIN, ["pull", target], { windowsHide: true });
    let last = "";
    let tail = "";
    const onData = (chunk) => {
      tail += chunk.toString();
      const lines = tail.split(/\r?\n|\r/);
      tail = lines.pop();
      for (const line of lines.filter((l) => l.trim())) {
        last = line.trim();
        emit("pull", { image: target, line: last });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", reject);
    child.on("close", (code) => {
      pulls.delete(target);
      emit("pull", { image: target, done: true, ok: code === 0, line: last });
      if (code === 0) {
        activity(by, "pull", target, { phase: "done" });
        resolve(`Pulled ${target}`);
      } else reject(new Error(last || `docker pull exited with ${code}`));
    });
  });
  pulls.set(target, promise);
  return promise;
}

async function runContainer(spec, by) {
  const args = ["run", "-d"];
  if (spec.name) args.push("--name", ref(spec.name, "name"));
  for (const p of spec.ports ?? []) args.push("-p", ref(String(p), "port"));
  for (const v of spec.volumes ?? []) args.push("-v", ref(String(v), "volume"));
  for (const [k, v] of Object.entries(spec.env ?? {})) args.push("-e", `${k}=${v}`);
  args.push(ref(spec.image, "image"), ...(spec.command ?? []).map(String));
  const id = (await docker(args, { timeout: 900_000 })).trim().slice(0, 12);
  activity(by, "run", spec.name || spec.image, { id });
  return id;
}

async function exec(container, command, by) {
  if (!Array.isArray(command) || !command.length) throw new Error("missing command");
  activity(by, "exec", ref(container), { command: command.join(" ") });
  try {
    return await docker(["exec", ref(container), ...command.map(String)], { timeout: 120_000 });
  } catch (e) {
    throw new Error(`exit with error: ${e.message}`);
  }
}

// ------------------------------------------------------------------ en vivo

// `docker events`: cada cambio de un contenedor, imagen o volumen le avisa a la vista. Se
// juntan los que llegan seguidos (un `compose up` son decenas).
let eventsProc = null;
let changed = null;

function watchEvents() {
  if (!BIN || eventsProc) return;
  const args = ["events", "--format", "{{json .}}"];
  for (const type of ["container", "image", "volume"]) args.push("--filter", `type=${type}`);
  eventsProc = spawn(BIN, args, { windowsHide: true });
  readline.createInterface({ input: eventsProc.stdout }).on("line", (line) => {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    // exec_start, health_status…: muchos y sin cambio visible en la lista.
    if (/^(exec_|health_status|top|attach|resize)/.test(event.Action ?? event.status ?? "")) return;
    changed ??= new Set();
    changed.add(event.Type);
    setTimeout(flushChanged, 250);
  });
  eventsProc.on("close", () => {
    eventsProc = null;
    // El daemon se reinició o todavía no arrancó: se reintenta.
    setTimeout(watchEvents, 5000);
  });
}

function flushChanged() {
  if (!changed) return;
  if (changed.has("container")) void updateBadge();
  emit("changed", { types: [...changed] });
  changed = null;
}

// El globo del botón de Docker en las barras de la app: cuántos contenedores corren.
let lastBadge = null;

async function updateBadge() {
  let count = 0;
  try {
    count = BIN ? (await docker(["ps", "-q"])).split("\n").filter(Boolean).length : 0;
  } catch {
    // Sin daemon no corre nada.
  }
  if (count === lastBadge) return;
  lastBadge = count;
  await host("ui.badge", { view: "manager", count }).catch((e) => log("badge:", e.message));
}

// Logs en vivo de un contenedor, para el panel de la vista.
const follows = new Map();

function follow(container) {
  const target = ref(container);
  if (follows.has(target) || !BIN) return;
  const child = spawn(BIN, ["logs", "-f", "--tail", "300", "--timestamps", target], { windowsHide: true });
  follows.set(target, child);
  let buffer = [];
  const flush = () => {
    if (buffer.length) emit("log", { container: target, lines: buffer });
    buffer = [];
  };
  const timer = setInterval(flush, 200);
  for (const stream of [child.stdout, child.stderr]) {
    readline.createInterface({ input: stream }).on("line", (line) => buffer.push(line));
  }
  child.on("close", () => {
    clearInterval(timer);
    flush();
    follows.delete(target);
  });
}

function unfollow(container) {
  follows.get(container)?.kill();
  follows.delete(container);
}

// ------------------------------------------------------------------ tools del agente

const text = (value) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });

function table(rows, cols) {
  if (!rows.length) return "(none)";
  return rows.map((r) => cols.map((c) => `${c}=${r[c] ?? ""}`).join("  ")).join("\n");
}

async function tool(name, a) {
  const by = "agent";
  switch (name) {
    case "ps": {
      const list = await containers(Boolean(a.all));
      return text(table(list, ["name", "id", "state", "status", "image", "ports", "project"]));
    }
    case "logs":
      return text((await logs(a.container, a)).join("\n") || "(no output)");
    case "inspect":
      return text(await inspect(a.container));
    case "stats": {
      const s = await stats();
      const names = Object.fromEntries((await containers(false)).map((c) => [c.id, c.name]));
      return text(Object.entries(s).map(([id, v]) => `${names[id] ?? id}  cpu=${v.cpu}  mem=${v.mem} (${v.memPerc})  net=${v.net}  disk=${v.block}`).join("\n") || "(nothing running)");
    }
    case "images":
      return text(table(await images(), ["name", "id", "size", "created", "inUse"]));
    case "start":
    case "stop":
    case "restart":
      return text(await containerAction(name, a.container, by));
    case "remove":
      return text(await containerAction("remove", a.container, by, { force: a.force }));
    case "run":
      return text(`Started container ${await runContainer(a, by)}`);
    case "exec":
      return text((await exec(a.container, a.command, by)) || "(no output)");
    case "pull":
      return text(await pull(a.image, by));
    case "search_hub":
      return text(
        (await searchHub(a.query))
          .map((r) => `${r.name}${r.official ? " [official]" : ""}  stars=${r.stars}${r.pulls != null ? `  pulls=${r.pulls}` : ""}  ${r.description ?? ""}`)
          .join("\n") || "(no results)",
      );
    default:
      throw new Error(`unknown tool ${name}`);
  }
}

// ------------------------------------------------------------------ lo que pide la vista

async function ui(method, p) {
  const by = "you";
  switch (method) {
    case "status":
      if (!BIN) return { ok: false, error: "Docker is not installed" };
      try {
        const version = (await docker(["version", "--format", "{{.Server.Version}}"], { timeout: 10_000 })).trim();
        return { ok: true, bin: BIN, version };
      } catch (e) {
        return { ok: false, bin: BIN, error: e.message };
      }
    case "containers":
      return containers(true);
    case "stats":
      return stats();
    case "images":
      return images();
    case "volumes":
      return volumes();
    case "inspect":
      return inspect(p.id);
    case "logs":
      return logs(p.id, { tail: p.tail ?? 300 });
    case "follow":
      return follow(p.id);
    case "unfollow":
      return unfollow(p.id);
    case "action":
      return containerAction(p.action, p.id, by, { force: p.force });
    case "removeImage":
      await docker(["rmi", ...(p.force ? ["-f"] : []), ref(p.id, "image")]);
      activity(by, "remove image", p.id);
      return null;
    case "removeVolume":
      await docker(["volume", "rm", ref(p.name, "volume")]);
      activity(by, "remove volume", p.name);
      return null;
    case "pull":
      // No se espera: puede tardar minutos. El progreso llega por el evento `pull`.
      pull(p.image, by).catch((e) => log("pull failed:", e.message));
      return null;
    case "pulls":
      return [...pulls.keys()];
    case "run":
      return runContainer(p, by);
    case "searchHub":
      return searchHub(p.query);
    case "hubTags":
      return hubTags(p.name);
    default:
      throw new Error(`unknown method ${method}`);
  }
}

// ------------------------------------------------------------------ comandos

async function command(id) {
  if (id === "prune-images") {
    const out = await docker(["image", "prune", "-f"]);
    const freed = out.match(/Total reclaimed space: (.*)/)?.[1] ?? "0B";
    await host("ui.notify", { message: `Deleted dangling images: ${freed} freed`, level: "success" });
    return { freed };
  }
  if (id === "stop-all") {
    const running = await containers(false);
    if (running.length) await docker(["stop", ...running.map((c) => c.id)], { timeout: 300_000 });
    activity("you", "stop all", `${running.length} containers`);
    await host("ui.notify", { message: `Stopped ${running.length} containers`, level: "success" });
    return { stopped: running.map((c) => c.name) };
  }
  throw new Error(`unknown command ${id}`);
}

// ------------------------------------------------------------------ bucle

async function handle(method, params) {
  switch (method) {
    case "initialize":
      log(BIN ? `using ${BIN}` : "no docker or podman in the PATH");
      watchEvents();
      // Después de contestar: la app recién atiende pedidos con el backend ya arrancado.
      setTimeout(() => void updateBadge(), 200);
      return { capabilities: { tools: true, commands: true, ui: true } };
    case "tool/call":
      return tool(params.name, params.arguments ?? {});
    case "ui/call":
      return ui(params.method, params.params ?? {});
    case "command/execute":
      return command(params.id);
    case "shutdown":
      eventsProc?.kill();
      for (const child of follows.values()) child.kill();
      return {};
    default:
      throw Object.assign(new Error(`method not found: ${method}`), { code: -32601 });
  }
}

// Si la app se va sin avisar, este proceso no puede quedar vivo por `docker events`.
const input = readline.createInterface({ input: process.stdin });
input.on("close", () => {
  eventsProc?.kill();
  for (const child of follows.values()) child.kill();
  process.exit(0);
});
input.on("line", async (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return log("not JSON:", line);
  }
  if (message.id != null && !message.method) {
    const w = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) w?.reject(new Error(message.error.message));
    else w?.resolve(message.result);
    return;
  }
  if (message.method === "exit") process.exit(0);
  if (message.id == null) return;
  try {
    send({ id: message.id, result: (await handle(message.method, message.params ?? {})) ?? null });
  } catch (e) {
    send({ id: message.id, error: { code: e.code ?? -32000, message: e.message } });
  }
});
