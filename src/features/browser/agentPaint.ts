/**
 * El color con el que se pintan un agente y el navegador que está manejando.
 *
 * El color no decora: es lo único que dice, de un vistazo y sin leer, que esa tab de
 * navegador la está usando un agente y **cuál**. Con dos agentes trabajando sobre el mismo
 * proyecto, "¿de quién es esta ventana?" se contesta mirando, y por eso el mismo color va
 * en las dos tabs: la del agente y la de su navegador.
 *
 * Puro: se prueba en Node y lo usan las dos tiras de tabs.
 */

export interface AgentPaint {
  /** Nombre del color, para los tests y para depurar. */
  name: string;
  /** La barrita del borde izquierdo de la tab. */
  strip: string;
  /** El icono y el texto cuando la tab no está activa. */
  ink: string;
  /** El fondo tenue de la tab. */
  tint: string;
  /** El mismo color en hex, para lo que no se pinta con clases (los bordes del canvas). */
  hex: string;
}

/**
 * Diez colores que se distinguen entre sí y del azul de "tab activa". Sin rojo: en esta app
 * el rojo es que algo falló. Son diez y no seis porque se REPARTEN (ver `agentPaint`): con
 * más agentes abiertos que colores, alguno tendría que repetir.
 */
export const AGENT_PAINTS: AgentPaint[] = [
  { name: "violeta", strip: "bg-violet-500", ink: "text-violet-600 dark:text-violet-300", tint: "bg-violet-500/8", hex: "#8b5cf6" },
  { name: "esmeralda", strip: "bg-emerald-500", ink: "text-emerald-600 dark:text-emerald-300", tint: "bg-emerald-500/8", hex: "#10b981" },
  { name: "ámbar", strip: "bg-amber-500", ink: "text-amber-600 dark:text-amber-300", tint: "bg-amber-500/8", hex: "#f59e0b" },
  { name: "fucsia", strip: "bg-fuchsia-500", ink: "text-fuchsia-600 dark:text-fuchsia-300", tint: "bg-fuchsia-500/8", hex: "#d946ef" },
  { name: "cian", strip: "bg-cyan-500", ink: "text-cyan-600 dark:text-cyan-300", tint: "bg-cyan-500/8", hex: "#06b6d4" },
  { name: "lima", strip: "bg-lime-500", ink: "text-lime-600 dark:text-lime-300", tint: "bg-lime-500/8", hex: "#84cc16" },
  { name: "naranja", strip: "bg-orange-500", ink: "text-orange-600 dark:text-orange-300", tint: "bg-orange-500/8", hex: "#f97316" },
  { name: "rosa", strip: "bg-pink-500", ink: "text-pink-600 dark:text-pink-300", tint: "bg-pink-500/8", hex: "#ec4899" },
  { name: "índigo", strip: "bg-indigo-500", ink: "text-indigo-600 dark:text-indigo-300", tint: "bg-indigo-500/8", hex: "#6366f1" },
  { name: "verde azulado", strip: "bg-teal-500", ink: "text-teal-600 dark:text-teal-300", tint: "bg-teal-500/8", hex: "#14b8a6" },
];

/** El color que le tocaría a un id si estuviera libre: el de antes de repartir. */
export function preferredPaint(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % AGENT_PAINTS.length;
}

const STORAGE_KEY = "controlcode.agentPaints";
/** Cuántas asignaciones se recuerdan: las de tareas de la flota que ya terminaron no se
 *  liberan solas, y pasado esto se olvidan las más viejas. */
const KEEP = 64;

/** id → índice en `AGENT_PAINTS`, en el orden en que se asignaron (el más viejo primero). */
const assigned = new Map<string, number>(loadAssigned());
/** Las tabs de agente que hay ahora en esta ventana. Lo mantiene `syncAgentTabs`. */
let liveTabs = new Set<string>();

function loadAssigned(): [string, number][] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((e): e is [string, number] =>
      Array.isArray(e) && typeof e[0] === "string" && Number.isInteger(e[1]) && e[1] >= 0 && e[1] < AGENT_PAINTS.length);
  } catch {
    return [];
  }
}

function saveAssigned(): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY, JSON.stringify([...assigned]));
  } catch {
    /* sin storage: el reparto vale igual mientras dure la sesión */
  }
}

/**
 * El color de un agente: el mismo en su tab, en sus pestañas de navegador y en todo lo que
 * toca, y DISTINTO del de cualquier otro agente abierto.
 *
 * Antes salía solo de un hash del id: dos agentes podían caer en el mismo color, y entonces
 * el color no decía de quién era nada. Ahora se reparte: el primero que lo pide se queda con
 * el que le toca por su id si está libre, y si no con uno que no tenga nadie. Se guarda, así
 * que después de reabrir la app cada uno sigue con el suyo; se libera al cerrar su tab.
 *
 * Con más agentes abiertos que colores, se repite el menos usado: no hay otra.
 */
export function agentPaint(id: string): AgentPaint {
  const known = assigned.get(id);
  if (known !== undefined && !takenByOther(known, id)) return AGENT_PAINTS[known];
  const index = pickFree(id);
  assigned.delete(id);
  assigned.set(id, index);
  for (const old of [...assigned.keys()].slice(0, Math.max(0, assigned.size - KEEP))) assigned.delete(old);
  saveAssigned();
  return AGENT_PAINTS[index];
}

/** Otro agente abierto ya tiene ese color (una asignación vieja que chocó). */
function takenByOther(index: number, id: string): boolean {
  if (!liveTabs.has(id)) return false;
  for (const [other, i] of assigned) {
    if (i === index && other !== id && liveTabs.has(other)) {
      // El que lo tuvo primero se lo queda: es el que está más arriba en el mapa.
      return [...assigned.keys()].indexOf(other) < [...assigned.keys()].indexOf(id);
    }
  }
  return false;
}

/**
 * Un color para `id`. Primero uno que nadie tenga (el suyo si está libre); después uno que
 * solo tengan ids que ya no son tabs abiertas (tareas viejas); por último el menos usado.
 */
function pickFree(id: string): number {
  const preferred = preferredPaint(id);
  const holders = AGENT_PAINTS.map(() => ({ live: 0, any: 0 }));
  for (const [other, i] of assigned) {
    if (other === id) continue;
    holders[i].any += 1;
    if (liveTabs.has(other)) holders[i].live += 1;
  }
  const order = AGENT_PAINTS.map((_, k) => (preferred + k) % AGENT_PAINTS.length);
  return order.find((i) => holders[i].any === 0)
    ?? order.find((i) => holders[i].live === 0)
    ?? order.reduce((best, i) => (holders[i].live < holders[best].live ? i : best), preferred);
}

/**
 * Las tabs de agente que hay ahora en esta ventana: dos de ellas nunca comparten color. La
 * llama el store de tabs cada vez que cambia. No libera nada: al cambiar de workspace las
 * tabs del otro salen del store, y al volver tienen que seguir con su color.
 */
export function syncAgentTabs(ids: Iterable<string>): void {
  liveTabs = new Set(ids);
}

/** Se cerró el agente: su color queda libre para el próximo. */
export function releaseAgentPaint(id: string): void {
  liveTabs.delete(id);
  if (assigned.delete(id)) saveAssigned();
}

/** Para los tests. */
export function forgetAgentPaints(): void {
  assigned.clear();
  liveTabs = new Set();
}
