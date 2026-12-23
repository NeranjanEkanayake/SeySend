// Match server string limits in Unicode code points.
export const characterCount = (value: string) => Array.from(value).length;

export const kinds = {
  text: "Text",
  name: "Contact name",
  date: "Date",
  time: "Time",
  venue: "Venue",
  amount: "Amount",
  number: "Number",
  phone: "Phone",
  email: "Email",
  url: "Link",
  reference: "Reference",
};
export type Variable = { label: string; kind: keyof typeof kinds };
export const examples: Record<Variable["kind"], string> = {
  text: "Enter text",
  name: "Enter a name or use the contact name",
  date: "2027-01-25",
  time: "10:30 AM",
  venue: "Venue or address, e.g. Main Hall",
  amount: "1,250.00",
  number: "123",
  phone: "+94…",
  email: "name@example.com",
  url: "https://…",
  reference: "AB-123",
};
// Suggestions only. Never fill a real recipient value or copy a draft example.
export function suggestVariable(body: string, index: number): Variable {
  const slot = [...body.matchAll(/\{\{\d+\}\}/g)][index];
  const before =
    body
      .slice(0, slot?.index ?? 0)
      .split(/\}\}|[.!?;\n]/)
      .at(-1)
      ?.trim() ?? "";
  const rules: [RegExp, Variable["kind"]][] = [
    [
      /\b(hi|hello|dear|hey|name|greetings|welcome)[\s,:-]*$|(?:வணக்கம்|அன்புள்ள|ආයුබෝවන්|හිතවත්)[\s,:-]*$/i,
      "name",
    ],
    [/\b(e-?mail)\b/i, "email"],
    [/\b(phone|mobile|telephone|whatsapp)\b/i, "phone"],
    [/\b(link|url|website)\b/i, "url"],
    [/\b(amount|balance|fee|price|total|rs|lkr|usd|payment)\b|[$£€]|தொகை|මුදල/i, "amount"],
    [/\b(venue|location|address|meeting place)\b|இடம்|ස්ථානය/i, "venue"],
    [/\b(time|starts at|at)\s*[:\-]?$|நேரம்|වේලාව/i, "time"],
    [/\b(date|on|scheduled for|due by)\s*[:\-]?$|தேதி|දිනය/i, "date"],
    [/\b(quantity|qty|count|days|seats|number of)\b/i, "number"],
    [/\b(reference|ref|booking|order|invoice|tracking|code|id|ticket)\b/i, "reference"],
  ];
  const kind = rules.find(([test]) => test.test(before))?.[1] ?? "text";
  return { kind, label: kind === "text" ? "Value " + (index + 1) : kinds[kind] };
}
