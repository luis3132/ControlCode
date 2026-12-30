import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { EFFORT_LABEL, MODE_LABEL } from "@/lib/chat/format";
import type { ChatMeta, ChatOptions } from "@/lib/chat/types";
import type { DesktopConnection } from "@/lib/connection";
import { colors } from "../theme";
import { Button, SectionTitle, styles } from "../ui";

function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: on }}
      onPress={onPress}
      style={{ paddingHorizontal: 14, paddingVertical: 9, borderRadius: 20, borderWidth: 1, borderColor: on ? colors.accent : colors.border, backgroundColor: on ? colors.bubble : colors.surfaceHigh }}
    >
      <Text style={styles.text}>{label}</Text>
    </Pressable>
  );
}

/** Los ajustes de una sesión: modelo, esfuerzo, permisos, y pasarla de la consola al chat. */
export function SettingsSheet({ visible, onClose, tabId, meta, conn }: {
  visible: boolean;
  onClose: () => void;
  tabId: string;
  meta: ChatMeta;
  conn: DesktopConnection;
}) {
  const insets = useSafeAreaInsets();
  const [options, setOptions] = useState<ChatOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chat = meta.view === "chat";

  useEffect(() => {
    if (!visible || !chat) return;
    conn.request<ChatOptions>("chat.options", { tabId }).then(setOptions, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, [visible, chat, conn, tabId]);

  const run = async (method: string, params: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await conn.request(method, { tabId, ...params }, 30_000);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const chips = { flexDirection: "row", flexWrap: "wrap", gap: 8 } as const;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: "#0008" }} onPress={onClose} accessibilityLabel="Cerrar los ajustes" />
      <View style={{ backgroundColor: colors.surface, borderTopLeftRadius: 18, borderTopRightRadius: 18, maxHeight: "75%", paddingBottom: insets.bottom }}>
        <ScrollView contentContainerStyle={styles.content}>
          {chat ? (
            <>
              {options?.models.length ? (
                <>
                  <SectionTitle>Modelo</SectionTitle>
                  <View style={chips}>
                    {options.models.map((m) => (
                      <Chip key={m.id} label={m.label} on={m.label === meta.model} onPress={() => run("chat.set", { model: m.id })} />
                    ))}
                  </View>
                </>
              ) : null}
              {options?.efforts.length ? (
                <>
                  <SectionTitle>Cuánto piensa</SectionTitle>
                  <View style={chips}>
                    <Chip label="Automático" on={meta.effort === null} onPress={() => run("chat.set", { effort: null })} />
                    {options.efforts.map((e) => (
                      <Chip key={e} label={EFFORT_LABEL[e] ?? e} on={e === meta.effort} onPress={() => run("chat.set", { effort: e })} />
                    ))}
                  </View>
                </>
              ) : null}
              {options?.modes.length ? (
                <>
                  <SectionTitle>Permisos</SectionTitle>
                  <View style={chips}>
                    {options.modes.map((m) => (
                      <Chip key={m} label={MODE_LABEL[m]?.[0] ?? m} on={m === meta.permissionMode} onPress={() => run("chat.set", { permissionMode: m })} />
                    ))}
                  </View>
                  <Text style={styles.muted}>{MODE_LABEL[meta.permissionMode ?? "default"]?.[1]}</Text>
                </>
              ) : null}
              {!options && !error ? <Text style={styles.muted}>Cargando…</Text> : null}
              <Button
                title="Conversación nueva"
                variant="ghost"
                busy={busy}
                onPress={async () => { if (await run("chat.send", { text: "/clear" })) onClose(); }}
              />
            </>
          ) : (
            <>
              <Text style={styles.text}>
                Esta sesión corre en la consola de la computadora. Se lee como chat, pero sus permisos y menús están en la terminal.
              </Text>
              <Text style={styles.muted}>
                En modo chat se contesta todo desde acá, y las respuestas se ven mientras se escriben. La conversación sigue donde está.
              </Text>
              <Button
                title="Pasar a modo chat"
                busy={busy}
                disabled={meta.working}
                onPress={async () => { if (await run("chat.view", { view: "chat" })) onClose(); }}
              />
              {meta.working ? <Text style={styles.muted}>Esperá a que termine lo que está haciendo.</Text> : null}
            </>
          )}
          {error ? <Text style={[styles.text, { color: colors.danger }]}>{error}</Text> : null}
        </ScrollView>
      </View>
    </Modal>
  );
}
