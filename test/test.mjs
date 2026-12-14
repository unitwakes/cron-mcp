// node test/test.mjs — no dependencies.
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { explain, nextRuns } from "../src/explain.js";
import { convert } from "../src/convert.js";
import { COMMON, SPECIAL } from "../src/pages.js";
import { execFileSync } from "node:child_process";
import { parseCron, nextCron } from "../src/cron.js";
let pass = 0;
const t = async (name, fn) => { await fn(); pass++; console.log("ok -", name); };

await t("descriptions", () => {
  const d = e => explain(e).description;
  assert.equal(d("0 3 * * mon-fri"), "At 03:00, on weekdays (Monday–Friday).");
  assert.equal(d("*/15 * * * *"), "Every 15 minutes.");
  assert.equal(d("0 */6 * * *"), "At 00:00, 06:00, 12:00 and 18:00.");
  assert.equal(d("@weekly"), "At 00:00, on Sunday.");
  assert.equal(d("0 0 1,15 * *"), "At 00:00, on days 1 and 15 of the month.");
  assert.equal(d("0 9-17 * * 1-5"), "At minute 0, during hours 09–17, on weekdays (Monday–Friday).");
  assert.equal(d("0 0 * jan,jul *"), "At 00:00, in Jan and Jul.");
});

await t("warnings", () => {
  const w = e => explain(e).warnings.join(" | ");
  assert.match(w("0 12 1 * mon"), /EITHER/);
  assert.match(w("0 0 30 2 *"), /Never runs in Feb/);
  assert.match(w("0 0 31 * *"), /Never runs in Feb, Apr, Jun, Sep and Nov/);
  assert.match(w("*/7 * * * *"), /shorter than 7 \(4 minutes\)/);
  assert.match(w("* 9 * * *"), /60 times a day/);
  assert.match(w("0 0 * * 7"), /Sunday/);
  assert.equal(w("0 3 * * *"), "");
});

await t("invalid input", () => {
  assert.throws(() => explain("61 * * * *"), /out of range/);
  assert.throws(() => explain("* * *"), /5 fields/);
  assert.throws(() => nextRuns("0 3 * * *", { tz: "Mars/Olympus" }), /unknown time zone/);
});

await t("next runs: tz conversion", () => {
  const r = nextRuns("0 3 * * mon-fri", { tz: "America/New_York", count: 3, after: "2026-12-10T21:00:00Z" });
  assert.deepEqual(r.runs.map(x => x.utc), ["2026-12-11T08:00:00Z", "2026-12-14T08:00:00Z", "2026-12-15T08:00:00Z"]);
  assert.equal(r.runs[0].weekday, "Friday");
  const u = nextRuns("*/15 * * * *", { count: 4, after: "2027-01-01T00:00:00Z" });
  assert.deepEqual(u.runs.map(x => x.utc), ["2027-01-01T00:15:00Z", "2027-01-01T00:30:00Z", "2027-01-01T00:45:00Z", "2027-01-01T01:00:00Z"]);
  assert.equal(u.interval, "every 15m");
});

