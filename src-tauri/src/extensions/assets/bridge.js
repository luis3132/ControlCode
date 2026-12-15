// window.controlcode: lo que tiene una vista de extensión para hablar con la app.
// La app lo inyecta en cada HTML de la extensión. Habla por postMessage con la ventana de
// la app, que sabe de qué extensión y de qué vista es este iframe.
(() => {
  "use strict";
  if (window.controlcode) return;
  const pending = new Map();
  const listeners = new Map();
  /** Los eventos que llegaron sin nadie escuchándolos, por nombre. */
  const early = new Map();
  const EARLY_MAX = 50;
  const deliver = (fns, data) => {
    for (const fn of fns) {
      try {
        fn(data);
      } catch (err) {
        console.error(err);
      }
    }
  };
  let next = 1;
  let context = null;
  let state;
  let markReady;
  const ready = new Promise((resolve) => (markReady = resolve));

  const post = (message) => window.parent.postMessage({ __ccext: 1, ...message }, "*");
  const request = (kind, payload) =>
    new Promise((resolve, reject) => {
      const id = next++;
      pending.set(id, { resolve, reject });
      post({ kind, id, ...payload });
    });
  const host = (method, params) => request("host", { method, params: params ?? {} });

  const applyTheme = (vars) => {
    const root = document.documentElement;
    for (const [name, value] of Object.entries(vars || {})) root.style.setProperty(name, value);
    if (vars && vars["--cc-scheme"]) root.style.colorScheme = vars["--cc-scheme"];
  };

  window.addEventListener("message", (e) => {
    if (e.source !== window.parent) return;
    const m = e.data;
    if (!m || m.__ccext !== 1) return;
    if (m.kind === "reply") {
      const waiting = pending.get(m.id);
      if (!waiting) return;
      pending.delete(m.id);
      if (m.error != null) waiting.reject(new Error(m.error));
      else waiting.resolve(m.result);
    } else if (m.kind === "init") {
      context = Object.freeze(m.context);
      state = m.state;
      applyTheme(m.theme);
      markReady(context);
    } else if (m.kind === "theme") {
      applyTheme(m.theme);
    } else if (m.kind === "event") {
      const fns = listeners.get(m.event);
      if (!fns || fns.size === 0) {
        // Nadie escucha todavía (un módulo que no cargó): se guarda para el primero que se
        // anote. Así no se pierde, por ejemplo, el `view.open` que llega junto con el `init`.
        const queue = early.get(m.event) || [];
        if (queue.length < EARLY_MAX) queue.push(m.data);
        early.set(m.event, queue);
        return;
      }
      deliver(fns, m.data);
    }
  });

  window.controlcode = Object.freeze({
    /** Resuelve con el contexto cuando la app ya le habló a esta vista. */
    ready,
    get context() {
      return context;
    },
    /** Llama a un método de su backend (`ui/call`). */
    call: (method, params) => request("call", { method, params: params ?? {} }),
    /** Escucha lo que su backend manda con `ui/emit`. Devuelve cómo dejar de escuchar. */
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      const queued = early.get(event);
      if (queued) {
        early.delete(event);
        // Después de que `on` vuelve: quien se anota termina de prepararse antes de recibir.
        queueMicrotask(() => queued.forEach((data) => deliver([fn], data)));
      }
      return () => listeners.get(event)?.delete(fn);
    },
    /** Lo que sobrevive a cerrar y volver a abrir la vista. */
    state: Object.freeze({
      get: () => state,
      set(value) {
        state = value;
        post({ kind: "state", state: value });
      },
    }),
    host: Object.freeze({
      workspace: Object.freeze({ info: () => host("workspace.info") }),
      storage: Object.freeze({
        get: (key, opts) => host("storage.get", { key, ...opts }),
        set: (key, value, opts) => host("storage.set", { key, value, ...opts }),
        delete: (key, opts) => host("storage.delete", { key, ...opts }),
        keys: (opts) => host("storage.keys", { ...opts }),
      }),
      ui: Object.freeze({
        notify: (message, level) => host("ui.notify", { message, level }),
        // El globo del botón de esta vista en las barras de la app. 0 lo saca.
        badge: (count, options = {}) => host("ui.badge", { view: options.view ?? context?.viewId, count, variant: options.variant, label: options.label }),
        // Abre (o trae al frente) otra vista de pestaña de esta extensión; le llega `data`
        // como evento `view.open`, aunque recién esté cargando.
        openView: (view, data) => host("ui.openView", { view, data }),
      }),
      fs: Object.freeze({
        read: (path) => host("fs.read", { path }),
        list: (path) => host("fs.list", { path }),
        stat: (path) => host("fs.stat", { path }),
      }),
      editor: Object.freeze({ open: (path, opts) => host("editor.open", { path, ...opts }) }),
    }),
  });
  post({ kind: "hello" });
})();
