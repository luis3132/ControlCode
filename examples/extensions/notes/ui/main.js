// La vista: lista las notas y se actualiza sola cuando el backend avisa (ui/emit "changed"),
// así lo que agrega un agente aparece acá en el momento.
const list = document.getElementById("list");
const empty = document.getElementById("empty");
let known = new Set();

function render(notes) {
  list.replaceChildren(
    ...notes.map((note) => {
      const li = document.createElement("li");
      if (known.size && !known.has(note.id)) li.className = "new";
      const text = Object.assign(document.createElement("span"), { className: "text", textContent: note.text });
      const by = Object.assign(document.createElement("span"), {
        className: "by muted",
        textContent: `#${note.id} · ${note.by === "agent" ? "agent" : note.by === "cli" ? "CLI" : "you"}`,
      });
      const del = Object.assign(document.createElement("button"), { textContent: "Delete" });
      del.onclick = () => controlcode.call("delete", { id: note.id }).catch(show);
      li.append(text, by, del);
      return li;
    }),
  );
  known = new Set(notes.map((n) => n.id));
  empty.hidden = notes.length > 0;
}

const show = (e) => controlcode.host.ui.notify(String(e.message ?? e), "error");

document.getElementById("add").onsubmit = async (e) => {
  e.preventDefault();
  const input = document.getElementById("text");
  if (!input.value.trim()) return;
  await controlcode.call("add", { text: input.value }).catch(show);
  input.value = "";
};

controlcode.on("changed", render);
controlcode.ready.then(async (context) => {
  document.getElementById("where").textContent = context.workspace;
  render(await controlcode.call("list"));
});
