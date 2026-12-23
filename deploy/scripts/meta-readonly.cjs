"use strict";
// Standalone on Node 22. No dependency on a SeySend application build or dotenv.
async function inspectMeta(env, request, log, target) {
  const version = env.WA_GRAPH_VERSION || "v26.0";
  const waba = env.WA_BUSINESS_ACCOUNT_ID;
  const phone = env.WA_PHONE_NUMBER_ID;
  const token = env.WA_ACCESS_TOKEN;
  const numeric = (value) => typeof value === "string" && /^\d{1,32}$/.test(value);
  if (target !== undefined && !numeric(target)) throw Error();
  if (version !== "v26.0" || !numeric(waba) || !numeric(phone) || !token || /\s/.test(token)) throw Error();
  let incomplete = false;
  const root = "https://graph.facebook.com/v26.0/";
  async function get(label, edge, fields, after, optional = false) {
    const url = new URL(edge, root);
    url.searchParams.set("fields", fields);
    if (edge.includes("/")) url.searchParams.set("limit", "200");
    if (after) url.searchParams.set("after", after);
    const r = await request(url, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(12000),
      headers: { Authorization: "Bearer " + token },
    });
    const actualVersion = r.headers.get("facebook-api-version");
    if (actualVersion !== version) {
      log("STOP missing or unexpected response version; expected", version, "received", actualVersion ?? "none");
      throw Error();
    }
    const data = await r.json();
    if (!r.ok || data?.error) {
      log(
        label,
        "HTTP",
        r.status,
        "Graph code",
        Number.isSafeInteger(data?.error?.code) ? data.error.code : "unknown",
      );
      if (
        !optional ||
        r.status === 429 ||
        r.status >= 500 ||
        [4, 17, 32, 613, 80007, 80008].includes(data?.error?.code)
      )
        throw Error();
      incomplete = true;
      return null;
    }
    return data;
  }
  const account = await get("WABA", waba, "id");
  if (account.id !== waba) throw Error();
  log("PASS v26.0 response and configured WABA identity");
  const seen = new Set();
  let cursor;
  for (;;) {
    const numbers = await get("phone membership", waba + "/phone_numbers", "id", cursor);
    if (!Array.isArray(numbers.data)) throw Error();
    if (numbers.data.some((row) => row.id === phone)) break;
    cursor = numbers.paging?.cursors?.after;
    if (!numbers.paging?.next || !cursor || typeof cursor !== "string" || cursor.length > 4096 ||
        seen.has(cursor) || seen.size >= 99) throw Error();
    seen.add(cursor);
  }
  log("PASS configured phone belongs to configured WABA");
  const scopes = await get("permissions", "me/permissions", "permission,status", undefined, true);
  for (const name of ["whatsapp_business_management", "whatsapp_business_messaging"]) {
    const granted =
      Array.isArray(scopes?.data) && scopes.data.some((s) => s.permission === name && s.status === "granted");
    log(name, granted ? "reported granted" : "unconfirmed");
    if (!granted) incomplete = true;
  }
  const edge = waba + "/message_templates";
  const core = "id,name,language,status,category,components";
  const ids = new Set(),
    cursors = new Set(),
    locales = new Set();
  let after,
    first,
    approved = 0;
  for (let page = 1; page <= 100; page++) {
    const result = await get("templates", edge, core, after);
    if (!Array.isArray(result.data)) throw Error();
    for (const item of result.data) {
      if (
        !numeric(item.id) ||
        ids.has(item.id) ||
        !Array.isArray(item.components) ||
        ![item.name, item.language, item.category, item.status].every(
          (v) => typeof v === "string" && v.length,
        )
      )
        throw Error();
      ids.add(item.id);
      if (!target || item.id === target) first ??= item;
      locales.add(item.language);
      if (item.status === "APPROVED") approved++;
    }
    if (!result.paging?.next) break;
    after = result.paging.cursors?.after;
    if (page === 100 || typeof after !== "string" || !after || after.length > 4096 || cursors.has(after))
      throw Error();
    cursors.add(after);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  log("PASS core collection fields, total", ids.size, "approved", approved);
  for (const language of ["en", "ta", "si_LK", "en_US", "en_GB"])
    log(language, locales.has(language) ? "observed" : "not observed");
  if (!first) {
    if (target) throw Error();
    log("No existing templates to verify");
    incomplete = true;
  }
  for (const field of ["rejected_reason", "parameter_format", "message_send_ttl_seconds"]) {
    const response = await get(field, edge, "id," + field, undefined, true);
    if (!response) continue;
    if (!Array.isArray(response.data)) throw Error();
    const observed = response.data.filter((row) => row[field] != null);
    log(field, "GET accepted, first-page values", observed.length);
    if (field === "message_send_ttl_seconds") {
      log("Existing 43200-second values", observed.filter((row) => Number(row[field]) === 43200).length);
      if (!observed.length) incomplete = true;
    }
  }
  if (first) {
    const detail = await get(
      "template detail",
      first.id,
      core + ",rejected_reason,parameter_format,message_send_ttl_seconds",
      undefined,
      true,
    );
    if (detail) {
      if (
        detail.id !== first.id ||
        detail.name !== first.name ||
        detail.language !== first.language ||
        detail.category !== first.category ||
        detail.status !== first.status ||
        !Array.isArray(detail.components)
      )
        throw Error();
      const ttl = detail.message_send_ttl_seconds;
      log("PASS detail identity, TTL returned", ttl != null, "numeric 43200", ttl === 43200);
      if (ttl == null || (target && ttl !== 43200)) incomplete = true;
    }
  }
  log("GET only. Creation, reclassification, effective delivery expiry and send rights remain unproven.");
  return incomplete ? 2 : 0;
}

module.exports = { inspectMeta };
if (process.argv[1] === "-" && process.argv[2] === "--read-only") {
  inspectMeta(process.env, globalThis.fetch, console.log, process.argv[3])
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      console.error("STOP read-only verification failed. No raw responses or credentials logged.");
      process.exitCode = 1;
    });
}
