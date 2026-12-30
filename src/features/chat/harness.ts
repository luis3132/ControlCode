/**
 * Qué puede cada CLI en el chat. El dibujo es el mismo para todas (el backend traduce cada
 * dialecto a los mismos eventos, ver `src-tauri/src/chat/dialect.rs`); lo que cambia es lo
 * que cada una deja pedir desde afuera de su consola.
 */

export interface ChatCaps {
  /** La lista de `/` descrita por la propia CLI (el pedido `initialize`). */
  commands: boolean;
  /** `/btw`: una pregunta sobre una copia de la conversación. */
  side: boolean;
  /** El modelo y el esfuerzo que la sesión venía usando, leídos de su archivo. */
  sessionSettings: boolean;
  /** Acepta otro modo de permisos que el suyo. Kimi con `--prompt` no acepta ninguno. */
  modes: boolean;
  /** Manda sus preguntas de permiso a la app. Las demás corren sin nadie que conteste. */
  approvals: boolean;
}

const CLAUDE: ChatCaps = { commands: true, side: true, sessionSettings: true, modes: true, approvals: true };
const BASIC: ChatCaps = { commands: false, side: false, sessionSettings: false, modes: true, approvals: false };

const CAPS: Record<string, ChatCaps> = {
  "claude-code": CLAUDE,
  opencode: BASIC,
  codex: BASIC,
  "gemini-cli": BASIC,
  "kimi-code": { ...BASIC, modes: false },
};

/** Las CLIs que el chat sabe manejar. */
export const CHAT_AGENTS = Object.keys(CAPS);

export const chatCaps = (agentId: string): ChatCaps => CAPS[agentId] ?? BASIC;
