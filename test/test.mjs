// node test/test.mjs — no dependencies.
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { explain, nextRuns } from "../src/explain.js";
import { convert } from "../src/convert.js";
import { COMMON, SPECIAL } from "../src/pages.js";
import { DIALECT_PAGES, dialectPage } from "../src/dialectpages.js";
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
  assert.deepEqual(tools, ["explain_cron", "next_runs", "convert_cron", "cron_to_utc", "check_github_schedule", "find_schedules", "measure_schedule_delay", "github_cron_status"]);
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
  assert.equal((sm.match(/<loc>/g) || []).length, 14 + COMMON.length + Object.keys(SPECIAL).length);
  assert.match(await (await get("/robots.txt")).text(), /Sitemap:/);
  assert.equal((await (await get("/api/convert?s=@daily")).json()).systemd.OnCalendar[0], "*-*-* 00:00:00");
  assert.equal(new Set(COMMON.map(c => c[0])).size, COMMON.length);
});


// cron_to_utc: brute-force check. Every local run in a year (computed by nextInTz) must equal the runs
// of the UTC lines valid in that period, and the all-year lines + guard must pick out exactly the same instants.
await t("cron_to_utc matches local schedule for a year", async () => {
  const { toUtc } = await import("../src/utc.js");
  const { nextInTz, tzOffset } = await import("../src/cron.js");
  const cases = [["0 9 * * 1-5", "America/New_York"], ["30 0 * * 1", "Asia/Kolkata"], ["0 22 * * 1-5", "America/Los_Angeles"],
    ["*/15 9-17 * * *", "Australia/Sydney"], ["0 9 1 * *", "Europe/Berlin"], ["5/20 7 * * sat,sun", "Asia/Kathmandu"], ["0 1 * * 0", "Pacific/Auckland"], ["45 23 * * 5", "America/St_Johns"]];
  const after = "2026-12-15T00:00:00Z", start = Date.parse(after) / 1000;
  for (const [e, tz] of cases) {
    const r = toUtc(e, tz, { after });
    const end = start + 360 * 86400;
    const local = []; for (let x = nextInTz(parseCron(e), start, tz); x && x < end; x = nextInTz(parseCron(e), x, tz)) local.push(x);
    const utcRuns = [];
    for (const p of r.periods) {
      assert.ok(p.utc_cron, `${e} ${tz} should convert`);
      const pf = Date.parse(p.from) / 1000, pu = p.until ? Math.min(Date.parse(p.until) / 1000, end) : end;
      for (const line of p.utc_cron) { const c = parseCron(line); for (let x = nextCron(c, pf - 1); x && x < pu; x = nextCron(c, x)) utcRuns.push(x); }
    }
    utcRuns.sort((a, b) => a - b); while (utcRuns[0] <= start) utcRuns.shift();
    // Runs inside a DST gap/overlap hour may legitimately differ; compare everything else.
    const nearSwitch = x => r.periods.some(p => p.until && Math.abs(Date.parse(p.until) / 1000 - x) < 2 * 3600);
    assert.deepEqual(utcRuns.filter(x => !nearSwitch(x)), local.filter(x => !nearSwitch(x)), `${e} ${tz}`);
    if (r.all_year) {
      const wanted = new Set(r.all_year.guard.match(/\d\d(:\d\d)?/g));
      const hm = x => { const d = new Date((x + tzOffset(tz, x)) * 1000); return r.all_year.guard.includes("%H:%M") ? `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}` : String(d.getUTCHours()).padStart(2, "0"); };
      const all = new Set();
      for (const line of r.all_year.utc_cron) { const c = parseCron(line); for (let x = nextCron(c, start - 1); x && x < end; x = nextCron(c, x)) all.add(x); }
      const kept = [...all].filter(x => x > start && wanted.has(hm(x))).sort((a, b) => a - b);
      assert.deepEqual(kept.filter(x => !nearSwitch(x)), local.filter(x => !nearSwitch(x)), `${e} ${tz} all_year`);
    }
  }
  assert.ok(toUtc("0 0 1 * *", "Europe/Berlin").periods.every(p => p.utc_cron === null));
  assert.throws(() => toUtc("0 9 * * *", "Mars/Base"), /time zone/);
});

