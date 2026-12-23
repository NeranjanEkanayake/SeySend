import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { api } from "@/lib/api";
import type { ComposePayload, Template } from "@/lib/types";
import { examples, characterCount, suggestVariable } from "@/lib/templateVariables";
import { Button, colors, ErrorText, Field, Sheet, styles } from "./ui";

export function TemplatePicker({
  visible,
  onClose,
  onSend,
}: {
  visible: boolean;
  onClose: () => void;
  onSend: (payload: ComposePayload) => Promise<void>;
}) {
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [selected, setSelected] = useState<Template | null>(null);
  const [params, setParams] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setSelected(null);
    setError(null);
    api<{ templates: Template[] }>("/templates")
      .then((r) => setTemplates(r.templates.filter((t) => !t.hasMediaHeader)))
      .catch((e) => setError(e.message));
  }, [visible]);

  const choose = (t: Template) => {
    setError(null);
    setSelected(t);
    setParams(Array.from({ length: t.paramCount }, () => ""));
  };

  const send = async () => {
    if (!selected) return;
    if (params.some((p) => !p.trim() || characterCount(p) > 1024))
      return setError("Fill in every value using up to 1,024 characters.");
    setSending(true);
    setError(null);
    try {
      await onSend({ kind: "template", name: selected.name, language: selected.language, params });
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <Sheet visible={visible} title={selected ? selected.name : "Send approved template"} onClose={onClose}>
      <ErrorText>{error}</ErrorText>
      {!templates && !error && <ActivityIndicator color={colors.primary} />}
      {templates && !selected && (
        <View>
          {templates.length === 0 && (
            <Text style={styles.subtitle}>No approved templates yet. Create them in WhatsApp Manager.</Text>
          )}
          {[...templates]
            .sort((a, b) => {
              const rank = (c: string) => (c.toUpperCase() === "UTILITY" ? 0 : 1);
              return rank(a.category) - rank(b.category) || a.name.localeCompare(b.name);
            })
            .map((t) => (
              <Pressable
                accessibilityRole="button"
                key={`${t.name}-${t.language}`}
                onPress={() => choose(t)}
                style={[styles.listItem, { paddingHorizontal: 4 }]}
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.title}>
                    {t.name}{" "}
                    <Text style={styles.subtitle}>
                      ({t.language} · {t.category})
                    </Text>
                  </Text>
                  <Text style={styles.subtitle} numberOfLines={3}>
                    {t.body}
                  </Text>
                </View>
              </Pressable>
            ))}
        </View>
      )}
      {selected && (
        <View>
          {!!selected.header && <Text style={styles.title}>{selected.header}</Text>}
          <Text style={styles.subtitle}>
            {selected.body.replace(/\{\{(\d+)\}\}/g, (slot, n) => params[Number(n) - 1] || slot)}
          </Text>
          {!!selected.footer && <Text style={styles.subtitle}>{selected.footer}</Text>}
          {params.map((p, i) => {
            const { label, kind } = selected.variables?.[i] ?? suggestVariable(selected.body, i);
            const change = (v: string) => {
              setError(null);
              setParams((prev) => prev.map((x, j) => (j === i ? v : x)));
            };
            return (
              <View key={i} style={{ marginTop: 12 }}>
                <Field
                  label={`${label} · {{${i + 1}}}`}
                  value={p}
                  placeholder={examples[kind]}
                  autoCorrect={false}
                  autoCapitalize={kind === "name" || kind === "venue" ? "words" : "none"}
                  inputMode={
                    kind === "amount"
                      ? "decimal"
                      : kind === "number"
                        ? "numeric"
                        : kind === "phone"
                          ? "tel"
                          : kind === "url"
                            ? "url"
                            : kind === "email"
                              ? "email"
                              : "text"
                  }
                  onChangeText={change}
                />
                {characterCount(p) > 1024 && <ErrorText>Value must be 1,024 characters or fewer.</ErrorText>}
                {(kind === "name" || kind === "text") && (
                  <Button title="Use contact name" variant="ghost" onPress={() => change("{{name}}")} />
                )}
                {kind === "date" && (
                  <View style={[styles.row, { gap: 8 }]}>
                    {["Today", "Tomorrow"].map((day, offset) => (
                      <Button
                        key={day}
                        title={day}
                        variant="ghost"
                        onPress={() => {
                          const d = new Date();
                          d.setDate(d.getDate() + offset);
                          change(
                            [
                              d.getFullYear(),
                              String(d.getMonth() + 1).padStart(2, "0"),
                              String(d.getDate()).padStart(2, "0"),
                            ].join("-"),
                          );
                        }}
                      />
                    ))}
                  </View>
                )}
                {kind === "time" && (
                  <Button
                    title="Use current time"
                    variant="ghost"
                    onPress={() =>
                      change(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))
                    }
                  />
                )}
              </View>
            );
          })}
          {!!params.length && (
            <Text style={styles.subtitle}>
              Use {"{{name}}"} for each contact’s name. Missing names use Customer.
            </Text>
          )}
          <View style={[styles.row, { gap: 8, marginTop: 8 }]}>
            <Button title="Back" variant="secondary" onPress={() => setSelected(null)} style={{ flex: 1 }} />
            <Button title="Send template" onPress={send} loading={sending} style={{ flex: 1 }} />
          </View>
        </View>
      )}
    </Sheet>
  );
}
