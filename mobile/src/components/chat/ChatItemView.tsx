import { memo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { duration, summaryText, tokens } from "@/lib/chat/format";
import { questionsOf } from "@/lib/chat/questions";
import type { ChatItem, ToolItem } from "@/lib/chat/types";
import { colors, mono } from "../theme";
import { styles } from "../ui";
import { CodeBlock, Markdown } from "./Markdown";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const RESULT_HEIGHT = 260;

/** Una línea que se abre al tocarla. */
function Fold({ title, detail, color, startOpen = false, children }: {
  title: string;
  detail?: string;
  color?: string;
  startOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(startOpen);
  return (
    <View style={{ gap: 8 }}>
      <Pressable
        onPress={() => setOpen(!open)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        hitSlop={6}
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        <Text style={[styles.muted, color ? { color } : null]} numberOfLines={open ? undefined : 2}>
          {open ? "▾ " : "▸ "}{title}
          {detail ? <Text style={{ color: colors.faint }}>{`  ${detail}`}</Text> : null}
        </Text>
      </Pressable>
      {open ? children : null}
    </View>
  );
}

function DiffView({ lines }: { lines: string[] }) {
  return (
    <View style={{ backgroundColor: colors.codeBg, borderRadius: 8, borderWidth: 1, borderColor: colors.border, maxHeight: 320, overflow: "hidden" }}>
      <ScrollView nestedScrollEnabled>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingVertical: 8 }}>
          <View>
            {lines.map((line, i) => (
              <Text
                key={i}
                style={[mono, {
                  fontSize: 12,
                  lineHeight: 17,
                  paddingHorizontal: 10,
                  color: line.startsWith("+") ? colors.success : line.startsWith("-") ? colors.danger : colors.muted,
                  backgroundColor: line.startsWith("+") ? colors.addedBg : line.startsWith("-") ? colors.removedBg : undefined,
                }]}
              >
                {line || " "}
              </Text>
            ))}
          </View>
        </ScrollView>
      </ScrollView>
    </View>
  );
}

function Result({ tool }: { tool: ToolItem }) {
  const r = tool.result;
  if (!r) return null;
  return (
    <>
      {r.content ? <CodeBlock text={r.content} maxHeight={RESULT_HEIGHT} /> : null}
      {r.images > 0 ? <Text style={styles.muted}>{r.images === 1 ? "Devolvió una imagen" : `Devolvió ${r.images} imágenes`}</Text> : null}
      {r.truncated ? <Text style={[styles.muted, { fontSize: 12 }]}>Recortado: entero se ve en la computadora.</Text> : null}
    </>
  );
}

function Todos({ input }: { input: Record<string, unknown> }) {
  const todos = Array.isArray(input.todos) ? (input.todos as Record<string, unknown>[]) : [];
  return (
    <View style={{ gap: 4 }}>
      {todos.map((todo, i) => {
        const done = todo?.status === "completed";
        const now = todo?.status === "in_progress";
        return (
          <Text key={i} style={[styles.text, { color: done ? colors.faint : colors.text, textDecorationLine: done ? "line-through" : "none", fontWeight: now ? "600" : "400" }]}>
            {done ? "☑ " : now ? "▸ " : "☐ "}{str(now ? todo.activeForm || todo.content : todo?.content)}
          </Text>
        );
      })}
    </View>
  );
}

function ToolBody({ tool }: { tool: ToolItem }) {
  const input = tool.input ?? {};
  switch (tool.name) {
    case "Bash":
      return (
        <>
          <CodeBlock text={`$ ${str(input.command)}`} maxHeight={RESULT_HEIGHT} />
          <Result tool={tool} />
        </>
      );
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return (
        <>
          <Text style={[styles.muted, mono, { fontSize: 12 }]} selectable>{str(input.file_path) || str(input.notebook_path)}</Text>
          {tool.diff ? <DiffView lines={tool.diff} /> : null}
          {tool.result?.isError ? <Result tool={tool} /> : null}
        </>
      );
    case "TodoWrite":
      return <Todos input={input} />;
    case "Task":
    case "Agent":
      return (
        <>
          {str(input.prompt) ? <Fold title="Lo que se le pidió"><Text style={styles.muted} selectable>{str(input.prompt)}</Text></Fold> : null}
          {tool.children.length > 0 ? (
            <View style={{ gap: 10, paddingLeft: 10, borderLeftWidth: 2, borderLeftColor: colors.border }}>
              {tool.children.map((child) => <ChatItemView key={child.id} item={child} />)}
            </View>
          ) : null}
          {tool.result ? (tool.result.isError ? <Result tool={tool} /> : <Markdown text={tool.result.content} />) : null}
        </>
      );
    case "ExitPlanMode":
      return <Markdown text={str(input.plan)} />;
    case "AskUserQuestion":
      return (
        <>
          {questionsOf(input).map((q) => <Text key={q.question} style={styles.muted}>{q.question}</Text>)}
          <Result tool={tool} />
        </>
      );
    default:
      return (
        <>
          {Object.entries(input).map(([key, value]) => (
            <Text key={key} style={[styles.muted, mono, { fontSize: 12 }]} selectable>
              {key}: {typeof value === "string" ? value : JSON.stringify(value)}
            </Text>
          ))}
          <Result tool={tool} />
        </>
      );
  }
}

/** Lo que se lee sin abrir: el plan que hay que aprobar y la lista de tareas. */
const STARTS_OPEN = new Set(["ExitPlanMode", "TodoWrite"]);

function ToolCard({ tool, live }: { tool: ToolItem; live: boolean }) {
  const failed = tool.result?.isError ?? false;
  const mark = failed ? "✕" : tool.result ? "✓" : live ? "…" : "–";
  return (
    <View style={{ backgroundColor: colors.surface, borderRadius: 10, borderWidth: 1, borderColor: failed ? colors.danger : colors.border, paddingHorizontal: 12, paddingVertical: 10 }}>
      <Fold
        title={`${mark} ${tool.label || tool.name}`}
        detail={tool.summary ? summaryText(tool.summary) : undefined}
        color={failed ? colors.danger : colors.text}
        startOpen={STARTS_OPEN.has(tool.name)}
      >
        <ToolBody tool={tool} />
      </Fold>
    </View>
  );
}

function Bubble({ children, faded }: { children: ReactNode; faded?: boolean }) {
  return (
    <View style={{ alignSelf: "flex-end", maxWidth: "88%", backgroundColor: colors.bubble, borderRadius: 14, borderBottomRightRadius: 4, paddingHorizontal: 14, paddingVertical: 10, opacity: faded ? 0.55 : 1 }}>
      {children}
    </View>
  );
}

/** Un mensaje que espera a que termine el turno. */
export function QueuedMessage({ text }: { text: string }) {
  return (
    <Bubble faded>
      <Text style={styles.text}>{text}</Text>
      <Text style={[styles.muted, { fontSize: 11 }]}>En espera</Text>
    </Bubble>
  );
}

/** Una cosa de la conversación. `live` = hay un turno corriendo. */
export const ChatItemView = memo(function ChatItemView({ item, live = false }: { item: ChatItem; live?: boolean }) {
  switch (item.kind) {
    case "user":
      return (
        <Bubble>
          {item.text ? <Text style={styles.text} selectable>{item.text}</Text> : null}
          {item.images > 0 ? <Text style={styles.muted}>{item.images === 1 ? "1 imagen" : `${item.images} imágenes`}</Text> : null}
        </Bubble>
      );
    case "text":
      return <Markdown text={item.text} />;
    case "thinking":
      return item.text || item.streaming ? (
        <Fold title={item.streaming ? "Pensando…" : "Lo que pensó"} color={colors.faint}>
          <Text style={[styles.muted, { fontStyle: "italic", lineHeight: 19 }]} selectable>{item.text}</Text>
        </Fold>
      ) : null;
    case "tool":
      return <ToolCard tool={item} live={live} />;
    case "command":
      return (
        <View style={{ gap: 6 }}>
          <Text style={[styles.muted, mono]}>/{item.name.replace(/^\//, "")} {item.args}</Text>
          {item.output ? <CodeBlock text={item.output} maxHeight={RESULT_HEIGHT} /> : null}
        </View>
      );
    case "compacted":
      return item.summary ? (
        <Fold title="Se resumió la conversación" color={colors.faint}><Markdown text={item.summary} /></Fold>
      ) : (
        <Text style={[styles.muted, { textAlign: "center" }]}>Se resumió la conversación</Text>
      );
    case "result": {
      const parts = [
        item.durationMs !== null ? duration(item.durationMs) : null,
        item.tokensOut !== null ? `${tokens(item.tokensOut)} tokens` : null,
        item.costUsd !== null ? `US$ ${item.costUsd.toFixed(2)}` : null,
      ].filter(Boolean);
      return (
        <View style={{ gap: 4 }}>
          {!item.ok ? <Text style={[styles.text, { color: colors.danger }]} selectable>{item.error ?? "El turno terminó con un error."}</Text> : null}
          {parts.length > 0 ? <Text style={{ color: colors.faint, fontSize: 12 }}>{parts.join(" · ")}</Text> : null}
        </View>
      );
    }
    case "notice":
      return <Text style={[styles.muted, { textAlign: "center", color: item.tone === "error" ? colors.danger : colors.faint }]}>{item.text}</Text>;
    case "side":
      return (
        <View style={{ borderWidth: 1, borderStyle: "dashed", borderColor: colors.border, borderRadius: 10, padding: 12, gap: 8 }}>
          <Text style={styles.muted}>Pregunta al margen: {item.question}</Text>
          {item.items.map((child) => <ChatItemView key={child.id} item={child} live={item.running} />)}
          {item.running && item.items.length === 0 ? <Text style={styles.muted}>Pensando…</Text> : null}
        </View>
      );
  }
});
