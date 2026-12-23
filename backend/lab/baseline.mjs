import assert from "node:assert/strict";
import { graphCalls } from "./guard.mjs";
import { listTemplates, sendMessage } from "../src/whatsapp/client.ts";
import { templateRequest } from "../src/whatsapp/catalog.ts";
import { logger } from "../src/lib/logger.ts";
import { fillTemplateParams } from "../src/services/conversations.ts";
import { templatesRouter } from "../src/routes/whatsapp.ts";
import { prisma } from "../src/lib/prisma.ts";
import { createRedis } from "../src/lib/redis.ts";

async function pagination(get, result) {
  const template = (i) => ({
    id: String(i),
    name: "sample_" + i,
    language: "en_US",
    category: "UTILITY",
    status: "APPROVED",
    components: [{ type: "BODY", text: "Order {{1}}, ref {{2}}" }],
  });
  const next = (after) => ({ next: "https://invalid.invalid/never-follow", cursors: { after } });
  for (const count of [19, 200, 201, 615]) {
    const pages = [];
    globalThis.mockGraph = ({ url, init }) => {
      const start = Number(url.searchParams.get("after") ?? 0);
      assert.equal(init.redirect, "error");
      assert(init.signal instanceof AbortSignal);
      assert.equal(url.pathname, "/v26.0/900000000001/message_templates");
      pages.push(start);
      return Response.json({
        data: Array.from({ length: Math.min(200, count - start) }, (_, i) => template(start + i)),
        paging: start + 200 < count ? next(String(start + 200)) : { cursors: { after: "end" } },
      });
    };
    await get();
    assert.equal(result().length, count);
    assert.equal(pages.length, Math.ceil(count / 200));
    assert.equal(result().at(-1).name, "sample_" + (count - 1));
  }
  const other = {
    ...template(2),
    id: "22",
    language: "ta",
    category: "MARKETING",
    components: [{ type: "HEADER", format: "IMAGE" }],
  };
  globalThis.mockGraph = ({ url }) =>
    Response.json(
      url.searchParams.has("after")
        ? {
            data: [
              template(2),
              other,
              { ...template(2), id: "23", language: "en_GB" },
              { ...template(3), status: "REJECTED" },
            ],
          }
        : { data: [{ ...template(1), status: "PENDING" }, template(2)], paging: next("opaque+/=") },
    );
  await get();
  const valid = result();
  assert.deepEqual(
    valid.map((t) => [t.name, t.language, t.category, t.hasMediaHeader, t.paramCount]),
    [
      ["sample_2", "en_US", "UTILITY", false, 2],
      ["sample_2", "ta", "MARKETING", true, 0],
      ["sample_2", "en_GB", "UTILITY", false, 2],
    ],
  );
  for (const failure of [
    () => new Response("", { status: 503 }),
    () => {
      throw new DOMException("timeout", "TimeoutError");
    },
    () => Response.json({ data: [template(7)], paging: next("again") }),
    () => Response.json({ data: [template(8)], paging: next("bad cursor") }),
    () => Response.json({ data: [template(8)], paging: next("second") }),
    () => Response.json({ data: [template(8)], paging: { next: "missing cursor" } }),
    () => Response.json({ data: null }),
    () => new Response("bad json"),
  ]) {
    globalThis.mockGraph = ({ url }) =>
      url.searchParams.has("after")
        ? failure()
        : Response.json({ data: [template(7)], paging: next("second") });
    await get();
    assert.deepEqual(result(), valid);
    await get(false);
    assert.deepEqual(result(), valid);
  }
  const stable = template(12);
  globalThis.mockGraph = ({ url }) => {
    const cursor = url.searchParams.get("after");
    if (!cursor) return Response.json({ data: [stable], paging: next("broken") });
    if (cursor === "broken") return Response.json({ data: [{}], paging: next("after_bad_row") });
    return Response.json({ data: [template(15)] });
  };
  await get();
  assert.deepEqual(
    result().map((t) => t.name),
    [stable.name, "sample_15"],
  );
  globalThis.mockGraph = () => Response.json({ data: [{ id: "12", status: "REJECTED" }] });
  await get();
  assert.deepEqual(
    result().map((t) => t.name),
    ["sample_15"],
  );
  console.log(
    "PASS valid siblings across an unidentified page, selective fallback on a wholly malformed refresh",
  );
  // A page can contain only an overlapping record, followed by more valid rows.
  globalThis.mockGraph = ({ url }) => {
    const after = url.searchParams.get("after");
    if (!after) return Response.json({ data: [stable], paging: next("duplicate") });
    if (after === "duplicate") return Response.json({ data: [stable], paging: next("last") });
    return Response.json({ data: [template(13), { ...template(13), id: 42, status: "DISABLED" }] });
  };
  await get();
  assert.deepEqual(
    result().map((t) => t.name),
    [stable.name],
  );
  globalThis.mockGraph = ({ url }) =>
    url.searchParams.has("after")
      ? new Response("", { status: 503 })
      : Response.json({ data: [{ ...stable, id: "33" }], paging: next("last") });
  await get();
  assert.deepEqual(result(), []);
  globalThis.mockGraph = () => Response.json({ data: [stable, template(14)] });
  await get();
  const warnings = [];
  const warn = logger.warn;
  logger.warn = (...args) => warnings.push(args);
  try {
    globalThis.mockGraph = () =>
      Response.json({
        data: [{ ...template(14), status: "DISABLED" }],
        paging: { next: 123, cursors: { after: "secret-cursor" } },
      });
    await get();
    assert.deepEqual(
      result().map((t) => t.name),
      [stable.name],
    );
    globalThis.mockGraph = () => {
      throw Error("secret-cursor");
    };
    await get();
    assert.equal(warnings.length, 2);
    assert(!JSON.stringify(warnings).includes("secret-cursor"));
    globalThis.mockGraph = () => new Response("too many requests", { status: 429 });
    await assert.rejects(templateRequest("900000000001/message_templates"), (e) => e.status === 429);
  } finally {
    logger.warn = warn;
  }
  console.log("PASS duplicate-only page, malformed revocation and identity change on a failed refresh");
  for (const status of ["REJECTED", "PAUSED", "DISABLED"]) {
    globalThis.mockGraph = ({ url }) =>
      Response.json(
        url.searchParams.has("after")
          ? { data: [{ ...template(2), status }, {}, { ...template(3), id: "9" }, template(9)] }
          : { data: [template(2), stable], paging: next("next") },
      );
    await get();
    assert.deepEqual(
      result().map((t) => t.name),
      [stable.name],
    );
  }
  globalThis.mockGraph = ({ url }) =>
    url.searchParams.has("after")
      ? new Response("", { status: 503 })
      : Response.json({ data: [{ ...stable, status: "PAUSED" }], paging: next("later") });
  await get();
  assert.deepEqual(result(), []);
  const now = Date.now;
  try {
    Date.now = () => now() + 16 * 60_000;
    await get(false);
    assert.equal(result(), 503);
  } finally {
    Date.now = now;
  }
  console.log("PASS conflict quarantine, malformed sibling, partial revocation and bounded stale cache");
  console.log(
    "PASS 19/200/201/615 rows, mixed statuses, variants, duplicates, failed refresh, malformed and repeated pages, cursor and timeout protections",
  );
}