await t("github actions schedule checker", async () => {
  const { checkGithubSchedule: g } = await import("../src/gha.js");
  const now = Date.parse("2027-01-10T00:00:00Z");
  const wf = `on:\n  push:\n  schedule:\n    - cron: "17 9 * * 1-5"\n      timezone: "America/New_York"\n    - cron: */15 * * * *\n    - cron: '30 2 * * *' # x\n      timezone: Europe/Berlin\n    - cron: "@daily"\n    - timezone: "EST"\n    - cron: "*/2 * * * *"\n    - cron: "17 9 * * 1-5"\n      timezone: "America/New_York"\n`;
  const r = g({ workflow: wf, now });
  const [a, b, c, d, e, f, h] = r.schedules;
  assert.equal(r.schedules.length, 7);
  assert.deepEqual([a.errors, a.warnings], [[], []]);
  assert.equal(a.next_runs[0].utc, "2027-01-11T14:17:00Z");
  assert.match(b.errors[0], /alias/);
  assert.equal(c.timezone, "Europe/Berlin");
  assert.match(c.dst.join(" "), /2027-03-28 02:30 doesn't exist.*03:00/);
  assert.match(c.dst.join(" "), /2027-10-31 02:30 happens twice/);
  assert.match(d.errors[0], /doesn't support @daily.*0 0 \* \* \*/);
  assert.match(e.errors[0], /no "cron:"/);
  assert.match(f.errors.join(" "), /every 2 minutes.*5 minutes/);
  assert.match(h.warnings.join(" "), /Same schedule as line 4/);
  assert.equal(r.ok, false);
  const z = g({ cron: "0 9 * * *", now });
  assert.match(z.schedules[0].warnings[0], /minute 0/);
  assert.match(z.schedules[0].suggestion, /^(4[1-9]|5[1-8]) 8 \* \* \*$/);
  // wake #18: measured delays -> second half of the PREVIOUS hour; never cross a day boundary when days are restricted
  const sug = (cron, timezone) => g({ cron, timezone, now }).schedules[0];
  assert.match(sug("0 0 * * *").suggestion, /^(4[1-9]|5[1-8]) 23 \* \* \*$/);
  assert.match(sug("0 0 * * *").warnings.join(), /00:xx UTC/);
  assert.doesNotMatch(sug("0 0 * * *", "America/Chicago").warnings.join(), /00:xx UTC/);
  assert.match(sug("0 0 * * 1").suggestion, /^(4[1-9]|5[1-8]) 0 \* \* 1$/);
  assert.match(sug("0 0,12 1 * *").suggestion, /^(4[1-9]|5[1-8]) 0,12 1 \* \*$/);
  assert.match(sug("0 6,18 * * 1-5").suggestion, /^(4[1-9]|5[1-8]) 5,17 \* \* 1-5$/);
  assert.match(sug("0 * * * *").suggestion, /^(4[1-9]|5[1-8]) \* \* \* \*$/);
  assert.match(sug("0 */6 * * *").suggestion, /^(4[1-9]|5[1-8]) \*\/6 \* \* \*$/);
  assert.notEqual(sug("0 3 * * *").suggestion.split(" ")[0] % 5, 0);
  assert.match(g({ cron: "0 9 * * *", timezone: "EST" }).schedules[0].errors[0], /IANA/);
  assert.match(g({ cron: "5 9 * * 7" }).schedules[0].warnings.join(), /0-6/);
  assert.match(g({ workflow: "\"10 4 * * *\"" }).summary, /1 schedule: no errors/);
  assert.throws(() => g({ workflow: "name: x\non: push\n" }), /no schedule found/);
  // blind-test regressions (wake #14)
  const one = (cron, timezone) => g({ cron, timezone, now }).schedules[0];
  assert.deepEqual(one("17 3 * * *", "America/New_York").dst, []);
  assert.deepEqual(one("0 3 * * *", "America/New_York").dst, []);
  assert.deepEqual(one("0 2 * * *", "Europe/London").dst, []);
  assert.match(one("0 2 * * *", "America/New_York").dst.join(), /2027-03-14 02:00 doesn't exist/);
  assert.doesNotMatch(one("0 2 * * *", "America/New_York").dst.join(), /twice/);
  assert.match(one("0 1 * * *", "America/New_York").dst.join(), /2027-11-07 01:00 happens twice/);
  assert.equal(one("*/5 * * * *").warnings.length, 0);
  assert.equal(one("*/15 * * * *").warnings.length, 0);
  assert.match(one("17\u00a05 * * *").errors[0], /non-ASCII/);
  assert.match(one("17 5 * * *", "america/new_york").warnings[0], /America\/New_York/);
  const flow = s => g({ workflow: s, now }).schedules.map(x => [x.cron, x.timezone]);
  assert.deepEqual(flow(`on: {schedule: [{cron: "0 0 * * 1", timezone: "Europe/London"}]}`), [["0 0 * * 1", "Europe/London"]]);
  assert.deepEqual(flow(`on:\n  schedule: [{cron: "17 5 * * *"}, {cron: '18 5 * * *'}]\n`), [["17 5 * * *", null], ["18 5 * * *", null]]);
  assert.deepEqual(flow(`"on":\n  schedule:\n  - {cron: "17 5 * * *", timezone: "Asia/Tokyo"}\n  - "cron": "18 5 * * *"\n  - cron: >-\n      19 5 * * *\n  workflow_dispatch:\n    inputs:\n      cron:\n        default: "* * * * *"\njobs:\n  a:\n    env:\n      cron: 5\n    steps:\n      - with:\n          timezone: Europe/Paris\n    strategy:\n      matrix:\n        include:\n          - cron: "1 1 1 1 1"\n`),
    [["17 5 * * *", "Asia/Tokyo"], ["18 5 * * *", null], ["19 5 * * *", null]]);
  assert.throws(() => g({ workflow: "on: push\nenv:\n  cron: '0 0 * * *'\n" }), /no schedule found/);
  assert.match(g({ workflow: "on:\n  schedule:\n    - crons: '1 1 * * *'\n    - cron: '2 1 * * *'\n" }).problems[0], /unknown key "crons"/);
  assert.deepEqual(flow(`on:\n  schedule:\n    [{cron: "17 5 * * *"}, {cron: "18 5 * * *"}]\n`), [["17 5 * * *", null], ["18 5 * * *", null]]);
  assert.deepEqual(flow(`on:\n  schedule:\n    -\n      cron: "17 5 * * *"\n      timezone: "Asia/Tokyo"\n    -\n      cron: "18 5 * * *"\n`), [["17 5 * * *", "Asia/Tokyo"], ["18 5 * * *", null]]);
  // over MCP and HTTP
  const call = await worker.fetch(new Request("https://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "check_github_schedule", arguments: { workflow: wf } } }) }));
  assert.equal((await call.json()).result.structuredContent.schedules.length, 7);
  const api = await worker.fetch(new Request("https://x/api/github", { method: "POST", body: wf }));
  assert.equal((await api.json()).schedules.length, 7);
  const fd = new FormData(); fd.set("workflow", wf);
  const page = await (await worker.fetch(new Request("https://x/github-actions-schedule-checker", { method: "POST", body: fd }))).text();
  assert.match(page, /starts an alias/);
  assert.match(await (await worker.fetch(new Request("https://x/github-actions-schedule-checker"))).text(), /GitHub Actions schedule checker/);
});

await t("multi-line specials keep an exact gap for a year; */N day/week/month traps", () => {
  for (const [slug, sp] of Object.entries(SPECIAL)) {
    if (!sp.lines) continue;
    const all = sp.lines.flatMap(l => { const c = parseCron(l), out = []; let x = Date.UTC(2027, 0, 1) / 1000 - 60;
      while ((x = nextCron(c, x)) && x < Date.UTC(2028, 0, 1) / 1000) out.push(x * 1000); return out; }).sort((a, b) => a - b);
    const days = (all.at(-1) - all[0]) / 864e5; assert.ok(days > 30, slug);
    for (let i = 1; i < all.length; i++) assert.equal((all[i] - all[i - 1]) / 6e4, sp.gap, `${slug} at ${new Date(all[i]).toISOString()}`);
    for (const row of sp.rows) if (/^crontab/.test(row[0])) for (const l of row[1].split("\n")) parseCron(l.split(" ").slice(0, 5).join(" "));
  }
  const e = explain("0 0 */2 * *");
  assert.match(e.description, /days 1, 3, 5/); assert.deepEqual(e.fields.day_of_month.slice(0, 3), [1, 3, 5]);
  assert.match(e.warnings.join(), /not "every 2 days"/); assert.match(e.warnings.join(), /two days in a row/);
  assert.doesNotMatch(explain("0 0 */2 2 *").warnings.join(), /every 2 days/);
  assert.doesNotMatch(explain("0 0 */1 * *").warnings.join(), /every 1 days/);
  assert.match(explain("0 0 */2 * 1").description, /but only if it's a Monday/);
  assert.match(explain("0 0 * * */2").warnings.join(), /restarts every Sunday/);
  assert.match(explain("0 0 1 */5 *").warnings.join(), /2 months, not 5/);
  assert.equal(explain("0 0 */4 * *").fields.day_of_month.length, 8);
  assert.match(explain("0 0 */2 * 1,3").description, /Monday or Wednesday/);
  assert.doesNotMatch(explain("0 0 29-31/2 * *").warnings.join(), /every 2 days|day 29 in/);
  assert.equal(explain("0 0 1/1 * *").warnings.length, 0);
  assert.match(explain("0 0 1-31 * 1").warnings.join(), /runs every day/);
  assert.match(explain("0 0 10/5 * *").warnings.join(), /not "every 5 days"/);
  assert.match(explain("0 0 5/10 * *").warnings.join(), /8 days, 9 days, 10 days and 11 days/);
});

await t("dialects: AWS, Quartz, Spring, Cloudflare, L/W/#", () => {
  const d = (e, o) => explain(e, o);
  assert.equal(d("cron(0 9 ? * MON-FRI *)").dialect, "aws");
  assert.match(d("cron(0 17 ? * 6L *)").description, /last Friday/);
  assert.match(d("cron(15 10 ? * 2#1 2027)").description, /first Monday.*2027/);
  assert.match(d("cron(0 9 * * 2 *)").warnings.join(), /exactly one/);
  assert.equal(d("0 0 12 ? * WED").dialect, "quartz");
  assert.match(d("0 0 9 ? * 1").description, /Sunday/);
  assert.match(d("0 0 9 ? * 1", { dialect: "spring" }).description, /Monday/);
  assert.equal(d("0 0 9 * * 1-5").dialect, "spring");
  assert.match(d("0 0 9 * * 1-5").description, /weekdays/);
  assert.match(d("0 0 9 * * 7").description, /Sunday/);
  assert.match(d("0 30 9 L * ? 2027-2028").description, /last day.*2027 and 2028/);
  assert.match(d("*/30 * * * * *").description, /seconds 0 and 30/);
  assert.match(d("0 9 * * 2#1", { dialect: "cloudflare" }).description, /first Monday/);
  assert.match(d("0 9 * * 1#1").warnings.join(), /Cloudflare numbers them/);
  assert.throws(() => d("rate(5 minutes)"), /rate expression/);
  assert.throws(() => d("cron(0 9 ? * 8 *)"), /1-7/);
  assert.throws(() => d("0 9 * * *", { dialect: "bogus" }), /unknown dialect/);
  // Spring ANDs the day fields; standard cron ORs them
  const sp = nextRuns("0 0 9 13 * FRI", { count: 3, after: "2027-01-01T00:00:00Z" }).runs.map(r => r.utc.slice(0, 10));
  assert.deepEqual(sp, ["2027-08-13", "2028-10-13", "2029-04-13"]);
  assert.equal(nextRuns("0 9 13 * 5", { count: 2, after: "2027-01-01T00:00:00Z" }).runs[0].utc.slice(0, 10), "2027-01-01");
  // extensions: brute-force against plain date logic for 2 years
  const days = e => { const out = []; let x = Date.UTC(2027, 0, 1) / 1000 - 60; const c = parseCron(e);
    while ((x = nextCron(c, x)) && x < Date.UTC(2029, 0, 1) / 1000) out.push(new Date(x * 1000)); return out; };
  const ld = dt => new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
  assert.equal(days("0 0 L * *").length, 24); assert.ok(days("0 0 L * *").every(x => x.getUTCDate() === ld(x)));
  assert.ok(days("0 0 L-3 * *").every(x => x.getUTCDate() === ld(x) - 3));
  assert.ok(days("0 0 * * 5L").every(x => x.getUTCDay() === 5 && x.getUTCDate() > ld(x) - 7)); assert.equal(days("0 0 * * 5L").length, 24);
  assert.ok(days("0 0 * * 1#3").every(x => x.getUTCDay() === 1 && x.getUTCDate() >= 15 && x.getUTCDate() <= 21));
  const w = days("0 0 LW * *"); assert.equal(w.length, 24); assert.ok(w.every(x => x.getUTCDay() >= 1 && x.getUTCDay() <= 5 && x.getUTCDate() > ld(x) - 3));
  const n1 = days("0 0 1W * *"); assert.ok(n1.every(x => x.getUTCDay() >= 1 && x.getUTCDay() <= 5 && x.getUTCDate() <= 3 && x.getUTCMonth() === new Date(x).getUTCMonth()));
  assert.equal(days("0 0 31W * *").length, 14); // only months with 31 days
  // other tools refuse extensions clearly
  assert.throws(() => convert("0 9 L * *"), /standard 5-field/);
  assert.match(d("cron(0 9 ? * L *)").description, /Saturday/);
  for (const [e, o] of [["0 0 8 ? * 2/2"], ["cron(0 8 ? * 2/2 *)"], ["0 12 * * 2/2", { dialect: "cloudflare" }], ["0 0 8 ? * MON/2"]]) assert.match(d(e, o).description, /on Monday, Wednesday and Friday\./, e);
  assert.match(d("0 0 8 ? * */2").description, /Sunday, Tuesday, Thursday and Saturday/);
  assert.match(d("0 0 12 ? * FRI-MON").description, /Sunday, Monday, Friday and Saturday/);
  assert.throws(() => d("0 0 9 ? * 2#6"), /0 = Sunday/);
  assert.throws(() => d("cron(0 8 ? * MON-FRI *"), /closing parenthesis/);
  assert.match(d("0 0 9 L-0 * ?").description, /last day of the month/);
  for (const [path, pg] of Object.entries(DIALECT_PAGES)) { const h = dialectPage(path); assert.ok(h && !h.includes("✗"), path); for (const e of pg.examples) assert.equal(explain(e, { dialect: pg.dialect }).warnings.filter(w => /reject/.test(w)).length, 0, e); }
});

console.log(`\n${pass} passed`);

// find_schedules (cronscan detectors on posted files)
{
  const { findSchedules } = await import("../src/findschedules.js");
  const r = findSchedules({ now: Date.parse("2026-12-18T21:00:00Z"), files: [
    { path: "wrangler.toml", content: 'name="x"\n[triggers]\ncrons = ["0 12 * * 2#1"]\n' },
    { path: "k8s/a.yaml", content: "kind: CronJob\nspec:\n  schedule: \"30 2 * * *\"\n  timeZone: Europe/Berlin\n" },
  ] });
  assert.equal(r.schedules.length, 2);
  assert.equal(r.schedules[0].next, "2027-01-04T12:00:00Z");
  assert.equal(r.schedules[1].next, "2026-12-19T01:30:00Z");
  assert.throws(() => findSchedules({ files: [] }), /files/);
  console.log("ok find_schedules");
}
// measure_delay (wake #23)
{
  const { measureDelay } = await import("../src/lag.js");
  const r = measureDelay({ crons: ["0 5 * * *"], runs: ["2026-12-20T05:03:00Z", "2026-12-21T10:30:00Z", "2026-12-23T05:10:00Z", "2026-12-19T04:00:00Z"], since: "2026-12-19T12:00:00Z" });
  assert.deepEqual(r.delays_min, [3, 330, 10]); assert.equal(r.ignored_before_edit, 1); assert.equal(r.skipped_slots, 1);
  const tz = measureDelay({ workflow: 'on:\n  schedule:\n    - cron: "0 9 * * *"\n      timezone: America/New_York\n', runs: ["2026-12-21T14:20:00Z", "2026-12-22T14:05:00Z"] });
  assert.deepEqual(tz.delays_min, [20, 5]);
  const dense = measureDelay({ crons: ["*/10 * * * *"], runs: ["2026-12-21T00:09:00Z", "2026-12-21T00:19:00Z", "2026-12-21T00:28:00Z"] });
  assert.equal(dense.tier, "unclear");
  assert.throws(() => measureDelay({ crons: ["0 5 * * *"], runs: [] }));
  const runs = [];
  for (let d = 1; d <= 10; d++) { runs.push(`2026-12-${String(d).padStart(2, "0")}T05:07:00Z`); if (d % 4 === 0) runs.push(`2026-12-${String(d).padStart(2, "0")}T17:20:00Z`); }
  const two = measureDelay({ crons: ["0 5 * * *", "0 17 * * *"], runs });
  assert.deepEqual(two.by_slot.map(b => [b.slot, b.expected, b.ran]), [["05:00", 10, 10], ["17:00", 9, 2]]);
  assert.match(two.slot_note, /17:00/); assert.equal(two.slot_timeline[1].delay_min, null);
  // spring forward: nonexistent 02:30 fires at 03:30 EDT, must stay in the 02:30 row (wake #25)
  const sf = [];
  for (let day = 1; day <= 14; day++) for (const h of [2, 14]) sf.push(new Date(Date.UTC(2026, 2, day, day === 8 && h === 2 ? 7 : h + (day < 8 ? 5 : 4), 35)).toISOString());
  const spring = measureDelay({ workflow: 'on:\n  schedule:\n    - cron: "30 2,14 * * *"\n      timezone: America/New_York\n', runs: sf, since: "2026-02-28T00:00:00Z" });
  assert.deepEqual(spring.by_slot.map(b => [b.slot, b.expected]), [["02:30", 14], ["14:30", 14]]);
  console.log("ok - measure_delay");
}

// github_cron_status: synthetic probe data
{
  const { cronStatus, nextSlot } = await import("../src/cronstatus.js");
  const MIN = [0, 7, 17, 30, 47], rows = [];
  const t0 = Date.parse("2026-12-20T00:00Z");
  for (let h = 0; h < 24 * 9; h++) for (const m of MIN) { const n = t0 + h * 3600e3 + m * 60e3, d = h >= 24 * 8 + 2 ? 110 : 40; rows.push({ n, c: n + d * 60e3, d }); }
  const at = (iso) => cronStatus(rows, Date.parse(iso));
  const s1 = at("2026-12-27T12:00Z"); console.assert(s1.status === "normal", "normal day", s1.summary);
  const s2 = at("2026-12-28T05:00Z"); console.assert(s2.status === "very_slow", "spike", s2.summary);
  // overdue slot with no new rows at all → slow before any late run arrives
  const cut = rows.filter(r => r.n < Date.parse("2026-12-27T12:00Z"));
  const s3 = cronStatus(cut, Date.parse("2026-12-27T13:30Z")); console.assert(s3.status !== "normal" && s3.waiting_min > 80, "overdue", s3.summary);
  console.assert(nextSlot(Date.parse("2026-12-27T12:47Z")) === Date.parse("2026-12-27T13:00Z"), "nextSlot wrap");
  console.assert(cronStatus([], Date.now()).status === "unknown", "empty");
  console.log("ok - github_cron_status");
}
{
  const { cronStatus } = await import("../src/cronstatus.js");
  const MIN = [0, 7, 17, 30, 47], rows = [];
  const t0 = Date.parse("2026-12-20T00:00Z");
  for (let h = 0; h < 24 * 8 + 20; h++) for (const m of MIN) { const n = t0 + h * 3600e3 + m * 60e3; rows.push({ n, c: n + 40 * 60e3, d: 40 }); }
  // stale data → unknown
  assert.equal(cronStatus(rows, Date.parse("2027-01-01T05:00Z")).status, "unknown");
  // out-of-order: 20:17 created after 20:30 → pending slot must be 20:47, not 20:30
  const base = Date.parse("2026-12-28T20:00Z");
  const oo = rows.filter(r => r.n < base + 17 * 60e3).concat([{ n: base + 30 * 60e3, c: base + 70 * 60e3, d: 40 }, { n: base + 17 * 60e3, c: base + 80 * 60e3, d: 63 }]);
  const s = cronStatus(oo, base + 85 * 60e3);
  assert.equal(s.oldest_pending_slot, "2026-12-28T20:47Z");
  console.log("ok - github_cron_status edge cases");
}
{
  const r = await worker.fetch(new Request("https://cron.unitwakes.dev/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "nope" } }, { jsonrpc: "2.0", id: 2, method: "tools/call", params: null }]) }));
  const out = await r.json();
  assert.equal(out[0].error.code, -32602); assert.equal(out[1].error.code, -32602);
  console.log("ok - unknown tool / null params");
}
