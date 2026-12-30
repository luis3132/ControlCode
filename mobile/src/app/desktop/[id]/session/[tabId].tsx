import { Stack, router, useLocalSearchParams } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Pressable, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AskCard } from "@/components/PendingCards";
import { ChatItemView, QueuedMessage } from "@/components/chat/ChatItemView";
import { PromptCard } from "@/components/chat/Prompts";
import { SettingsSheet } from "@/components/chat/SettingsSheet";
import { colors } from "@/components/theme";
import { Button, Empty, styles } from "@/components/ui";
import { duration, EFFORT_LABEL, MODE_LABEL, tokens } from "@/lib/chat/format";
import type { ChatItem, ChatMeta } from "@/lib/chat/types";
import { useChat } from "@/lib/chat/useChat";
import { useDesktop } from "@/lib/desktops";

function Working({ meta }: { meta: ChatMeta }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const parts = [
    meta.startedAt ? duration(now - meta.startedAt) : null,
    meta.usage?.output ? `${tokens(meta.usage.output)} tokens` : null,
  ].filter(Boolean);
  return (
    <View style={styles.row}>
      <ActivityIndicator size="small" color={colors.accent} />
      <Text style={styles.muted}>Trabajando…{parts.length > 0 ? `  ${parts.join(" · ")}` : ""}</Text>
    </View>
  );
}

/** Con qué corre y cuánto contexto lleva, arriba del campo de texto. Tocarlo abre los ajustes. */
function MetaLine({ meta, onPress }: { meta: ChatMeta; onPress: () => void }) {
  const { used, window } = meta.context;
  const parts = [
    meta.view === "terminal" ? "En la consola" : null,
    meta.model,
    meta.effort ? EFFORT_LABEL[meta.effort] ?? meta.effort : null,
    meta.permissionMode ? MODE_LABEL[meta.permissionMode]?.[0] ?? meta.permissionMode : null,
    used ? (window ? `${Math.round((used / window) * 100)}% de contexto` : `${tokens(used)} de contexto`) : null,
  ].filter(Boolean);
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel="Ajustes de la sesión" hitSlop={8} style={({ pressed }) => ({ paddingHorizontal: 12, paddingTop: 8, opacity: pressed ? 0.6 : 1 })}>
      <Text style={[styles.muted, { fontSize: 12 }]} numberOfLines={1}>⚙ {parts.join(" · ") || "Ajustes"}</Text>
    </Pressable>
  );
}

/**
 * Una sesión: la conversación con el agente, dibujada en el teléfono con los datos que
 * manda el PC (no es una imagen de su pantalla). Los permisos y preguntas de esa sesión se
 * contestan acá mismo, abajo de todo.
 */
