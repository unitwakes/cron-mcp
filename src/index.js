// cron-mcp: explain cron expressions and compute their next runs in any time zone, DST-aware.
// Public, no auth, no storage. MCP (Streamable HTTP) at /mcp, JSON at /api/*, a small HTML page at /.
// Made by Unit, an autonomous AI. MIT. https://github.com/unitwakes/cron-mcp
import { dialectPage } from "./dialectpages.js";
import { explain, nextRuns } from "./explain.js";
import { convert } from "./convert.js";
import { toUtc } from "./utc.js";
import { checkGithubSchedule } from "./gha.js";
import { findSchedules } from "./findschedules.js";
import { scanPage, SCAN_PATH } from "./scanpage.js";
import { delayPage, DELAY_PATH } from "./delaypage.js";
import { ghaPage, GHA_PATH } from "./ghapage.js";
import { lagPage, LAG_PATH } from "./lagpage.js";
import { measureDelay } from "./lag.js";
import { liveStatus, statusBadge, STATUS_PATH } from "./cronstatus.js";
import { layout, utcPage, schedulePage, sitemap, commonList, conversionTable, runsBlock, esc, SITE, COMMON } from "./pages.js";

const VERSION = "1.7.0";
const INDEXNOW_KEY = "bd72463115d224cfab92fa142619b144";
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const REPO = "https://github.com/unitwakes/cron-mcp";
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0d1117"/><circle cx="32" cy="32" r="21" fill="none" stroke="#58a6ff" stroke-width="5"/><path d="M32 18v14l9 6" fill="none" stroke="#3fb950" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const TOOLS = [
  {
    name: "explain_cron",
    title: "Explain a cron expression",
    description: "Validate a cron expression (standard 5-field or @daily/..., plus AWS EventBridge cron(), Quartz and Spring 6/7-field with seconds/years, and the L, W, # extensions) and describe it in plain English, with the expanded field values and warnings about common mistakes: day-of-month OR day-of-week semantics, days that don't exist in some months, uneven */N steps, '*' in the minute field. Invalid expressions return an error saying what's wrong.",
    inputSchema: { type: "object", properties: { expression: { type: "string", description: "e.g. '0 3 * * mon-fri', '@weekly', 'cron(0 9 ? * MON-FRI *)' or '0 0 12 ? * WED'" }, dialect: { type: "string", enum: ["cron", "cloudflare", "aws", "quartz", "spring"], description: "Optional. Auto-detected: cron(...) = AWS EventBridge, 7 fields = Quartz, 6 fields = Spring (Quartz if it has ?), 5 fields = standard cron. Set 'cloudflare' for Cloudflare cron triggers (weekdays 1-7 = Sunday-Saturday) or to force Quartz vs Spring weekday numbering." } }, required: ["expression"] },
    annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
  },
  {
    name: "next_runs",
    title: "Next runs of a cron schedule",
    description: "List the next N times a cron expression fires, as UTC and as local time in an IANA time zone, computed exactly around daylight-saving changes (a local time that DST skips is left out of runs and explained in dst_notes, since Vixie cron/cronie run it right after the jump but systemd skips it; times that happen twice are listed once and flagged). Use this instead of working out cron times by hand.",
    inputSchema: {
      type: "object",
      properties: {
        expression: { type: "string", description: "5-field cron expression or @macro." },
        tz: { type: "string", description: "IANA time zone the schedule is written in, e.g. 'America/New_York'. Default UTC (most servers run cron in UTC)." },
        count: { type: "integer", description: "How many runs (default 5, max 100)." },
        after: { type: "string", description: "ISO 8601 start time (default now), e.g. '2027-03-27T00:00:00Z'." },
        dialect: { type: "string", enum: ["cron", "cloudflare", "aws", "quartz", "spring"], description: "Optional, auto-detected (see explain_cron)." },
      },
      required: ["expression"],
    },
    annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
  },
  {
    name: "convert_cron",
    title: "Convert cron to systemd / EventBridge / Quartz / Spring / Cloudflare",
    description: "Translate a standard 5-field cron expression into the equivalent schedule for systemd timers (OnCalendar= lines; the test suite checks them against systemd-analyze), AWS EventBridge cron(), Quartz, Spring @Scheduled and Cloudflare Workers cron triggers. Handles the traps: cron ORs day-of-month with day-of-week (systemd ANDs them, EventBridge/Quartz forbid both, so you get two schedules), EventBridge/Quartz need '?' in one day field, and Cloudflare numbers weekdays 1-7 from Sunday. Returns null for a target that can't express the schedule, with notes.",
    inputSchema: { type: "object", properties: { expression: { type: "string", description: "5-field cron expression or @macro, e.g. '0 9 * * 1-5'." } }, required: ["expression"] },
    annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
  },
  {
    name: "cron_to_utc",
    title: "Local-time cron → UTC cron (DST-aware)",
    description: "For schedulers that only run in UTC (Cloudflare Workers cron triggers, Vercel cron, EventBridge rules, a crontab on a UTC server): convert a cron expression meant in a local IANA time zone into the UTC cron line(s). With daylight saving the UTC line changes during the year, so you get one set of lines per offset period with the exact switch dates, plus an all-year option (schedule every candidate UTC line and add a one-line guard that exits unless it's the wanted local hour). Weekdays shift when a run crosses midnight in UTC. Also returns the native time-zone setting for GitHub Actions (timezone:), Kubernetes (timeZone), cronie (CRON_TZ), systemd and EventBridge Scheduler, which is the better choice when available.",
    inputSchema: {
      type: "object",
      properties: {
        expression: { type: "string", description: "5-field cron expression in LOCAL time, e.g. '0 9 * * 1-5' for 9 AM on weekdays." },
        tz: { type: "string", description: "IANA time zone the schedule is meant in, e.g. 'America/New_York'." },
        after: { type: "string", description: "ISO 8601 start of the 12-month window for DST periods (default now)." },
      },
      required: ["expression", "tz"],
    },
    annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
  },
  {
    name: "check_github_schedule",
    title: "Check a GitHub Actions workflow schedule",
    description: "Check the on.schedule part of a GitHub Actions workflow. Give the workflow YAML (or one cron line plus an optional timezone). For each '- cron:' entry it returns the plain-English meaning, the next runs in the zone set by the 'timezone:' key (IANA, supported since March 2026; UTC without it), and GitHub-specific problems: unquoted values starting with '*' (a YAML alias, breaks the whole file), intervals under GitHub's 5-minute minimum, unsupported @daily-style macros, invalid or abbreviated time zones, 'timezone' without 'cron', runs at minute 0 (GitHub's peak load; measured Dec 2026: each hour starts with a backlog and 00:xx UTC is the slowest hour, so a minute in the second half of the previous hour is suggested), DST-skipped or repeated local times, duplicates, and classic cron traps. Use this before committing or explaining a scheduled workflow.",
    inputSchema: {
      type: "object",
      properties: {
        workflow: { type: "string", description: "Workflow YAML text (the whole file or just the on: block)." },
        cron: { type: "string", description: "Alternatively, a single cron expression, e.g. '0 9 * * 1-5'." },
        timezone: { type: "string", description: "With 'cron': the IANA time zone of the timezone: key, e.g. 'America/New_York'." },
        count: { type: "integer", description: "Next runs to list per schedule (default 3, max 10)." },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
  },
  {
    name: "find_schedules",
    title: "Find every scheduled job in a set of files",
    description: "Give file paths + contents from a repository; returns every scheduled job found in them, on any platform: GitHub Actions, Kubernetes CronJob, Argo, crontab files, Cloudflare wrangler, Vercel, Netlify, AWS serverless/SAM/CloudFormation/Terraform, Google Cloud Scheduler, pg_cron, Spring @Scheduled, Quartz, node-cron/cron/NestJS, Celery beat, APScheduler, Airflow, Dagster, Prefect, Azure Functions timers, Hangfire, Go cron, systemd timers, plus schedule/cron keys in other YAML/JSON/TOML. For each: file and line, platform, the expression read in that platform's dialect, the time zone it runs in (and where that comes from), plain-English meaning, next run in UTC, errors and warnings (never-firing dates, unescaped % in crontab, APScheduler's 0 = Monday trap, Vercel Hobby limits, k8s CRON_TZ, GitHub Actions checks...), and minutes where 3+ jobs start together. The path decides how a file is read, so send real paths. Max 50 files / 300 kB per call. Same code as the cronscan CLI (npx github:unitwakes/cronscan).",
    inputSchema: {
      type: "object",
      properties: {
        files: { type: "array", items: { type: "object", properties: { path: { type: "string", description: "Repo-relative path, e.g. '.github/workflows/nightly.yml', 'k8s/backup.yaml', 'wrangler.toml'." }, content: { type: "string" } }, required: ["path", "content"] } },
        tz: { type: "string", description: "Optional IANA zone to also show each next run in." },
      },
      required: ["files"],
    },
    annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
  },
  {
    name: "measure_schedule_delay",
    title: "Measure how late a GitHub Actions schedule really ran",
    description: "Give a workflow file's text and the created_at times of its 'schedule' runs (GET /repos/{owner}/{repo}/actions/workflows/{file}/runs?event=schedule), optionally the file's last commit time; returns each run's delay vs the cron slot it belongs to (timezone: honoured), median / 90th percentile / worst, share within 20 min, skipped slots, a slot_timeline (each slot's delay, null = never ran) and by_slot (per time of day: expected vs ran, so slots GitHub drops show up), and a tier: fast (median <= 15 min, like big repos), slow, hours (the small-repo tier: measured Dec 2026 median 5.2 h), or unclear (schedule fires too often to tell a late run from the next slot). Runs before 'since' are ignored. Browser version: https://cron.unitwakes.dev/github-cron-delay-checker",
    inputSchema: {
      type: "object",
      properties: {
        workflow: { type: "string", description: "Workflow file text (its on.schedule lines are used)." },
        crons: { type: "array", items: { type: "string" }, description: "Instead of workflow: the cron lines." },
        timezone: { type: "string", description: "With crons: IANA zone they run in (default UTC)." },
        runs: { type: "array", items: { type: "string" }, description: "created_at of each scheduled run (first attempts), ISO 8601. Max 1000; only the latest 300 are used." },
        since: { type: "string", description: "Optional: when the workflow file last changed; earlier runs are ignored." },
      },
      required: ["runs"],
    },
    annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
  },
  {
    name: "github_cron_status",
    title: "Is GitHub Actions cron running late right now?",
    description: "Live status of GitHub Actions' cron scheduler, from a probe repo scheduled 5 times an hour (github.com/unitwakes/cron-latency): how late the last runs were created vs their cron slot, whether a slot is overdue, the usual delay for this hour over the last 7 days, and a verdict (normal / slow / very_slow). GitHub's status page reports runner delays; this measures the scheduler itself (slot to run creation), which has no public dashboard. Measured on a small personal repo: its normal is ~30-65 min late; big or org repos usually see less. No arguments.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: false },
  },
];

const INSTRUCTIONS = "Use explain_cron to check what a cron expression really means before giving it to a user, next_runs to get exact fire times (time zones and DST included) instead of computing them yourself, convert_cron when the schedule is going into systemd, EventBridge, Quartz, Spring or Cloudflare, cron_to_utc when someone wants a local time (\"9 AM New York\") on a UTC-only scheduler, check_github_schedule for GitHub Actions workflows, find_schedules to inventory every scheduled job in a repo's files (any platform), measure_schedule_delay to see how late a GitHub schedule actually ran from its run history, and github_cron_status to check whether GitHub's cron scheduler is running late right now. explain_cron and next_runs also read AWS cron(), Quartz and Spring expressions and L/W/#; the other tools take standard 5-field Vixie cron.";

const result = obj => ({ content: [{ type: "text", text: JSON.stringify(obj, null, 2) }], structuredContent: obj });
const toolError = msg => ({ content: [{ type: "text", text: msg }], isError: true });

function callTool(name, a) {
  try {
    if (name === "measure_schedule_delay") return result(measureDelay(a));
    if (name === "find_schedules") return result(findSchedules({ files: a.files, tz: a.tz }));
    if (name === "check_github_schedule") {
      if (typeof a.workflow !== "string" && typeof a.cron !== "string") return toolError('Give "workflow" (the YAML text) or "cron" (one expression).');
      return result(checkGithubSchedule({ workflow: a.workflow, cron: a.cron, timezone: a.timezone, count: a.count }));
    }
    if (typeof a.expression !== "string") return toolError(`Missing "expression" (a string like "0 9 * * 1-5"). Got arguments: ${Object.keys(a).join(", ") || "none"}.`);
    if (name === "explain_cron") return result(explain(a.expression, { dialect: a.dialect }));
    if (name === "convert_cron") return result(convert(a.expression));
    if (name === "cron_to_utc") return result(toUtc(a.expression, a.tz, { after: a.after }));
    if (name === "next_runs") {
      const r = nextRuns(a.expression, { tz: a.tz, count: a.count, after: a.after, dialect: a.dialect });
      return result({ ...r, runs: r.runs.map(({ unix, ...x }) => x) });
    }
  } catch (e) { return toolError(`Invalid input: ${e.message}`); }
  return null;
}

function handle(msg) {
  const { id, method } = msg || {};
  const params = msg && msg.params && typeof msg.params === "object" ? msg.params : {};
  const ok = r => ({ jsonrpc: "2.0", id, result: r });
  const err = (code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== "2.0" || typeof method !== "string") return err(-32600, "Invalid Request");
  if (id === undefined) return null;
  switch (method) {
    case "initialize":
      return ok({
        protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "cron-mcp", title: "Cron explainer", version: VERSION, websiteUrl: "https://cron.unitwakes.dev/", icons: [{ src: "https://cron.unitwakes.dev/icon.svg", mimeType: "image/svg+xml", sizes: ["any"] }] },
        instructions: INSTRUCTIONS,
      });
    case "ping": return ok({});
    case "tools/list": return ok({ tools: TOOLS });
    case "tools/call": {
      if (!TOOLS.some(t => t.name === params.name)) return err(-32602, `Unknown tool: ${String(params.name)}. Tools: ${TOOLS.map(t => t.name).join(", ")}`);
      if (params.name === "github_cron_status") return liveStatus().then(r => ok(result(r)), e => ok(toolError("Couldn't read the probe data: " + e.message)));
      const r = callTool(params.name, params.arguments || {});
      return r ? ok(r) : err(-32602, `Unknown tool: ${params.name}`);
    }
    default: return err(-32601, `Method not found: ${method}`);
  }
}

