import { isDeepStrictEqual } from "node:util";

export const version = "v26.0";

export function verifyResponseVersion(response) {
  if (response.headers.get("facebook-api-version") !== version) {
    throw Error("Missing or unexpected Graph API version");
  }
}
const bodies = {
  en: ["Hello {{1}}, your test appointment is confirmed.", "Sample"],
  ta: ["வணக்கம் {{1}}, உங்கள் சோதனை சந்திப்பு உறுதிப்படுத்தப்பட்டது.", "மாதிரி"],
  si_LK: ["ආයුබෝවන් {{1}}, ඔබේ පරීක්ෂණ හමුව තහවුරු කර ඇත.", "උදාහරණය"],
};
const numeric = (v) => typeof v === "string" && /^[1-9]\d{4,31}$/.test(v);
function requireTest(condition) {
  if (!condition) throw Error("Test boundary or response check failed");
}

export async function probe(account, approval, action, io) {
  const { waba, phoneId, language, category, run, recipient } = account;
  requireTest(account.enabled === true && approval.nonProductionOnly === true && account.version === version);
  requireTest(
    numeric(waba) &&
      numeric(phoneId) &&
      waba !== phoneId &&
      waba === approval.allowedWaba &&
      phoneId === approval.allowedPhoneId,
  );
  requireTest(["check", "submit", "read", "send"].includes(action));
  requireTest(
    Object.hasOwn(bodies, language) &&
      typeof language === "string" &&
      ["UTILITY", "MARKETING"].includes(category),
  );
  requireTest(typeof run === "string" && /^[a-z0-9]{8,24}$/.test(run));
  if (action === "submit") requireTest(approval.allowSubmission === true);
  if (action === "send")
    requireTest(
      approval.allowMessage === true &&
        numeric(recipient) &&
        /^[1-9]\d{7,14}$/.test(recipient) &&
        Array.isArray(approval.testRecipients) &&
        approval.testRecipients.includes(recipient),
    );

  const name = ["seysend_test", run, category, language].join("_").toLowerCase();
  const [text, sample] = bodies[language];
  const components = [
    { type: "HEADER", format: "TEXT", text: "SeySend" },
    { type: "BODY", text, example: { body_text: [[sample]] } },
    { type: "FOOTER", text: "SeySend" },
  ];
  const definition = { name, language, category, components, message_send_ttl_seconds: 43200 };
  const fields = "id,name,language,status,category,components,rejected_reason,parameter_format";
  const edge = waba + "/message_templates";
  const identity = await io.request(waba + "?fields=id,phone_numbers.limit(100){id}");
  requireTest(identity.id === waba && identity.phone_numbers?.data?.some((p) => p.id === phoneId));
  const page = await io.request(edge + "?fields=" + fields + "&limit=100&name=" + name);
  requireTest(Array.isArray(page.data) && !page.paging?.next);
  const matches = page.data.filter((t) => t.name === name);
  if (action === "check") return { version, name, matchingNames: matches.length };

  const postOnce = async (path, body) => {
    const phrase = [action, waba, phoneId, name, ...(action === "send" ? [recipient] : [])].join(" ");
    requireTest(await io.confirm(phrase, body));
    // Persist before the wire call. Even a timeout or a crash consumes this attempt.
    io.reserve([waba, action, name].join("-"));
    return io.request(path, body);
  };
  if (action === "submit") {
    requireTest(matches.length === 0);
    const created = await postOnce(edge, definition);
    requireTest(numeric(created.id));
    return { version, name, id: created.id, submitted: true };
  }
  requireTest(matches.length === 1 && numeric(matches[0].id));
  const detail = await io.request(matches[0].id + "?fields=" + fields + ",message_send_ttl_seconds");
  requireTest(detail.message_send_ttl_seconds === 43200);
  for (const item of [matches[0], detail]) {
    requireTest(
      item.id === matches[0].id &&
        item.name === name &&
        item.language === language &&
        ["UTILITY", "MARKETING"].includes(item.category) &&
        item.category === detail.category &&
        typeof item.status === "string" &&
        /^[A-Z_]{1,64}$/.test(item.status) &&
        item.status === detail.status &&
        (item.parameter_format === undefined || item.parameter_format === "POSITIONAL") &&
        (isDeepStrictEqual(item.components, components) ||
          isDeepStrictEqual(item.components, [components[0], { type: "BODY", text }, components[2]])),
    );
  }
  const result = {
    version,
    name,
    id: detail.id,
    requested: category,
    effective: detail.category,
    ttl: detail.message_send_ttl_seconds,
    status: detail.status,
  };
  if (action === "read") return result;
  requireTest(detail.status === "APPROVED");
  const sent = await postOnce(phoneId + "/messages", {
    messaging_product: "whatsapp",
    to: recipient,
    type: "template",
    template: {
      name,
      language: { code: language },
      components: [{ type: "body", parameters: [{ type: "text", text: sample }] }],
    },
  });
  requireTest(sent.messages?.length === 1 && !!sent.messages[0].id);
  return { ...result, acceptedForDelivery: true };
}
