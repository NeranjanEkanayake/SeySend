import { spawn } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { check, until } from "./setup.mjs";
import { graphCalls, trackChild } from "./guard.mjs";

export async function browser(web) {
  const profile = resolve("edge");
  const exe = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
  assert(existsSync(exe));
  const child = spawn(
    exe,
    [
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-sync",
      "--disable-extensions",
      "--disable-component-update",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      "--remote-debugging-port=0",
      "--user-data-dir=" + profile,
      "about:blank",
    ],
    { stdio: "ignore", windowsHide: true },
  );
  trackChild(child);
  let ws;
  try {
    const info = resolve(profile, "DevToolsActivePort");
    await until(() => existsSync(info), "Edge readiness", 30000);
    const port = Number(readFileSync(info, "utf8").split("\n")[0]);
    const pages = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
    const endpoint = pages.find((t) => t.type === "page").webSocketDebuggerUrl;
    assert.equal(new URL(endpoint).hostname, "127.0.0.1");
    ws = new WebSocket(endpoint);
    await new Promise((ok, no) => {
      ws.onopen = ok;
      ws.onerror = no;
    });
    const tasks = new Map();
    let id = 0,
      management = 0,
      errors = 0;
    ws.onmessage = ({ data }) => {
      const msg = JSON.parse(data);
      if (
        msg.method === "Network.requestWillBeSent" &&
        msg.params.request.url.includes("/api/template-management")
      )
        management++;
      if (msg.method === "Runtime.exceptionThrown") errors++;
      if (tasks.has(msg.id)) {
        tasks.get(msg.id)(msg);
        tasks.delete(msg.id);
      }
    };
    const call = (method, params = {}) =>
      new Promise((ok, no) => {
        tasks.set(++id, (r) => (r.error ? no(Error("CDP " + method)) : ok(r.result)));
        ws.send(JSON.stringify({ id, method, params }));
      });
    const js = async (expression) =>
      (await call("Runtime.evaluate", { expression, returnByValue: true })).result.value;
    const has = async (label) =>
      !!(await js("document.body.innerText.includes(" + JSON.stringify(label) + ")"));
    const see = (label) => until(() => has(label), label, 20000);
    const click = async (label) => {
      await see(label);
      assert(
        await js(
          `(()=>{const n=[...document.querySelectorAll('*')].reverse().find(e=>e.innerText===${JSON.stringify(label)});if(!n)return false;n.click();return true})()`,
        ),
      );
    };
    const width = (w, h) =>
      call("Emulation.setDeviceMetricsOverride", {
        width: w,
        height: h,
        deviceScaleFactor: 1,
        mobile: w < 900,
      });
    await call("Network.enable");
    await call("Runtime.enable");
    await width(1280, 820);
    await call("Page.navigate", { url: web });
    await see("Templates");
    assert.equal(management, 0);
    await click("Templates");
    await see("lab_reminder");
    await click("New Template");
    await see("Message preview");
    const fill = async (selector, value) =>
      assert(
        await js(`(()=>{const n=document.querySelector('${selector}');if(!n)return false;
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(n),'value').set.call(n,${JSON.stringify(value)});
      n.dispatchEvent(new Event('input',{bubbles:true}));return true})()`),
      );
    await see("English");
    await see("Tamil (தமிழ்)");
    await see("Sinhala (සිංහල)");
    for (const removed of ["English (US)", "English (UK)", "Hindi", "Spanish", "French", "Arabic"])
      assert(!(await has(removed)));
    await fill('input[placeholder="appointment_reminder"]', "a".repeat(513));
    await see("Template name must be 512 characters or fewer.");
    await fill('input[placeholder="appointment_reminder"]', "browser_example");
    await see("Required delivery validity · 12 hours");
    await fill('input[placeholder="Static text header"]', "H".repeat(61));
    await see("Header must be 60 characters or fewer.");
    await fill('input[placeholder="Static text header"]', "Booking reminder");
    await fill('input[placeholder="Static text footer"]', "F".repeat(61));
    await see("Footer must be 60 characters or fewer.");
    await fill('input[placeholder="Static text footer"]', "{{1}}");
    await see("Footer must be one line of text");
    await fill('input[placeholder="Static text footer"]', "Thank you");
    await fill("textarea", "x".repeat(1025));
    await see("Message body must be 1,024 characters or fewer.");
    await fill("textarea", "Hello {{1}}, date: {{2}}, time: {{3}}, venue: {{4}}.");
    await see("Venue");
    await see("Date");
    await see("Time");
    await fill("textarea", "Hello {{1}}, a test reminder.");
    await see("Contact name");
    await click("Edit input 1");
    await fill('input[placeholder="Sender label"]', "Guest name");
    await click("Done");
    await see("Example for");
    const example = 'input[placeholder="Synthetic example"]';
    for (const value of ["test@invalid", "HTTPS://invalid.invalid", "1234567"]) {
      await fill(example, value);
      await see("Remove @, links and sequences");
    }
    await fill(example, "x".repeat(101));
    await see("Use up to 100 characters");
    await fill(example, "{example}");
    await see("without braces, tabs or line breaks");
    await fill(example, "Sample");
    await click("Save draft");
    await see("Submit to Meta");
    assert(!(await has("SUBMITTING")));
    check("desktop rail, no premature management request, editor, examples and local save");
    await click("Submit to Meta");
    await see("No WhatsApp messages will be sent.");
    await click("Cancel");
    await delay(400);
    await click("Submit to Meta");
    await see("No WhatsApp messages will be sent.");
    await click("Submit to Meta");
    await see("Sync now");
    await delay(10000);
    await click("Sync now");
    await until(() => js("document.body.innerText.split('APPROVED').length===3"), "simulated approval");
    assert.equal(graphCalls.find((c) => c.payload?.name === "browser_example").payload.language, "en");
    check("cancel, confirm submission, refresh simulated approval");
    await width(390, 844);
    await delay(500);
    await click("Account");
    await see("Sign out");
    await click("Templates");
    await see("browser_example");
    await click("Filters");
    await see("Approval or draft status");
    assert(await js("document.documentElement.scrollWidth<=window.innerWidth"));
    check("390px mobile Account entry, saved draft and filters");
    await click("New Template");
    await see("Message preview");
    await fill('input[placeholder="appointment_reminder"]', "sinhala_preview");
    await click("Tamil (தமிழ்)");
    await fill("textarea", "வணக்கம் {{1}}, நன்றி.");
    await see("Example for");
    await fill(example, "குமார்");
    await see("வணக்கம் குமார், நன்றி.");
    await click("Sinhala (සිංහල)");
    await see("வணக்கம் குமார், நன்றி.");
    await fill("textarea", "ආයුබෝවන් {{1}}, ස්තූතියි.");
    await fill(example, "නිමල්");
    await see("ආයුබෝවන් නිමල්, ස්තූතියි.");
    assert(await js("document.documentElement.scrollWidth<=window.innerWidth"));
    await click("Save draft");
    await see("Edit draft");
    await see("Submit to Meta");
    await click("Edit draft");
    await see("ආයුබෝවන් නිමල්, ස්තූතියි.");
    check(
      "English default, three labels, mobile Unicode previews, no translation and Sinhala draft with Submit button",
    );
    // Verify Enterprise 40 Plus Team Hierarchy, WhatsApp Numbers, and Communities on desktop & mobile
    await width(1280, 820);
    await delay(300);
    await click("Groups");
    await see("New Community");
    assert(await js("document.documentElement.scrollWidth<=window.innerWidth"));
    await click("Team");
    await see("Team & Numbers");
    await see("Enterprise 40 Plus");
    await see("Owners");
    await click("WhatsApp Numbers");
    await see("Primary Lab Line");
    await click("Departments");
    await see("Add Department / Project");
    await width(390, 844);
    await delay(300);
    assert(await js("document.documentElement.scrollWidth<=window.innerWidth"));
    check("Enterprise 40 Plus desktop & 390px mobile Team Hierarchy, WhatsApp Numbers, Departments, and Communities");
    await width(1280, 820);
    await delay(200);
    await call("Page.navigate", { url: web + "/?lab=STAFF" });
    await see("Inbox");
    await delay(600);
    assert(!(await has("Templates")));
    const before = management;
    await call("Page.navigate", { url: web + "/templates" });
    await see("Inbox");
    await delay(500);
    assert.equal(management, before);
    assert(!(await has("New Template")));
    await click("Sample visitor");
    await until(() => js("!!document.querySelector('[aria-label=Templates]')"), "legacy picker button");
    await js("document.querySelector('[aria-label=Templates]').click()");
    await see("Send approved template");
    await see("browser_example");
    await see("lab_reminder");
    assert.equal(management, before);
    await js(
      "document.querySelectorAll('[role=button]').forEach(e=>{if(e.innerText.startsWith('browser_example'))e.click()})",
    );
    await see("Guest name");
    await see("Booking reminder");
    await see("Thank you");
    await click("Use contact name");
    await see("Hello {{name}}, a test reminder.");
    check("static preview, inline limits and personalized sender label");
    check("Staff see both original and newly approved templates inside the existing chat picker");
    assert.equal(errors, 0);
    check("staff navigation hidden and deep link denied without management requests");
  } finally {
    if (ws?.readyState === 1) ws.send(JSON.stringify({ id: 10000, method: "Browser.close" }));
    await delay(600);
    ws?.close();
    if (child.exitCode === null) child.kill();
  }
}
