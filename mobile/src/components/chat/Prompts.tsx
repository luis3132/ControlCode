import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";

import { answersOf, questionsOf, togglePick } from "@/lib/chat/questions";
import type { DesktopConnection } from "@/lib/connection";
import type { Approval } from "@/lib/types";
import { ApprovalCard } from "../PendingCards";
import { colors } from "../theme";
import { Button, Card, styles } from "../ui";

const GONE = "Ya no espera: venció o lo resolvió otro.";
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Props {
  approval: Approval;
  conn: DesktopConnection;
}

/** Lo que un agente espera: un permiso, la respuesta a una pregunta o el visto a un plan. */
export function PromptCard({ approval, conn }: Props) {
  // Una pregunta que llegó recortada o rara igual se puede rechazar como cualquier permiso.
  if (approval.toolName === "AskUserQuestion" && questionsOf(approval.input).length > 0) return <QuestionCard approval={approval} conn={conn} />;
  if (approval.toolName === "ExitPlanMode" && approval.tabId) return <PlanCard approval={approval} conn={conn} />;
  return <ApprovalCard approval={approval} conn={conn} />;
}

function QuestionCard({ approval, conn }: Props) {
  const questions = questionsOf(approval.input);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"answer" | "skip" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const answers = answersOf(questions, picked, other);
  const complete = questions.every((q) => answers[q.question]);

  const run = async (kind: "answer" | "skip") => {
    setBusy(kind);
    setError(null);
    try {
      const { decided } = kind === "answer"
        ? await conn.request<{ decided: boolean }>("approval.answer", { id: approval.id, answers })
        : await conn.request<{ decided: boolean }>("approval.decide", { id: approval.id, allow: false });
      if (!decided) setError(GONE);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card style={{ borderColor: colors.accent, gap: 14 }}>
      {questions.map((q) => (
        <View key={q.question} style={{ gap: 8 }}>
          {q.header ? <Text style={[styles.muted, { color: colors.accent }]}>{q.header}</Text> : null}
          <Text style={[styles.text, { fontWeight: "600" }]}>{q.question}</Text>
          {q.options.map((o) => {
            const on = (picked[q.question] ?? []).includes(o.label);
            return (
              <Pressable
                key={o.label}
                accessibilityRole={q.multiSelect ? "checkbox" : "radio"}
                accessibilityState={{ checked: on }}
                onPress={() => setPicked((now) => ({ ...now, [q.question]: togglePick(q, now[q.question] ?? [], o.label) }))}
                style={{ borderWidth: 1, borderColor: on ? colors.accent : colors.border, backgroundColor: on ? colors.bubble : colors.surfaceHigh, borderRadius: 10, padding: 10, gap: 2 }}
              >
                <Text style={styles.text}>{o.label}</Text>
                {o.description ? <Text style={styles.muted}>{o.description}</Text> : null}
              </Pressable>
            );
          })}
          <TextInput
            value={other[q.question] ?? ""}
            onChangeText={(text) => setOther((now) => ({ ...now, [q.question]: text }))}
            placeholder="Otra respuesta…"
            placeholderTextColor={colors.faint}
            style={styles.input}
          />
        </View>
      ))}
      <View style={styles.row}>
        <Button title="Responder" onPress={() => run("answer")} busy={busy === "answer"} disabled={!complete || !!busy} style={{ flex: 1 }} />
        <Button title="No responder" variant="ghost" onPress={() => run("skip")} busy={busy === "skip"} disabled={!!busy} />
      </View>
      {error ? <Text style={[styles.muted, { color: colors.danger }]}>{error}</Text> : null}
    </Card>
  );
}

/**
 * El plan se lee arriba, en la conversación; acá se decide, con las mismas salidas que en
 * la computadora. Aprobar cambia también el modo: si quedara en "Planificar", el próximo
 * mensaje volvería a planear en vez de seguir.
 */
function PlanCard({ approval, conn }: Props) {
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tabId = approval.tabId!;

  const run = async (kind: "acceptEdits" | "default" | "keep") => {
    setBusy(kind);
    setError(null);
    try {
      if (kind !== "keep") await conn.request("chat.set", { tabId, permissionMode: kind });
      const { decided } = await conn.request<{ decided: boolean }>("approval.decide", { id: approval.id, allow: kind !== "keep" });
      if (!decided) setError(GONE);
      else if (kind === "keep" && feedback.trim()) await conn.request("chat.send", { tabId, text: feedback.trim() });
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card style={{ borderColor: colors.accent }}>
      <Text style={styles.title}>¿Seguir con este plan?</Text>
      <Button title="Sí, y aceptar las ediciones" onPress={() => run("acceptEdits")} busy={busy === "acceptEdits"} disabled={!!busy} />
      <Button title="Sí, y preguntar antes de editar" variant="secondary" onPress={() => run("default")} busy={busy === "default"} disabled={!!busy} />
      <TextInput
        value={feedback}
        onChangeText={setFeedback}
        placeholder="Qué cambiar del plan…"
        placeholderTextColor={colors.faint}
        style={styles.input}
        multiline
      />
      <Button title="Seguir planeando" variant="ghost" onPress={() => run("keep")} busy={busy === "keep"} disabled={!!busy} />
      {error ? <Text style={[styles.muted, { color: colors.danger }]}>{error}</Text> : null}
    </Card>
  );
}