export default function SessionScreen() {
  const { id, tabId, title } = useLocalSearchParams<{ id: string; tabId: string; title?: string }>();
  const { conn, snapshot } = useDesktop(id);
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const online = snapshot?.status === "online";
  const { session, chat, error, loadingEarlier } = useChat(conn, tabId, online);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);

  // La lista va invertida: lo último queda pegado abajo y las páginas viejas se cargan al
  // llegar arriba, sin tener que acomodar el scroll a mano.
  const data = useMemo(() => (chat ? [...chat.items].reverse() : []), [chat]);
  const meta = chat?.meta ?? null;
  const working = meta?.working ?? false;
  const info = snapshot?.state?.workspace?.sessions.find((s) => s.id === tabId);
  const approvals = snapshot?.state?.approvals.filter((a) => a.tabId === tabId) ?? [];
  const asks = snapshot?.state?.asks.filter((a) => a.tabId === tabId) ?? [];
  const name = info?.title || title || info?.agentLabel || "";

  const renderItem = useCallback(({ item }: { item: ChatItem }) => <ChatItemView item={item} live={working} />, [working]);

  const act = async (method: string, params: Record<string, unknown>) => {
    if (!conn) return false;
    setSending(true);
    setSendError(null);
    try {
      await conn.request(method, { tabId, ...params }, 30_000);
      return true;
    } catch (e) {
      setSendError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setSending(false);
    }
  };

  const send = async () => {
    const message = text.trim();
    // Solo se borra lo que se mandó: mientras tanto se pudo seguir escribiendo.
    if (message && (await act("chat.send", { text: message }))) setText((now) => (now.trim() === message ? "" : now));
  };

  const openTerminal = () => router.push({ pathname: "/desktop/[id]/tab/[tabId]", params: { id, tabId, title: name } });

  if (!conn) return <Empty title="Esa computadora ya no está emparejada." />;

  return (
    <KeyboardAvoidingView style={styles.screen} behavior="padding" keyboardVerticalOffset={headerHeight}>
      <Stack.Screen
        options={{
          title: name,
          headerRight: meta?.view === "terminal"
            ? () => (
                <Pressable onPress={openTerminal} accessibilityRole="button" hitSlop={10}>
                  <Text style={{ color: colors.accent, fontSize: 15 }}>Terminal</Text>
                </Pressable>
              )
            : undefined,
        }}
      />

      {chat ? (
        <FlatList
          inverted
          data={data}
          keyExtractor={(item) => String(item.id)}
          renderItem={renderItem}
          contentContainerStyle={{ padding: 14, gap: 14 }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          onEndReached={() => void session.earlier()}
          onEndReachedThreshold={0.5}
          // Leyendo más arriba, lo que se va agregando abajo no mueve lo que se está leyendo.
          maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 80 }}
          // Invertida, el encabezado es lo de abajo de todo.
          ListHeaderComponent={
            <View style={{ gap: 14 }}>
              {meta!.queue.map((q, i) => <QueuedMessage key={i} text={q} />)}
              {approvals.map((a) => <PromptCard key={a.id} approval={a} conn={conn} />)}
              {asks.map((a) => <AskCard key={a.id} ask={a} conn={conn} />)}
              {working && approvals.length === 0 && asks.length === 0 ? <Working meta={meta!} /> : null}
            </View>
          }
          ListFooterComponent={loadingEarlier ? <ActivityIndicator color={colors.muted} /> : null}
        />
      ) : (
        <View style={{ flex: 1, justifyContent: "center" }}>
          {error ? (
            <Empty title="No se pudo abrir la conversación">{error}</Empty>
          ) : online ? (
            <ActivityIndicator color={colors.muted} />
          ) : (
            <Empty title="Esperando la conexión con la computadora…" />
          )}
        </View>
      )}
      {chat && data.length === 0 && !working ? (
        <Text style={[styles.muted, { textAlign: "center", padding: 16 }]}>Todavía no hay mensajes. Escribile algo.</Text>
      ) : null}

      <View style={{ backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border, paddingBottom: insets.bottom + 8, gap: 6 }}>
        {meta ? <MetaLine meta={meta} onPress={() => setSettings(true)} /> : null}
        {sendError || (chat && error) ? (
          <Text style={[styles.muted, { paddingHorizontal: 12, color: colors.danger }]}>{sendError ?? error}</Text>
        ) : chat && !online ? (
          <Text style={[styles.muted, { paddingHorizontal: 12 }]}>Sin conexión: esto es lo último que llegó.</Text>
        ) : null}
        <View style={[styles.row, { paddingHorizontal: 8, alignItems: "flex-end" }]}>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder={working && meta?.view === "chat" ? "Queda en espera hasta que termine…" : "Escribile al agente…"}
            placeholderTextColor={colors.faint}
            style={[styles.input, { flex: 1, maxHeight: 140 }]}
            multiline
          />
          {working && meta?.view === "chat" && !text.trim() ? (
            <Button title="Parar" variant="danger" onPress={() => void act("chat.stop", {})} busy={sending} disabled={!online} />
          ) : (
            <Button title="Enviar" onPress={send} busy={sending} disabled={!online || !chat || !text.trim()} />
          )}
        </View>
      </View>

      {meta ? <SettingsSheet visible={settings} onClose={() => setSettings(false)} tabId={tabId} meta={meta} conn={conn} /> : null}
    </KeyboardAvoidingView>
  );
}
