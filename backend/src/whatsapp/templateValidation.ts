import { z } from "zod";

export const deliveryValidity = 43200;
export const variableHints = z
  .array(
    z.strictObject({
      label: z
        .string()
        .trim()
        .min(1)
        .max(60)
        .regex(/^[^{}\r\n\t]+$/),
      kind: z.enum([
        "text",
        "name",
        "date",
        "time",
        "venue",
        "amount",
        "number",
        "phone",
        "email",
        "url",
        "reference",
      ]),
    }),
  )
  .max(20);
const staticText = z
  .string()
  .max(60, "Maximum 60 characters")
  .regex(/^[^{}\r\n\t]*$/, "Use a single line of static text")
  .trim()
  .optional();
export const languages = {
  en: "English",
  ta: "Tamil (தமிழ்)",
  si_LK: "Sinhala (සිංහල)",
};
const creationLanguage = z.enum(Object.keys(languages) as (keyof typeof languages)[]);
// Older definitions and immutable submission snapshots still use these codes.
const savedLanguage = z
  .string()
  .regex(/^[a-zA-Z]{2,3}(?:[_-][a-zA-Z0-9]{2,8}){0,2}$/)
  .max(20);
const fields = {
  name: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[a-z0-9_]+$/, "Use lowercase letters, digits and underscores"),
  category: z.enum(["MARKETING", "UTILITY"]),
  language: savedLanguage,
  header: staticText,
  footer: staticText,
  variables: variableHints.optional(),
  body: z.string().max(1024).trim().min(1),
  samples: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(100)
        .regex(/^[^{}\r\n\t]+$/)
        .refine(
          (v) => !/@|https?:\/\/|\d{7,}/i.test(v),
          "Use short synthetic examples without contact details.",
        ),
    )
    .max(20),
};
function validate(input: { body: string; samples: string[]; variables?: unknown[] }, ctx: z.RefinementCtx) {
  const slots = [...input.body.matchAll(/\{\{(\d+)\}\}/g)];
  if (input.variables?.length && input.variables.length !== slots.length)
    ctx.addIssue({
      code: "custom",
      path: ["variables"],
      message: "Provide one input label per placeholder.",
    });
  if (
    /[{}\t]| {5}/.test(input.body.replace(/\{\{\d+\}\}/g, "")) ||
    /^\{\{|\}\}$|\}\}\s*\{\{/.test(input.body) ||
    slots.some((slot, i) => slot[1] !== String(i + 1))
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["body"],
      message: "Use consecutive {{1}}, {{2}} placeholders once each, with surrounding text.",
    });
  }
  if (slots.length !== input.samples.length) {
    ctx.addIssue({
      code: "custom",
      path: ["samples"],
      message: "Supply one synthetic example per placeholder.",
    });
  }
}
export const revision = z.number().int().positive().max(2147483646);
export const draft = z.strictObject({ ...fields, language: creationLanguage }).superRefine(validate);
// Accept pre-upgrade snapshots as stored. Only the server sets the TTL on new attempts.
export const storedDraft = z
  .strictObject({ ...fields, message_send_ttl_seconds: z.literal(deliveryValidity).optional() })
  .superRefine(validate);
export const edit = z.strictObject({ ...fields, revision }).superRefine(validate);
export type Draft = z.infer<typeof storedDraft>;

// Live Meta read-only verification on Graph v26.0 confirmed existing approved Sinhala (si_LK) templates.
// Actual creation of a new si_LK template must still be verified on first live submission.
export const draftOnly: Partial<Record<Draft["language"], string>> = {};

// Retaining a pre-existing draft or resolving an earlier POST must never
// authorize creating a new remote variant in a legacy locale.
export function submissionRestriction(language: string) {
  return Object.hasOwn(languages, language)
    ? draftOnly[language]
    : "This older draft can be retained. Select a supported language before submitting.";
}

export function metaPayload({ name, category, language, header, body, footer, samples }: Draft) {
  return {
    name,
    category,
    language,
    message_send_ttl_seconds: deliveryValidity,
    components: [
      ...(header ? [{ type: "HEADER", format: "TEXT", text: header }] : []),
      {
        type: "BODY",
        text: body,
        ...(samples.length ? { example: { body_text: [samples] } } : {}),
      },
      ...(footer ? [{ type: "FOOTER", text: footer }] : []),
    ],
  };
}