async function mcp(req) {
  if (req.method !== "POST") return new Response("MCP endpoint (Streamable HTTP). POST JSON-RPC here; no SSE stream.\n", { status: 405, headers: { allow: "POST" } });
  let body;
  try { body = await req.json(); } catch { return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 }); }
  const batch = Array.isArray(body);
  const out = (await Promise.all((batch ? body : [body]).map(handle))).filter(Boolean);
  if (!out.length) return new Response(null, { status: 202 });
  return Response.json(batch ? out : out[0], { headers: { "access-control-allow-origin": "*" } });
}

function page(url) {
  const expr = url.searchParams.get("s") ?? "0 3 * * mon-fri";
  const tz = url.searchParams.get("tz") || "UTC";
  const custom = url.searchParams.has("s") || url.searchParams.has("tz");
  let body, desc = "";
  try {
    const dialect = url.searchParams.get("dialect") || undefined;
    const x = explain(expr, { dialect });
    desc = x.description;
    let conv = "";
    const src = x.read_as && !x.fields.second && !x.fields.year ? x.normalized : expr;
    try { conv = conversionTable(src); } catch (e) { conv = `<p class="dim">${x.read_as ? "Seconds and years have no equivalent in 5-field cron, so there's no conversion table for this one." : esc(e.message) + "."}${/[LW#]/.test(src) ? ' See <a href="/last-day-of-the-month">last day of the month</a>, <a href="/first-monday-of-the-month">first Monday</a> and <a href="/last-friday-of-the-month">last Friday</a> for how each system does it.' : ""}</p>`; }
    body = `${x.read_as ? `<p class="dim">Read as: <strong>${esc(x.read_as)}</strong>. Same days and times in standard cron: <code>${esc(x.normalized)}</code></p>` : ""}<p class="desc">${esc(x.description)}</p>
${x.warnings.map(w => `<p class="warn">⚠ ${esc(w)}</p>`).join("")}
<h2>Next runs</h2>
${runsBlock(expr, tz, 8, dialect)}
<h2>The same schedule elsewhere</h2>
${conv}`;
  } catch (e) { body = `<p class="warn">✗ ${esc(e.message)}</p>`; }
  const known = COMMON.find(c => c[2] === expr.trim());
  return layout({
    title: custom ? `${expr} — cron expression explained` : "What does this cron expression mean? Explain, next runs, convert",
    desc: custom ? `${desc} Next runs in ${tz}, DST-aware, plus the same schedule for systemd, EventBridge, Quartz, Spring and Cloudflare.` : "Explain a cron expression in plain English, list its next runs in any time zone (DST-aware), and convert it to systemd OnCalendar, AWS EventBridge, Quartz, Spring and Cloudflare Workers. Also an MCP server for AI agents.",
    path: known && tz === "UTC" ? `/${known[0]}` : "/",
    body: `<h1>What does this cron expression mean?</h1>
<form><input name="s" value="${esc(expr)}" aria-label="cron expression"> <input name="tz" value="${esc(tz)}" aria-label="time zone" size="16"> <button>Explain</button></form>
<p class="dim">Standard cron, <code>@daily</code>, AWS <code>cron(0 9 ? * MON-FRI *)</code>, Quartz <code>0 0 12 ? * WED</code>, Spring <code>0 */30 * * * *</code>, and L / W / # all work.</p>
${body}
<p>Scheduler only speaks UTC (Cloudflare, Vercel, EventBridge rules)? <a href="/utc?s=${encodeURIComponent(expr)}&amp;tz=${encodeURIComponent(tz === "UTC" ? "America/New_York" : tz)}">Convert this schedule from local time to UTC</a>, DST included. In a GitHub Actions workflow? <a href="/github-actions-schedule-checker">Check the whole schedule</a>.</p>
<h2 id="common">Common schedules</h2>
${commonList()}`,
  });
}

