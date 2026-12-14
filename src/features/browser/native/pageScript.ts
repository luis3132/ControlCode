import type { Mock } from "../ipc";
import { postToPage, setPageScript, watchPage } from "./ipc";

/**
 * Lo que una página nativa tiene que saber antes de su primer pedido: las respuestas simuladas y
 * si se está anotando la red. Va adelante del script, en cada documento. La lista de respuestas
 * vive acá porque sobrevive a las recargas; con la página abierta, los cambios se le avisan.
 */
const lists = new Map<string, Mock[]>();
const recording = new Set<string>();

export const nativeMocks = (viewId: string): Mock[] => lists.get(viewId) ?? [];

/** `script` con lo suyo de esta página adelante. */
export function scriptFor(viewId: string, script: string): string {
  const mocks = nativeMocks(viewId);
  return [
    recording.has(viewId) ? "self.__controlcode_net=true;" : "",
    mocks.length ? `self.__controlcode_mocks=${JSON.stringify(mocks)};` : "",
    script,
  ].filter(Boolean).join("\n");
}

/** Anotar (o dejar de anotar) la red desde la próxima carga. */
export async function recordNetwork(viewId: string, script: string, on: boolean): Promise<void> {
  if (on) recording.add(viewId);
  else recording.delete(viewId);
  await watchPage(viewId, on);
  await setPageScript(viewId, scriptFor(viewId, script));
}

async function save(viewId: string, script: string, mocks: Mock[]): Promise<void> {
  if (mocks.length) lists.set(viewId, mocks);
  else lists.delete(viewId);
  await setPageScript(viewId, scriptFor(viewId, script));
  await postToPage(viewId, { source: "controlcode", type: "mocks", mocks });
}

export async function addNativeMock(viewId: string, script: string, mock: Partial<Mock> & { url: string }): Promise<void> {
  const status = mock.status ?? 200;
  if (!mock.url.trim()) throw new Error("La regla necesita una URL (o un pedazo de URL).");
  if (status < 100 || status > 599) throw new Error(`${status} no es un código de respuesta.`);
  await save(viewId, script, [...nativeMocks(viewId), {
    id: crypto.randomUUID(), method: mock.method?.trim().toUpperCase() || null, url: mock.url, status,
    body: mock.body ?? "", contentType: mock.contentType ?? null, delayMs: mock.delayMs ?? 0, times: mock.times ?? null, hits: 0,
  }]);
}

/** Borra una (alcanza con el principio del id, que es lo que se muestra) o todas. */
export async function clearNativeMocks(viewId: string, script: string, id?: string): Promise<number> {
  const before = nativeMocks(viewId);
  const left = id ? before.filter((m) => !m.id.startsWith(id)) : [];
  await save(viewId, script, left);
  return before.length - left.length;
}

/** La página usó una. Su copia ya la contó; acá se cuenta para la próxima carga. */
export function countNativeMock(viewId: string, script: string, id: string): void {
  const mocks = nativeMocks(viewId);
  if (!mocks.some((m) => m.id === id)) return;
  lists.set(viewId, mocks.map((m) => (m.id === id ? { ...m, hits: m.hits + 1 } : m)));
  setPageScript(viewId, scriptFor(viewId, script)).catch(() => undefined);
}

export function forgetPage(viewId: string): void {
  lists.delete(viewId);
  recording.delete(viewId);
}
