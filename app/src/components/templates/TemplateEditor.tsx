import { useState } from "react";
import { View, Text, Pressable, StyleSheet } from "react-native";
import { Banner, Button, colors, Field, styles, ErrorText } from "@/components/ui";
import type { Catalog, Definition, Item } from "@/lib/templateManagement";
import { kinds, characterCount, suggestVariable, type Variable } from "@/lib/templateVariables";

function staticError(label: string, value: string) {
  if (characterCount(value) > 60) return label + " must be 60 characters or fewer.";
  if (/[{}\r\n\t]/.test(value))
    return label + " must be one line of text without placeholders, braces or tabs.";
  return "";
}

export const layout = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  panel: {
    backgroundColor: colors.card,
    padding: 18,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 12,
  },
  heading: { fontSize: 23, fontWeight: "700", color: colors.primaryDark },
  chip: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  active: { backgroundColor: colors.primaryDark, borderColor: colors.primaryDark },
  preview: { backgroundColor: colors.outBubble, borderRadius: 12, padding: 16 },
});

export function Choice({
  options,
  value,
  onChange,
  labels,
}: {
  options: string[];
  value: string;
  onChange: (v: string) => void;
  labels?: Record<string, string>;
}) {
  return (
    <View style={layout.row}>
      {options.map((option) => (
        <Pressable
          key={option}
          accessibilityRole="button"
          accessibilityState={{ selected: value === option }}
          style={[layout.chip, value === option && layout.active]}
          onPress={() => onChange(option)}
        >
          <Text
            style={{
              color: value === option ? "white" : colors.primaryDark,
              fontWeight: "600",
              fontSize: 13,
            }}
          >
            {labels?.[option] ?? (option.replaceAll("_", " ") || "All")}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

export function TemplateEditor({
  item,
  languages,
  draftOnly,
  busy,
  save,
  cancel,
}: {
  item?: Item;
  languages: Catalog["languages"];
  draftOnly: Catalog["draftOnly"];
  busy: boolean;
  save: (d: Definition) => void;
  cancel: () => void;
}) {
  const [name, setName] = useState(item?.name ?? "");
  const [category, setCategory] = useState(item?.category ?? "UTILITY");
  const [language, setLanguage] = useState(item?.language ?? "en");
  const choices =
    item && !languages[item.language] ? { ...languages, [item.language]: item.language } : languages;
  const [body, setBody] = useState(item?.body ?? "");
  const [header, setHeader] = useState(item?.header ?? "");
  const [footer, setFooter] = useState(item?.footer ?? "");
  const [custom, setCustom] = useState<Partial<Variable>[]>(item?.variables ?? []);
  const [editing, setEditing] = useState<number | null>(null);
  const updateHint = (i: number, change: Partial<Variable>) =>
    setCustom((prev) => {
      const next = [...prev];
      next[i] = { ...next[i], ...change };
      return next;
    });
  const headerError = staticError("Header", header);
  const footerError = staticError("Footer", footer);
  const [samples, setSamples] = useState(item?.samples ?? []);
  const slots = [...body.matchAll(/\{\{(\d+)\}\}/g)];
  const values = slots.slice(0, 20).map((_, i) => samples[i]?.trim() ?? "");
  const variables = values.map((_, i) => ({ ...suggestVariable(body, i), ...custom[i] }));
  const labelErrors = variables.map(
    (v) => staticError("Label", v.label) || (!v.label.trim() ? "Enter a label." : ""),
  );
  const sampleErrors = values.map((value) => {
    if (!value) return "Enter a synthetic example.";
    if (characterCount(value) > 100 || /[{}\r\n\t]/.test(value))
      return "Use up to 100 characters without braces, tabs or line breaks.";
    if (/@|https?:\/\/|\d{7,}/i.test(value)) return "Remove @, links and sequences of seven or more digits.";
    return "";
  });
  const bad =
    slots.length > 20 ||
    slots.some((s, i) => s[1] !== String(i + 1)) ||
    /[{}\t]| {5}/.test(body.replace(/\{\{\d+\}\}/g, "")) ||
    /^\{\{|\}\}$|\}\}\s*\{\{/.test(body.trim());
  const validName = /^[a-z0-9_]+$/.test(name);
  return (
    <View style={layout.panel}>
      <Text style={layout.heading}>{item ? "Edit draft" : "New template"}</Text>
      <Text style={styles.subtitle}>
        Save a local draft first. Only a separate confirmation submits it to WhatsApp.
      </Text>
      <Field
        label={"Template name · " + characterCount(name) + "/512"}
        placeholder="appointment_reminder"
        autoCapitalize="none"
        autoCorrect={false}
        value={name}
        onChangeText={setName}
      />
      {!!name && !validName && <ErrorText>Use lowercase letters, digits and underscores.</ErrorText>}
      {characterCount(name) > 512 && <ErrorText>Template name must be 512 characters or fewer.</ErrorText>}
      <Text style={styles.label}>Category</Text>
      <Choice options={["UTILITY", "MARKETING"]} value={category} onChange={setCategory} />
      <Text style={styles.label}>Language</Text>
      <Choice options={Object.keys(choices)} labels={choices} value={language} onChange={setLanguage} />
      {draftOnly[language] && <Banner>{draftOnly[language]}</Banner>}
      <Text style={styles.subtitle}>
        Required delivery validity · 12 hours from sending. Submission requests this exact period.
      </Text>
      <Field
        label={"Header (optional) · " + characterCount(header) + "/60"}
        placeholder="Static text header"
        value={header}
        onChangeText={setHeader}
      />
      {!!headerError && <ErrorText>{headerError}</ErrorText>}
      <Field
        label={`Message body · ${characterCount(body)}/1024`}
        multiline
        value={body}
        onChangeText={setBody}
        style={{ minHeight: 125, textAlignVertical: "top" }}
        placeholder="Hi {{1}}, your appointment is on {{2}}."
      />
      {characterCount(body) > 1024 && <ErrorText>Message body must be 1,024 characters or fewer.</ErrorText>}
      <Text style={styles.subtitle}>
        Use numbered placeholders in order. Labels help senders fill them in and are kept in SeySend.
      </Text>
      {bad && (
        <ErrorText>
          Use up to 20 consecutive placeholders once each. Include words before, between and after them.
        </ErrorText>
      )}
      <Field
        label={"Footer (optional) · " + characterCount(footer) + "/60"}
        placeholder="Static text footer"
        value={footer}
        onChangeText={setFooter}
      />
      {!!footerError && <ErrorText>{footerError}</ErrorText>}
      {!!slots.length && <Text style={styles.title}>Variables and examples for Meta</Text>}
      {!!slots.length && (
        <Text style={styles.subtitle}>
          Use invented values only. Never enter real customer details or credentials.
        </Text>
      )}
      {values.map((_, i) => (
        <View key={i}>
          <View style={layout.row}>
            <Text style={styles.title}>
              {variables[i].label} · {kinds[variables[i].kind]}
            </Text>
            <Button
              variant="ghost"
              title={editing === i ? "Done" : "Edit input " + (i + 1)}
              onPress={() => setEditing(editing === i ? null : i)}
            />
          </View>
          {editing === i && (
            <>
              <Field
                label={"Input label · " + characterCount(variables[i].label) + "/60"}
                placeholder="Sender label"
                value={variables[i].label}
                onChangeText={(label) => updateHint(i, { label })}
              />
              <Choice
                options={Object.keys(kinds)}
                value={variables[i].kind}
                labels={kinds}
                onChange={(value) => updateHint(i, { kind: value as Variable["kind"] })}
              />
            </>
          )}
          {!!labelErrors[i] && <ErrorText>{labelErrors[i]}</ErrorText>}
          <Field
            label={`Example for {{${i + 1}}}`}
            placeholder="Synthetic example"
            value={samples[i] ?? ""}
            onChangeText={(v) =>
              setSamples((prev) => {
                const next = [...prev];
                next[i] = v;
                return next;
              })
            }
          />
          {!!sampleErrors[i] && <ErrorText>{sampleErrors[i]}</ErrorText>}
        </View>
      ))}
      <Text style={styles.label}>Message preview</Text>
      <View style={layout.preview}>
        {!!header.trim() && <Text style={styles.title}>{header.trim()}</Text>}
        <Text style={{ color: colors.text, lineHeight: 22 }}>
          {body.replace(/\{\{(\d+)\}\}/g, (slot, n) => values[Number(n) - 1] || slot) ||
            "Your message will appear here."}
        </Text>
        {!!footer.trim() && <Text style={styles.subtitle}>{footer.trim()}</Text>}
      </View>
      <View style={layout.row}>
        <Button
          title="Save draft"
          loading={busy}
          disabled={
            !validName ||
            characterCount(name) > 512 ||
            !body.trim() ||
            characterCount(body) > 1024 ||
            !!headerError ||
            !!footerError ||
            bad ||
            sampleErrors.some(Boolean) ||
            labelErrors.some(Boolean)
          }
          onPress={() => save({ name, language, category, header, body, footer, variables, samples: values })}
        />
        <Button title="Cancel" variant="ghost" disabled={busy} onPress={cancel} />
      </View>
    </View>
  );
}
