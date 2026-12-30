import { Stack, router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";

import { AskCard } from "@/components/PendingCards";
import { PromptCard } from "@/components/chat/Prompts";
import { StatusLine } from "@/components/StatusLine";
import { colors, mono } from "@/components/theme";
import { Button, Card, Dot, Empty, SectionTitle, styles } from "@/components/ui";
import { useDesktop, useDesktops } from "@/lib/desktops";
import { ago } from "@/lib/chat/format";
import type { Session, SessionState, Tab } from "@/lib/types";

const STATE: Record<SessionState, [string, string]> = {
  waiting: ["Te espera", colors.warning],
  working: ["Trabajando", colors.accent],
  done: ["Terminó", colors.success],
  starting: ["Arrancando", colors.muted],
  idle: ["Sin nada en curso", colors.faint],
  asleep: ["Dormida", colors.faint],
};

const asTerminal = (tab: Tab): Session => ({
  id: tab.id, title: tab.title, agentId: tab.agentId, agentLabel: tab.agentLabel,
  chat: false, view: "terminal", approvals: false, state: "idle", since: null,
});

/** Una sesión del workspace: con quién es y en qué anda. */
function SessionRow({ session, desktopId }: { session: Session; desktopId: string }) {
  const [label, color] = STATE[session.state] ?? STATE.idle;
  const open = () =>
    router.push({
      pathname: session.chat ? "/desktop/[id]/session/[tabId]" : "/desktop/[id]/tab/[tabId]",
      params: { id: desktopId, tabId: session.id, title: session.title },
    });
  return (
    <Pressable onPress={open} accessibilityRole="button">
      {({ pressed }) => (
        <Card style={{ opacity: pressed ? 0.7 : 1, gap: 6, borderColor: session.state === "waiting" ? colors.warning : colors.border }}>
          <Text style={styles.title} numberOfLines={1}>{session.title || session.agentLabel}</Text>
          <View style={styles.row}>
            <Dot color={color} />
            <Text style={[styles.muted, { flex: 1 }]} numberOfLines={1}>
              {label}{session.since ? ` · ${ago(session.since)}` : ""}
            </Text>
            <Text style={[styles.muted, { fontSize: 12 }]}>{session.agentLabel}</Text>
          </View>
        </Card>
      )}
    </Pressable>
  );
}

/** Un PC: lo que está esperando por vos (permisos, preguntas) y las sesiones de su workspace. */
export default function DesktopScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { remove } = useDesktops();
  const { desktop, conn, snapshot } = useDesktop(id);
  const [refreshing, setRefreshing] = useState(false);

  if (!desktop || !conn) return <Empty title="Esa computadora ya no está emparejada." />;
  const state = snapshot?.state;

  const refresh = async () => {
    setRefreshing(true);
    await conn.refresh();
    setRefreshing(false);
  };

  const forget = () =>
    Alert.alert("Olvidar esta computadora", `El teléfono deja de poder manejar ${desktop.name}. Para volver, hay que emparejarlo de nuevo.`, [
      { text: "Cancelar", style: "cancel" },
      {
        text: "Olvidar",
        style: "destructive",
        onPress: async () => {
          await conn.request("unpair").catch(() => {});
          await remove(desktop.id);
          router.replace("/");
        },
      },
    ]);

  const online = snapshot?.status === "online";
  const workspace = state?.workspace;
  // Un Control Code anterior no manda el workspace: ahí se ven todas las tabs, como terminal.
  const sessions: Session[] = workspace?.sessions ?? (workspace === undefined ? (state?.tabs ?? []).map(asTerminal) : []);
  // Lo que pide una sesión de la lista se contesta adentro de ella, con la conversación a la
  // vista (acá queda marcada). Arriba va lo demás: la flota y las otras carpetas.
  const inside = new Set(sessions.filter((s) => s.chat).map((s) => s.id));
  const elsewhere = (x: { tabId?: string | null }) => !x.tabId || !inside.has(x.tabId);
  const approvals = state?.approvals.filter(elsewhere) ?? [];
  const asks = state?.asks.filter(elsewhere) ?? [];
  const calling = new Set([...(state?.approvals ?? []), ...(state?.asks ?? [])].map((x) => x.tabId));

  return (
    <>
      <Stack.Screen options={{ title: state?.name ?? desktop.name }} />
      <ScrollView
        style={styles.screen}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.muted} />}
      >
        <StatusLine snapshot={snapshot} />

        {approvals.length > 0 || asks.length > 0 ? (
          <>
            <SectionTitle>Esperando por vos</SectionTitle>
            {approvals.map((a) => <PromptCard key={a.id} approval={a} conn={conn} />)}
            {asks.map((a) => <AskCard key={a.id} ask={a} conn={conn} />)}
          </>
        ) : null}

        <View style={[styles.row, { justifyContent: "space-between", marginTop: 8 }]}>
          <View style={{ flexShrink: 1 }}>
            <SectionTitle>{workspace?.name ?? "Sesiones"}</SectionTitle>
            {workspace ? <Text style={[styles.muted, mono, { fontSize: 11 }]} numberOfLines={1} ellipsizeMode="head">{workspace.cwd}</Text> : null}
          </View>
          <Button
            title="Nuevo agente"
            variant="secondary"
            disabled={!online}
            onPress={() => router.push(`/desktop/${encodeURIComponent(desktop.id)}/launch`)}
            style={{ minHeight: 36 }}
          />
        </View>

        {sessions.map((s) => <SessionRow key={s.id} session={calling.has(s.id) ? { ...s, state: "waiting" } : s} desktopId={desktop.id} />)}
        {state && sessions.length === 0 ? <Text style={styles.muted}>No hay sesiones abiertas.</Text> : null}

        <Button title="Olvidar esta computadora" variant="ghost" onPress={forget} style={{ marginTop: 24 }} />
      </ScrollView>
    </>
  );
}
