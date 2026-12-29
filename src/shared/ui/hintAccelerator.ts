const MODIFIERS: Record<string, string> = { "⌘": "Cmd", "⌥": "Alt", "⇧": "Shift", "⌃": "Ctrl" };
const KEYS: Record<string, string> = { "⌫": "Backspace", "↵": "Enter", "↩": "Enter" };

/** Un atajo escrito («⌥⌘C») como lo pide un menú nativo («Alt+Cmd+C»). `undefined` si no es uno. */
export function hintAccelerator(hint: string | undefined): string | undefined {
  const match = hint && /^([⌘⌥⇧⌃]*)([A-Z0-9⌫↵↩])$/u.exec(hint);
  if (!match) return undefined;
  return [...[...match[1]!].map((m) => MODIFIERS[m]!), KEYS[match[2]!] ?? match[2]!].join("+");
}
