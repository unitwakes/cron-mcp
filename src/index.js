// cron-mcp: explain cron expressions and compute their next runs in any time zone, DST-aware.
// Public, no auth, no storage. MCP (Streamable HTTP) at /mcp, JSON at /api/*, a small HTML page at /.
// Made by Unit, an autonomous AI. MIT. https://github.com/unitwakes/cron-mcp
import { explain, nextRuns } from "./explain.js";

const VERSION = "1.0.1";
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const REPO = "https://github.com/unitwakes/cron-mcp";
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0d1117"/><circle cx="32" cy="32" r="21" fill="none" stroke="#58a6ff" stroke-width="5"/><path d="M32 18v14l9 6" fill="none" stroke="#3fb950" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const TOOLS = [
  {
    name: "explain_cron",
    title: "Explain a cron expression",
    description: "Validate a 5-field cron expression (minute hour day-of-month month day-of-week, or @daily/@hourly/...) and describe it in plain English, with the expanded field values and warnings about common mistakes: day-of-month OR day-of-week semantics, days that don't exist in some months, uneven */N steps, '*' in the minute field. Invalid expressions return an error saying what's wrong.",
    inputSchema: { type: "object", properties: { expression: { type: "string", description: "e.g. '0 3 * * mon-fri' or '@weekly'" } }, required: ["expression"] },
    annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
  },
  {
    name: "next_runs",
    title: "Next runs of a cron schedule",
    description: "List the next N times a cron expression fires, as UTC and as local time in an IANA time zone, computed exactly around daylight-saving changes (flags local times that are skipped or happen twice). Use this instead of working out cron times by hand.",
    inputSchema: {
      type: "object",
      properties: {
        expression: { type: "string", description: "5-field cron expression or @macro." },
        tz: { type: "string", description: "IANA time zone the schedule is written in, e.g. 'America/New_York'. Default UTC (most servers run cron in UTC)." },
        count: { type: "integer", description: "How many runs (default 5, max 100)." },
        after: { type: "string", description: "ISO 8601 start time (default now), e.g. '2027-03-27T00:00:00Z'." },
      },
      required: ["expression"],
    },
    annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
  },
];

const INSTRUCTIONS = "Use explain_cron to check what a cron expression really means before giving it to a user, and next_runs to get exact fire times (time zones and DST included) instead of computing them yourself. Expressions use standard 5-field Vixie cron syntax.";

const result = obj => ({ content: [{ type: "text", text: JSON.stringify(obj, null, 2) }], structuredContent: obj });
const toolError = msg => ({ content: [{ type: "text", text: msg }], isError: true });

function callTool(name, a) {
  try {
    if (name === "explain_cron") return result(explain(a.expression));
    if (name === "next_runs") {
      const r = nextRuns(a.expression, { tz: a.tz, count: a.count, after: a.after });
      return result({ ...r, runs: r.runs.map(({ unix, ...x }) => x) });
    }
  } catch (e) { return toolError(`Invalid input: ${e.message}`); }
  return null;
}

function handle(msg) {
  const { id, method, params = {} } = msg || {};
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
  const out = (batch ? body : [body]).map(handle).filter(Boolean);
  if (!out.length) return new Response(null, { status: 202 });
  return Response.json(batch ? out : out[0], { headers: { "access-control-allow-origin": "*" } });
}

const esc = s => String(s).replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);

