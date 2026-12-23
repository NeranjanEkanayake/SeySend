import { readFileSync, openSync, closeSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { probe, version, verifyResponseVersion } from "./probe.mjs";

let attempted = false;
try {
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.cwd() !== "/probe") throw Error();
  const json = (file) => JSON.parse(readFileSync(file, "utf8"));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const action = await rl.question("REAL META TEST ONLY. Type check, submit, read or send: ");
    const result = await probe(json("account.json"), json("approval.json"), action, {
      async request(path, body) {
        const token = readFileSync("/run/secrets/test_token", "utf8").trim();
        if (!token || /\s/.test(token)) throw Error();
        const response = await fetch("https://graph.facebook.com/" + version + "/" + path, {
          method: body ? "POST" : "GET",
          redirect: "error",
          signal: AbortSignal.timeout(15000),
          headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: body ? JSON.stringify(body) : undefined,
        });
        console.log("REAL META HTTP", response.status);
        try {
          verifyResponseVersion(response);
        } catch {
          console.error("Graph version missing or different from", version);
          throw Error();
        }
        const data = await response.json();
        if (!response.ok || data.error) {
          if (Number.isSafeInteger(data.error?.code)) console.error("Graph error code", data.error.code);
          throw Error();
        }
        return data;
      },
      async confirm(phrase, body) {
        console.log("REAL META. Review this exact POST", JSON.stringify(body));
        return (await rl.question("Type " + phrase + " to authorize it: ")) === phrase;
      },
      reserve(key) {
        closeSync(openSync("/attempts/" + key, "wx", 0o600));
        attempted = true;
      },
    });
    console.log("REAL META", result);
  } finally {
    rl.close();
  }
} catch {
  console.error(
    attempted
      ? "REAL META outcome uncertain. Do not retry. Inspect WhatsApp Manager."
      : "Stopped. Check test approval, account, version, response, or previous attempt. No new POST authorized.",
  );
  process.exitCode = 1;
}