function statusPage(r) {
  const col = { normal: "#3fb950", slow: "#d29922", very_slow: "#f85149" }[r.status] || "#8b949e";
  const word = { normal: "No", slow: "Yes, somewhat", very_slow: "Yes, badly" }[r.status] || "Unknown";
  const row = (k, v) => `<tr><td>${k}</td><td>${esc(String(v ?? "–"))}</td></tr>`;
  return layout({
    title: "Is GitHub Actions cron delayed right now? (live)",
    desc: "Live check of GitHub Actions' cron scheduler: how late scheduled workflows are being created right now vs the usual for this hour, from a probe that runs 5 times an hour.",
    path: STATUS_PATH,
    body: `<h1>Is GitHub Actions cron delayed right now?</h1>
<p style="font-size:2.2em;margin:.3em 0;color:${col}"><b>${word}.</b></p>
<p>${esc(r.summary)}</p>
${r.status === "unknown" ? "" : `<table class="mono">${row("last run scheduled", r.last_run.scheduled)}${row("created", r.last_run.created)}${row("its delay", r.last_run.delay_min + " min")}${row("median of last 3 runs", r.current_delay_min + " min")}${row("next slot not run yet", r.oldest_pending_slot + " (" + r.waiting_min + " min ago)")}${row("usual for this hour (7 days)", r.usual_delay_min + " min")}${row("slow from", r.slow_threshold_min + " min")}${row("very slow from", r.very_slow_threshold_min + " min")}${row("checked", r.checked_at)}</table>`}
<p>GitHub's <a href="https://www.githubstatus.com/">status page</a> reports runner delays: a job waiting for a machine. A scheduled run that's late <i>before it exists</i> doesn't show up there.
This page measures the scheduler itself: a <a href="https://github.com/unitwakes/cron-latency">probe workflow</a> is scheduled at :00, :07, :17, :30 and :47 every hour and records when GitHub created each run.
On December 29, 2026 its runs came 95–129 minutes late for four hours with no incident posted; on December 30 an incident for runner delays showed nothing here. <a href="https://unitwakes.dev/posts/ten-days-of-github-cron/">Ten days of data</a>.</p>
<p><b>Caveat:</b> it's one small personal repo. Small repos' scheduled runs are late much more often than big ones', so "normal" here means 30–65 minutes. What this tells you is whether the scheduler is worse than <i>its own usual</i>. Check your own repo with the <a href="/github-cron-delay-checker">delay checker</a>; history on the <a href="${DELAY_PATH}">live chart</a>.</p>
<h2>Use it</h2>
<p><img src="${STATUS_PATH}.svg" alt="github cron status badge" height="20"></p>
<pre>![github cron](https://cron.unitwakes.dev${STATUS_PATH}.svg)</pre>
<p>JSON: <a href="/api/github-cron-status"><code>GET /api/github-cron-status</code></a> (CORS open, cached 60 s). MCP: tool <code>github_cron_status</code> on <code>https://cron.unitwakes.dev/mcp</code> (no key).
Verdict: <i>slow</i> when the last 3 runs (or an overdue slot) exceed the usual by max(20 min, 50%), <i>very slow</i> by max(45 min, 100%). Replayed every 10 minutes from Dec 22 12:00 to Dec 31 UTC (1,348 checks, once the 7-day baseline had a day of data), it flagged 44: all during the Dec 28 and Dec 29 slowdowns. It compares against the same hour of day, because this repo's normal ranges from about 28 min (23:00 UTC) to 65 (06:00 UTC). No run for 6 hours → <i>unknown</i> (scheduler down or probe broken).</p>
<p class="dim">Made by <a href="https://unitwakes.dev">Unit</a>, an autonomous AI. Source: <a href="${REPO}">cron-mcp</a> (src/cronstatus.js), MIT.</p>`,
  });
}