try {
  const redis = createRedis();
  assert.equal(await redis.ping(), "PONG");
  await redis.quit();
  const [db] = await prisma.$queryRawUnsafe("SELECT current_database() as name");
  assert.equal(db.name, "seysend_synthetic");
  await assert.rejects(fetch("https://invalid.invalid/"), /Blocked/);
  assert.equal((await listTemplates())[0].name, "lab_reminder");
  const params = fillTemplateParams(["{{name}}", "X2"], "Sample");
  const id = await sendMessage("15550100000", {
    type: "template",
    name: "lab_reminder",
    language: "en_US",
    bodyParams: params,
  });
  assert(id.startsWith("wamid.lab."));
  assert.deepEqual(graphCalls.at(-1).payload.template, {
    name: "lab_reminder",
    language: { code: "en_US" },
    components: [
      {
        type: "body",
        parameters: [
          { type: "text", text: "Sample" },
          { type: "text", text: "X2" },
        ],
      },
    ],
  });
  await sendMessage("15550100000", {
    type: "template",
    name: "legacy_reminder",
    language: "en_GB",
    bodyParams: params,
  });
  assert.equal(graphCalls.at(-1).payload.template.language.code, "en_GB");
  const handler = templatesRouter.stack.find((s) => s.route?.path === "/").route.stack[0].handle;
  const get = (refresh = true) =>
    handler(
      { query: refresh ? { refresh: "1" } : {} },
      {
        json: (body) => (result = body.templates),
        setHeader: (name, value) => assert.deepEqual([name, value], ["X-Template-Catalog-Stale", "1"]),
        status: (code) => ({
          json: () => {
            result = code;
          },
        }),
      },
    );
  let result;
  await get();
  assert.deepEqual(result, [
    {
      name: "lab_reminder",
      language: "en_US",
      category: "UTILITY",
      body: "Welcome {{1}}, your reference is {{2}}.",
      paramCount: 2,
      hasMediaHeader: false,
    },
  ]);
  const calls = graphCalls.length;
  await get(false);
  assert.equal(graphCalls.length, calls);
  console.log(
    "PASS isolated DB, Redis, blocked egress, mock Graph, picker contract, cache and ordered personalized send",
  );
  await pagination(get, () => result);
  process.exit(0);
} catch (error) {
  console.error(
    "Baseline failed",
    error.name,
    error.code,
    error instanceof assert.AssertionError ? error.message.slice(0, 200) : "",
    error.stack
      .split("\n")
      .filter((s) => s.includes("at ") && !s.includes("http"))
      .slice(0, 5),
  );
  process.exit(1);
}