await t("DST gap and overlap (Berlin 2027)", () => {
  const gap = nextRuns("30 2 * * *", { tz: "Europe/Berlin", count: 2, after: "2027-03-27T12:00:00Z" });
  assert.deepEqual(gap.runs.map(x => x.utc), ["2027-03-29T00:30:00Z", "2027-03-30T00:30:00Z"]);
  assert.match(gap.dst_notes[0], /2027-03-28 02:30 doesn't exist/);
  const lap = nextRuns("30 2 * * *", { tz: "Europe/Berlin", count: 1, after: "2027-10-30T12:00:00Z" });
  assert.equal(lap.runs[0].utc, "2027-10-31T00:30:00Z"); // first occurrence (CEST)
  assert.match(lap.dst_notes[0], /happens twice/);
});

await t("never", () => {
  assert.match(nextRuns("0 0 30 2 *", {}).never, /never fires/);
});

const post = body => worker.fetch(new Request("https://x/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
await t("MCP protocol", async () => {
  const init = await (await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json();
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  const tools = (await (await post({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json()).result.tools.map(x => x.name);
  assert.deepEqual(tools, ["explain_cron", "next_runs", "convert_cron"]);
  const r = (await (await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "next_runs", arguments: { expression: "@daily", tz: "Asia/Tokyo", count: 2, after: "2027-01-01T00:00:00Z" } } })).json()).result;
  assert.equal(r.structuredContent.runs[0].utc, "2027-01-01T15:00:00Z");
  assert.equal(r.structuredContent.runs[0].unix, undefined);
  const bad = (await (await post({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "explain_cron", arguments: { expression: "nope" } } })).json()).result;
  assert.equal(bad.isError, true);
  assert.equal((await (await post({ jsonrpc: "2.0", id: 5, method: "x" })).json()).error.code, -32601);
});

await t("HTML + JSON API", async () => {
  const html = await (await worker.fetch(new Request("https://x/?s=0+0+31+*+*&tz=Europe/Berlin"))).text();
  assert.match(html, /Never runs in Feb/);
  assert.ok(!/<script/.test(await (await worker.fetch(new Request("https://x/?s=%3Cscript%3E"))).text()), "escaped");
  const j = await (await worker.fetch(new Request("https://x/api/next?s=0+12+*+*+*&n=2&after=2027-01-01T00:00:00Z"))).json();
  assert.equal(j.runs.length, 2);
  assert.equal((await worker.fetch(new Request("https://x/api/explain?s=bad"))).status, 400);
});

await t("vixie day semantics: */N day-of-month ANDs with weekday", () => {
  const r = nextRuns("0 9 */2 * 1", { count: 3, after: "2027-01-01T00:00:00Z" });
  assert.deepEqual(r.runs.map(x => x.utc.slice(0, 10)), ["2027-01-11", "2027-01-25", "2027-02-01"]);
});

await t("convert: targets", () => {
  const w = convert("0 9 * * 1-5");
  assert.deepEqual(w.systemd.OnCalendar, ["Mon..Fri *-*-* 09:00:00"]);
  assert.deepEqual(w.eventbridge, ["cron(0 9 ? * MON-FRI *)"]);
  assert.deepEqual(w.quartz, ["0 0 9 ? * MON-FRI"]);
  assert.equal(w.spring, "0 0 9 * * 1-5");
  assert.equal(w.cloudflare, "0 9 * * MON-FRI");
  const o = convert("0 12 1 * mon");
  assert.equal(o.systemd.OnCalendar.length, 2);
  assert.equal(o.eventbridge.length, 2);
  assert.equal(o.spring, null);
  assert.deepEqual(convert("*/15 * * * *").eventbridge, ["cron(0/15 * * * ? *)"]);
  assert.equal(convert("0 9 */2 * 1-5").eventbridge, null);
});

await t("convert: systemd OnCalendar matches systemd-analyze", () => {
  let sa; try { execFileSync("systemd-analyze", ["--version"]); sa = true; } catch { console.log("   (skipped: no systemd-analyze)"); return; }
  const exprs = [...COMMON.map(c => c[2]), "0 0 * * 0-2", "0 0 * * 1-5,0", "0 0 * * sun,sat", "0 12 1 * mon", "0 9 */2 * 1-5", "23 0-20/2 * * *", "0 0 29 2 *", "*/7 * * * *"];
  const base = Date.parse("2026-12-14T00:00:00Z") / 1000;
  for (const e of exprs) {
    const c = parseCron(e); let t = base; const want = [];
    for (let i = 0; i < 6; i++) { t = nextCron(c, t); want.push(new Date(t * 1000).toISOString().slice(0, 16)); }
    const got = new Set();
    for (const oc of convert(e).systemd.OnCalendar) {
      const out = execFileSync("systemd-analyze", ["calendar", "--iterations=6", "--base-time=2026-12-14 00:00:00 UTC", oc + " UTC"], { env: { ...process.env, TZ: "UTC" } }).toString();
      for (const m of out.matchAll(/(\d{4}-\d\d-\d\d \d\d:\d\d):00 UTC/g)) got.add(m[1].replace(" ", "T"));
    }
    assert.deepEqual([...got].sort().slice(0, 6), want, e);
  }
});

await t("blind-test fixes", () => {
  assert.deepEqual(convert("0 0 * * 0-2").systemd.OnCalendar, ["Mon,Tue,Sun *-*-* 00:00:00"]);
  assert.deepEqual(convert("0 0 * * 1-5,0").systemd.OnCalendar, ["Mon..Fri,Sun *-*-* 00:00:00"]);
  assert.equal(convert("0 0 * * 0-6").notes.length, 0);
  assert.match(convert("0 0 30 2 *").warnings.join(), /Never runs/);
  assert.match(explain("*/90 * * * *").warnings.join(), /larger than the field's range/);
  assert.throws(() => explain("0 0 * * fri-mon"), /range start is after its end/);
  assert.throws(() => explain("@reboot"), /startup/);
  assert.equal(explain("@WEEKLY").normalized, "0 0 * * 0");
});

await t("schedule pages, sitemap, robots", async () => {
  const get = async p => worker.fetch(new Request("https://x" + p));
  for (const [slug, , expr] of COMMON) {
    const r = await get("/" + slug); assert.equal(r.status, 200, slug);
    const h = await r.text(); assert.ok(h.includes(expr.replace(/\*/g, "*")), slug); assert.match(h, /OnCalendar|systemd/);
  }
  for (const slug of Object.keys(SPECIAL)) assert.equal((await get("/" + slug)).status, 200, slug);
  assert.equal((await get("/nope-nope")).status, 404);
  const sm = await (await get("/sitemap.xml")).text();
  assert.equal((sm.match(/<loc>/g) || []).length, 1 + COMMON.length + Object.keys(SPECIAL).length);
  assert.match(await (await get("/robots.txt")).text(), /Sitemap:/);
  assert.equal((await (await get("/api/convert?s=@daily")).json()).systemd.OnCalendar[0], "*-*-* 00:00:00");
  assert.equal(new Set(COMMON.map(c => c[0])).size, COMMON.length);
});

console.log(`\n${pass} passed`);
