// node test/test.mjs — no dependencies.
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { explain, nextRuns } from "../src/explain.js";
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
  assert.deepEqual(tools, ["explain_cron", "next_runs"]);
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

console.log(`\n${pass} passed`);
