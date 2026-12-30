import { memo, useMemo } from "react";
import { Linking, ScrollView, Text, View, type TextStyle } from "react-native";

import { inline, parseMarkdown, type Block, type Span } from "@/lib/chat/markdown";
import { colors, mono } from "../theme";
import { styles } from "../ui";

function Spans({ spans, style }: { spans: Span[]; style?: TextStyle }) {
  return (
    <Text style={[styles.text, style]} selectable>
      {spans.map((s, i) => (
        <Text
          key={i}
          onPress={s.href && /^(https?|mailto):/i.test(s.href) ? () => void Linking.openURL(s.href!).catch(() => {}) : undefined}
          style={[
            s.bold && { fontWeight: "700" },
            s.italic && { fontStyle: "italic" },
            s.strike && { textDecorationLine: "line-through" },
            s.code && [mono, { fontSize: 13, backgroundColor: colors.surfaceHigh, color: colors.code }],
            s.href !== undefined && { color: colors.accent },
          ]}
        >
          {s.text}
        </Text>
      ))}
    </Text>
  );
}

/** Texto de código: se desplaza hacia el costado en vez de cortar las líneas. */
export function CodeBlock({ text, maxHeight }: { text: string; maxHeight?: number }) {
  const code = (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ padding: 10 }}>
      <Text style={[mono, { color: colors.text, fontSize: 12, lineHeight: 17 }]} selectable>{text}</Text>
    </ScrollView>
  );
  return (
    <View style={{ backgroundColor: colors.codeBg, borderRadius: 8, borderWidth: 1, borderColor: colors.border, maxHeight, overflow: "hidden" }}>
      {maxHeight ? <ScrollView nestedScrollEnabled>{code}</ScrollView> : code}
    </View>
  );
}

function BlockView({ block }: { block: Block }) {
  switch (block.kind) {
    case "paragraph":
      return <Spans spans={block.spans} />;
    case "heading":
      return <Spans spans={block.spans} style={{ fontWeight: "700", fontSize: block.level <= 1 ? 19 : block.level === 2 ? 17 : 15, lineHeight: 25, marginTop: 4 }} />;
    case "code":
      return <CodeBlock text={block.text} />;
    case "item":
      return (
        <View style={{ flexDirection: "row", gap: 8, paddingLeft: block.depth * 16 }}>
          <Text style={[styles.text, { color: colors.muted, minWidth: 12 }]}>{block.marker}</Text>
          <View style={{ flex: 1 }}><Spans spans={block.spans} /></View>
        </View>
      );
    case "quote":
      return (
        <View style={{ borderLeftWidth: 3, borderLeftColor: colors.border, paddingLeft: 10 }}>
          <Spans spans={block.spans} style={{ color: colors.muted }} />
        </View>
      );
    case "rule":
      return <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 4 }} />;
    case "table":
      return <Table rows={block.rows} />;
  }
}

/** Una tabla: columnas de ancho fijo según lo que traen, y se desplaza hacia el costado. */
function Table({ rows }: { rows: Span[][][] }) {
  const columns = Math.max(...rows.map((r) => r.length));
  const widths = Array.from({ length: columns }, (_, c) => {
    const longest = Math.max(...rows.map((r) => (r[c] ?? []).reduce((n, s) => n + s.text.length, 0)));
    return Math.min(Math.max(longest * 8 + 20, 56), 220);
  });
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
      <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 8, overflow: "hidden" }}>
        {rows.map((row, r) => (
          <View key={r} style={{ flexDirection: "row", backgroundColor: r === 0 ? colors.surfaceHigh : undefined, borderTopWidth: r === 0 ? 0 : 1, borderTopColor: colors.border }}>
            {widths.map((width, c) => (
              <View key={c} style={{ width, paddingHorizontal: 10, paddingVertical: 6 }}>
                <Spans spans={row[c] ?? inline("")} style={{ fontSize: 13, fontWeight: r === 0 ? "700" : undefined }} />
              </View>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <View style={{ gap: 8 }}>
      {blocks.map((block, i) => <BlockView key={i} block={block} />)}
    </View>
  );
});