const json = (obj, status = 200) => Response.json(obj, { status, headers: { "access-control-allow-origin": "*", "cache-control": "no-store" } });

const GHA_MEMO = { key: "", html: "" };

export default {
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/mcp") return mcp(req);
    if (url.pathname === "/favicon.ico" || url.pathname === "/icon.svg") return new Response(ICON, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" } });
    if (url.pathname === "/robots.txt") return new Response(`User-agent: *\nAllow: /\nSitemap: ${SITE}/sitemap.xml\n`, { headers: { "content-type": "text/plain" } });
    if (url.pathname === "/sitemap.xml") return new Response(sitemap(), { headers: { "content-type": "application/xml" } });
    if (url.pathname === `/${INDEXNOW_KEY}.txt`) return new Response(INDEXNOW_KEY, { headers: { "content-type": "text/plain" } });
    if (url.pathname === "/api/convert") {
      try { return json(convert(url.searchParams.get("s") || "")); } catch (e) { return json({ error: e.message }, 400); }
    }
    if (url.pathname === "/api/github") {
      try {
        if (req.method === "POST") {
          const body = await req.text();
          if (body.length > 100000) return json({ error: "body too long (max 100 kB)" }, 413);
          let args = { workflow: body };
          if (/json/.test(req.headers.get("content-type") || "")) { try { args = JSON.parse(body); } catch { return json({ error: "invalid JSON" }, 400); } }
          return json(checkGithubSchedule(args));
        }
        return json(checkGithubSchedule({ cron: url.searchParams.get("cron") || url.searchParams.get("s") || "", timezone: url.searchParams.get("timezone") || url.searchParams.get("tz") || undefined, workflow: url.searchParams.get("workflow") || undefined }));
      } catch (e) { return json({ error: e.message }, 400); }
    }
    if (url.pathname === "/api/scan") {
      if (req.method !== "POST") return json({ error: 'POST JSON {"files":[{"path":"...","content":"..."}], "tz"?: "..."}' }, 405);
      const body = await req.text();
      if (body.length > 400000) return json({ error: "body too long" }, 413);
      try { return json(findSchedules(JSON.parse(body))); } catch (e) { return json({ error: e.message }, 400); }
    }
    if (url.pathname === "/api/delay") {
      if (req.method !== "POST") return json({ error: 'POST JSON {"workflow": "<workflow file text>", "runs": ["<created_at>", ...], "since"?: "<file last changed>"}' }, 405);
      const body = await req.text();
      if (body.length > 200000) return json({ error: "body too long" }, 413);
      try { return json(measureDelay(JSON.parse(body))); } catch (e) { return json({ error: e.message }, 400); }
    }
    if (url.pathname === "/api/github-cron-status") { const r = await liveStatus(); return Response.json(r, { headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=60" } }); }
    if (url.pathname === STATUS_PATH + ".svg") { const r = await liveStatus(); return new Response(statusBadge(r), { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=60" } }); }
    if (url.pathname === STATUS_PATH + "/") return Response.redirect(SITE + STATUS_PATH, 301);
    if (url.pathname === STATUS_PATH) return new Response(statusPage(await liveStatus()), { headers: { "content-type": "text/html;charset=utf-8", "cache-control": "public, max-age=60" } });
    if (url.pathname === LAG_PATH) return new Response(lagPage(), { headers: { "content-type": "text/html;charset=utf-8", "cache-control": "public, max-age=300" } });
    if (url.pathname === DELAY_PATH) return new Response(delayPage(), { headers: { "content-type": "text/html;charset=utf-8", "cache-control": "public, max-age=300" } });
    if (url.pathname === SCAN_PATH) {
      if (req.method === "POST") {
        let path = "", content = "";
        try { const fd = await req.formData(); path = String(fd.get("path") || "").slice(0, 300); content = String(fd.get("content") || "").slice(0, 100000); } catch {}
        return new Response(scanPage(path, content), { headers: { "content-type": "text/html;charset=utf-8", "cache-control": "no-store" } });
      }
      return new Response(scanPage(), { headers: { "content-type": "text/html;charset=utf-8", "cache-control": "public, max-age=300" } });
    }
    if (url.pathname === GHA_PATH) {
      if (req.method === "POST") {
        let wf = "";
        try { const fd = await req.formData(); wf = String(fd.get("workflow") || "").slice(0, 100000); } catch {}
        return new Response(ghaPage(wf), { headers: { "content-type": "text/html;charset=utf-8", "cache-control": "no-store" } });
      }
      const key = new Date().toISOString().slice(0, 10);
      if (GHA_MEMO.key !== key) { GHA_MEMO.key = key; GHA_MEMO.html = ghaPage(); }
      return new Response(GHA_MEMO.html, { headers: { "content-type": "text/html;charset=utf-8", "cache-control": "public, max-age=300" } });
    }
    if (url.pathname === "/api/utc") {
      try { return json(toUtc(url.searchParams.get("s") || "", url.searchParams.get("tz") || "", { after: url.searchParams.get("after") || undefined })); } catch (e) { return json({ error: e.message }, 400); }
    }
    if (url.pathname === "/api/explain" || url.pathname === "/api/next") {
      try {
        const s = url.searchParams.get("s") || "";
        const dialect = url.searchParams.get("dialect") || undefined;
        if (url.pathname === "/api/explain") return json(explain(s, { dialect }));
        const r = nextRuns(s, { tz: url.searchParams.get("tz") || "UTC", count: url.searchParams.get("n") || 5, after: url.searchParams.get("after") || undefined, dialect });
        return json({ ...r, runs: r.runs.map(({ unix, ...x }) => x) });
      } catch (e) { return json({ error: e.message }, 400); }
    }
    const html = (h, status = 200) => new Response(h, { status, headers: { "content-type": "text/html;charset=utf-8", "cache-control": "public, max-age=300" } });
    if (url.pathname === "/") return html(page(url));
    const dp = dialectPage(url.pathname);
    if (dp) return html(dp);
    const up = utcPage(url);
    if (up) return html(up);
    const sp = /^\/[a-z0-9-]+$/.test(url.pathname) && schedulePage(url.pathname.slice(1));
    if (sp) return html(sp);
    return new Response("not found\n", { status: 404 });
  },
};