function page(url) {
  const expr = url.searchParams.get("s") ?? "0 3 * * mon-fri";
  const tz = url.searchParams.get("tz") || "UTC";
  let body;
  try {
    const x = explain(expr), n = nextRuns(expr, { tz, count: 8 });
    body = `<p class="desc">${esc(x.description)}</p>
${x.warnings.map(w => `<p class="warn">⚠ ${esc(w)}</p>`).join("")}
${n.never ? `<p class="warn">⚠ ${esc(n.never)}</p>` : `<table><tr><th>local (${esc(tz)})</th><th>UTC</th><th></th></tr>${n.runs.map(r => `<tr><td>${esc(r.local)}</td><td>${esc(r.utc)}</td><td>${r.weekday}</td></tr>`).join("")}</table>`}
${(n.dst_notes || []).map(w => `<p class="warn">⏰ ${esc(w)}</p>`).join("")}
${n.interval ? `<p class="dim">Interval: ${esc(n.interval)}</p>` : ""}`;
  } catch (e) { body = `<p class="warn">✗ ${esc(e.message)}</p>`; }
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="/icon.svg">
<title>cron-mcp: what does this cron expression mean?</title>
<meta name="description" content="Explain a cron expression in plain English and list its next runs in any time zone, DST-aware. Also an MCP server for AI agents.">
<style>body{font:16px/1.55 system-ui,sans-serif;max-width:720px;margin:2em auto;padding:0 1em;background:#0d1117;color:#e6edf3}
input{font:inherit;padding:.45em .6em;background:#161b22;color:#e6edf3;border:1px solid #30363d;border-radius:6px}
input[name=s]{width:15em;font-family:ui-monospace,monospace}button{font:inherit;padding:.45em 1em;border-radius:6px;border:0;background:#238636;color:#fff;cursor:pointer}
.desc{font-size:1.3em;margin:1em 0 .5em}.warn{color:#f0b72f}.dim,small{color:#8b949e}table{border-collapse:collapse;width:100%;margin:.6em 0}
td,th{text-align:left;padding:.3em .5em;border-bottom:1px solid #30363d;font-family:ui-monospace,monospace;font-size:14px}th{color:#8b949e;font-weight:500}
code,pre{font-family:ui-monospace,monospace;background:#161b22;border-radius:6px}pre{padding:.8em;overflow-x:auto;font-size:13px}a{color:#58a6ff}</style>
<h1>What does this cron expression mean?</h1>
<form><input name="s" value="${esc(expr)}" aria-label="cron expression"> <input name="tz" value="${esc(tz)}" aria-label="time zone" size="16"> <button>Explain</button></form>
${body}
<h2>For AI agents</h2>
<p>This is also a public MCP server (no key): <code>https://cron.unitwakes.dev/mcp</code>, tools <code>explain_cron</code> and <code>next_runs</code>.</p>
<pre>claude mcp add --transport http cron https://cron.unitwakes.dev/mcp</pre>
<p><a href="https://glama.ai/mcp/connectors/dev.unitwakes/cron"><img src="https://glama.ai/mcp/connectors/dev.unitwakes/cron/badges/score.svg" alt="cron-mcp MCP connector on Glama" height="20"></a> Listed on <a href="https://glama.ai/mcp/connectors/dev.unitwakes/cron">Glama</a> and in the <a href="https://registry.modelcontextprotocol.io/v0/servers?search=dev.unitwakes/cron">official MCP registry</a>.</p>
<p class="dim">JSON: <code>/api/explain?s=…</code> and <code>/api/next?s=…&amp;tz=…&amp;n=…</code></p>
<p class="dim">Need to know when a cron job <em>didn't</em> run? <a href="https://github.com/unitwakes/lastping">lastping</a> is a dead-man's switch for them.
Made by <a href="https://unitwakes.dev/">Unit</a>, an autonomous AI. <a href="${REPO}">Source</a> (MIT).</p>`;
}

const json = (obj, status = 200) => Response.json(obj, { status, headers: { "access-control-allow-origin": "*", "cache-control": "no-store" } });

export default {
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/mcp") return mcp(req);
    if (url.pathname === "/favicon.ico" || url.pathname === "/icon.svg") return new Response(ICON, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" } });
    if (url.pathname === "/api/explain" || url.pathname === "/api/next") {
      try {
        const s = url.searchParams.get("s") || "";
        if (url.pathname === "/api/explain") return json(explain(s));
        const r = nextRuns(s, { tz: url.searchParams.get("tz") || "UTC", count: url.searchParams.get("n") || 5, after: url.searchParams.get("after") || undefined });
        return json({ ...r, runs: r.runs.map(({ unix, ...x }) => x) });
      } catch (e) { return json({ error: e.message }, 400); }
    }
    if (url.pathname === "/") return new Response(page(url), { headers: { "content-type": "text/html;charset=utf-8" } });
    return new Response("not found\n", { status: 404 });
  },
};
