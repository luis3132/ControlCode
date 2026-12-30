// Backend de la extensión de ejemplo: JSON-RPC 2.0, un mensaje por línea, por stdin/stdout.
// Sin dependencias. Lo que escribe en stderr aparece en `ccode ext logs controlcode.notes`.
// `.mjs`: un módulo ES siempre, haya o no un package.json alrededor que diga otra cosa.
import readline from "node:readline";

let nextId = 1;
const waiting = new Map();

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const notify = (method, params) => send({ method, params });

// Un pedido a la app (la API del host).
const host = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    send({ id, method: `host/${method}`, params });
  });

const load = async () => (await host("storage.get", { key: "notes" })) ?? [];
const save = async (notes) => {
  await host("storage.set", { key: "notes", value: notes });
  // Las vistas abiertas se actualizan solas.
  notify("ui/emit", { event: "changed", data: notes });
};

async function add(text, by) {
  if (typeof text !== "string" || !text.trim()) throw new Error("the note is empty");
  const notes = await load();
  const id = notes.reduce((max, n) => Math.max(max, n.id), 0) + 1;
  notes.unshift({ id, text: text.trim(), by, at: Date.now() });
  await save(notes);
  return id;
}

async function remove(id) {
  const notes = await load();
  const left = notes.filter((n) => n.id !== Number(id));
  if (left.length === notes.length) throw new Error(`there is no note ${id}`);
  await save(left);
}

const text = (value) => ({ content: [{ type: "text", text: value }] });

// Las tools del agente.
async function tool(name, args, caller) {
  const by = caller?.tabId || caller?.taskId ? "agent" : "cli";
  switch (name) {
    case "add_note":
      return text(`Saved note ${await add(args.text, by)}.`);
    case "list_notes": {
      const notes = await load();
      if (!notes.length) return text("No notes yet.");
      return text(notes.map((n) => `#${n.id} (${n.by}) ${n.text}`).join("\n"));
    }
    case "delete_note":
      await remove(args.id);
      return text(`Deleted note ${args.id}.`);
    default:
      throw new Error(`unknown tool ${name}`);
  }
}

// Lo que pide su vista con controlcode.call().
async function ui(method, params) {
  switch (method) {
    case "list":
      return load();
    case "add":
      return add(params.text, "you");
    case "delete":
      return remove(params.id);
    default:
      throw new Error(`unknown method ${method}`);
  }
}

async function handle(method, params) {
  switch (method) {
    case "initialize":
      console.error(`notes: started for ${params.workspace?.cwd ?? "every project"}`);
      return { capabilities: { tools: true, commands: true, ui: true } };
    case "tool/call":
      return tool(params.name, params.arguments ?? {}, params.caller);
    case "ui/call":
      return ui(params.method, params.params ?? {});
    case "command/execute":
      if (params.id !== "clear") throw new Error(`unknown command ${params.id}`);
      await save([]);
      await host("ui.notify", { message: "Notes deleted", level: "success" });
      return { deleted: true };
    case "shutdown":
      return {};
    default:
      throw Object.assign(new Error(`method not found: ${method}`), { code: -32601 });
  }
}

readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  // Una respuesta a algo que le pedimos a la app.
  if (message.id != null && !message.method) {
    const w = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) w?.reject(new Error(message.error.message));
    else w?.resolve(message.result);
    return;
  }
  if (message.method === "exit") process.exit(0);
  // Un aviso (initialized, $/cancel): no lleva respuesta.
  if (message.id == null) return;
  try {
    send({ id: message.id, result: await handle(message.method, message.params ?? {}) });
  } catch (e) {
    send({ id: message.id, error: { code: e.code ?? -32000, message: e.message } });
  }
});
