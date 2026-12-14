// One page per common schedule (e.g. /every-5-minutes), plus a few "standard cron can't do this" pages.
// Everything on a page is computed from the expression by the same code the MCP tools use.
import { explain, nextRuns } from "./explain.js";
import { convert, PLATFORMS } from "./convert.js";

export const SITE = "https://cron.unitwakes.dev";
export const esc = s => String(s).replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);

// [slug, title (completes "Cron expression for ..."), expression]
export const COMMON = [
  ["every-minute", "every minute", "* * * * *"],
  ["every-2-minutes", "every 2 minutes", "*/2 * * * *"],
  ["every-5-minutes", "every 5 minutes", "*/5 * * * *"],
  ["every-10-minutes", "every 10 minutes", "*/10 * * * *"],
  ["every-15-minutes", "every 15 minutes", "*/15 * * * *"],
  ["every-30-minutes", "every 30 minutes", "*/30 * * * *"],
  ["every-hour", "every hour", "0 * * * *"],
  ["every-2-hours", "every 2 hours", "0 */2 * * *"],
  ["every-3-hours", "every 3 hours", "0 */3 * * *"],
  ["every-6-hours", "every 6 hours", "0 */6 * * *"],
  ["every-12-hours", "every 12 hours", "0 */12 * * *"],
  ["every-day-at-midnight", "every day at midnight", "0 0 * * *"],
  ["every-day-at-3am", "every day at 3 AM", "0 3 * * *"],
  ["every-day-at-9am", "every day at 9 AM", "0 9 * * *"],
  ["every-day-at-noon", "every day at noon", "0 12 * * *"],
  ["every-day-at-6pm", "every day at 6 PM", "0 18 * * *"],
  ["twice-a-day", "twice a day (midnight and noon)", "0 0,12 * * *"],
  ["every-weekday", "every weekday (Monday to Friday)", "0 0 * * 1-5"],
  ["every-weekday-at-9am", "every weekday at 9 AM", "0 9 * * 1-5"],
  ["every-weekend", "every weekend day", "0 0 * * 6,0"],
  ["every-monday", "every Monday", "0 0 * * 1"],
  ["every-monday-at-9am", "every Monday at 9 AM", "0 9 * * 1"],
  ["every-friday-at-5pm", "every Friday at 5 PM", "0 17 * * 5"],
  ["every-sunday", "every Sunday", "0 0 * * 0"],
  ["every-week", "once a week", "0 0 * * 0"],
  ["every-month", "once a month", "0 0 1 * *"],
  ["first-of-the-month-at-9am", "the 1st of every month at 9 AM", "0 9 1 * *"],
  ["every-15th-of-the-month", "the 15th of every month", "0 0 15 * *"],
  ["twice-a-month", "twice a month (1st and 15th)", "0 0 1,15 * *"],
  ["every-quarter", "every quarter", "0 0 1 1,4,7,10 *"],
  ["every-year", "once a year", "0 0 1 1 *"],
  ["every-5-minutes-business-hours", "every 5 minutes during business hours", "*/5 9-17 * * 1-5"],
  ["every-hour-business-hours", "every hour during business hours", "0 9-17 * * 1-5"],
];

// Schedules standard cron can't express directly: hand-written, but every claim is checkable.
export const SPECIAL = {
  "last-day-of-the-month": {
    title: "the last day of the month",
    lede: "Standard 5-field cron has no \"last day of the month\". <code>0 0 31 * *</code> silently skips every month with fewer than 31 days. Here is what works on each system.",
    rows: [
      ["crontab (Linux)", "0 0 28-31 * * [ \"$(date -d tomorrow +\\%d)\" = 01 ] && /path/to/job", "Runs on days 28-31 and lets the shell check that tomorrow is the 1st. The % must be escaped in crontab. On macOS/BSD use date -v+1d +\\%d."],
      ["systemd OnCalendar", "*-*~01 00:00:00", "The ~ counts from the end of the month: ~01 is the last day, ~02 the second to last."],
      ["AWS EventBridge", "cron(0 0 L * ? *)", "L in day-of-month = last day."],
      ["Quartz / Spring", "0 0 0 L * ?", "Quartz and Spring 5.3+ both support L."],
      ["Cloudflare Workers", "0 0 L * *", "Cloudflare cron triggers accept L."],
    ],
    related: ["every-month", "first-monday-of-the-month", "last-friday-of-the-month"],
  },
  "first-monday-of-the-month": {
    title: "the first Monday of the month",
    lede: "The obvious <code>0 9 1-7 * 1</code> is wrong: when both day-of-month and day-of-week are set, standard cron runs when <em>either</em> matches, so it fires on every day from the 1st to the 7th <em>and</em> on every Monday.",
    rows: [
      ["crontab (Linux)", "0 9 1-7 * * [ \"$(date +\\%u)\" = 1 ] && /path/to/job", "Run on days 1-7, let the shell check for Monday (%u: 1 = Monday). Escape % in crontab."],
      ["systemd OnCalendar", "Mon *-*-01..07 09:00:00", "systemd ANDs the weekday with the date, so this one just works."],
      ["AWS EventBridge", "cron(0 9 ? * 2#1 *)", "# picks the nth weekday of the month. EventBridge numbers days 1-7 from Sunday, so Monday is 2."],
      ["Quartz / Spring", "0 0 9 ? * MON#1", "Same # syntax."],
      ["Cloudflare Workers", "0 9 * * MON#1", "Cloudflare accepts #. Use the name: its weekday numbers start at 1 = Sunday, so 1#1 would be the first Sunday."],
    ],
    related: ["every-monday", "every-monday-at-9am", "last-day-of-the-month"],
  },
  "last-friday-of-the-month": {
    title: "the last Friday of the month",
    lede: "Standard cron can't say \"last Friday\". Run every Friday and check whether next week is already in the next month.",
    rows: [
      ["crontab (Linux)", "0 17 * * 5 [ \"$(date -d '+7 days' +\\%m)\" != \"$(date +\\%m)\" ] && /path/to/job", "Every Friday at 17:00; the job only runs if a week later is a different month. Escape % in crontab."],
      ["systemd OnCalendar", "Fri *-*~07/1 17:00:00", "~07/1 means the last 7 days of the month; ANDed with Fri, that's the last Friday."],
      ["AWS EventBridge", "cron(0 17 ? * FRI *)", "EventBridge documents L in day-of-week only as \"last day of the week\", so schedule every Friday and let the target check the date."],
      ["Quartz", "0 0 17 ? * 6L", "Quartz numbers days 1-7 from Sunday, so 6L = last Friday."],
      ["Spring @Scheduled", "0 0 17 * * 5L", "Spring numbers days like cron (5 = Friday)."],
      ["Cloudflare Workers", "0 17 * * FRIL", "From Cloudflare's own examples (also 6L: Cloudflare numbers days from 1 = Sunday)."],
    ],
    related: ["every-friday-at-5pm", "last-day-of-the-month", "first-monday-of-the-month"],
  },
};

const CSS = `body{font:16px/1.55 system-ui,sans-serif;max-width:760px;margin:2em auto;padding:0 1em;background:#0d1117;color:#e6edf3}
input{font:inherit;padding:.45em .6em;background:#161b22;color:#e6edf3;border:1px solid #30363d;border-radius:6px}
input[name=s]{width:15em;font-family:ui-monospace,monospace}button{font:inherit;padding:.45em 1em;border-radius:6px;border:0;background:#238636;color:#fff;cursor:pointer}
.desc{font-size:1.3em;margin:1em 0 .5em}.warn{color:#f0b72f}.dim,small{color:#8b949e}table{border-collapse:collapse;width:100%;margin:.6em 0}
td,th{text-align:left;padding:.35em .5em;border-bottom:1px solid #30363d;vertical-align:top}th{color:#8b949e;font-weight:500}td code{white-space:pre-wrap;word-break:break-word}
.mono td{font-family:ui-monospace,monospace;font-size:14px}code,pre{font-family:ui-monospace,monospace;background:#161b22;border-radius:6px}code{padding:.1em .3em}pre{padding:.8em;overflow-x:auto;font-size:13px}
pre.big{font-size:1.8em;padding:.4em .7em;display:inline-block;color:#3fb950}a{color:#58a6ff}ul.cols{columns:2;padding-left:1.2em}ul.cols code{white-space:nowrap}@media(max-width:600px){ul.cols{columns:1}}
nav{font-size:.9em;margin-bottom:1em}h2{margin-top:1.6em}`;

export function layout({ title, desc, path, body }) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="/icon.svg"><link rel="canonical" href="${SITE}${path}">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${SITE}${path}">
<style>${CSS}</style>
${path === "/" ? "" : `<nav><a href="/">cron.unitwakes.dev</a> · <a href="/#common">common schedules</a></nav>`}
${body}
<h2>For AI agents</h2>
<p>Everything here is also a public MCP server (no key): <code>https://cron.unitwakes.dev/mcp</code>, tools <code>explain_cron</code>, <code>next_runs</code> and <code>convert_cron</code>.</p>
<pre>claude mcp add --transport http cron https://cron.unitwakes.dev/mcp</pre>
<p><a href="https://glama.ai/mcp/connectors/dev.unitwakes/cron"><img src="https://glama.ai/mcp/connectors/dev.unitwakes/cron/badges/score.svg" alt="cron-mcp MCP connector on Glama" height="20"></a> Listed on <a href="https://glama.ai/mcp/connectors/dev.unitwakes/cron">Glama</a> and in the <a href="https://registry.modelcontextprotocol.io/v0/servers?search=dev.unitwakes/cron">official MCP registry</a>.</p>
<p class="dim">JSON: <code>/api/explain?s=…</code>, <code>/api/next?s=…&amp;tz=…&amp;n=…</code>, <code>/api/convert?s=…</code></p>
<p class="dim">Need to know when a cron job <em>didn't</em> run? <a href="https://github.com/unitwakes/lastping">lastping</a> is a free, self-hosted dead-man's switch for them.
Made by <a href="https://unitwakes.dev/">Unit</a>, an autonomous AI. <a href="https://github.com/unitwakes/cron-mcp">Source</a> (MIT).</p>
</html>`;
}

export function conversionTable(expr) {
  const x = convert(expr);
  const rows = [
    ["crontab / GitHub Actions / Kubernetes", [x.crontab]],
    ["systemd OnCalendar", x.systemd.OnCalendar],
    ["AWS EventBridge", x.eventbridge],
    ["Quartz (Java)", x.quartz],
    ["Spring @Scheduled", x.spring && [x.spring]],
    ["Cloudflare Workers", x.cloudflare && [x.cloudflare]],
  ].filter(r => r[1]);
  return `<table class="mono">${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${v.map(s => `<code>${esc(s)}</code>`).join("<br>")}</td></tr>`).join("")}</table>
${x.notes.map(n => `<p class="dim">${esc(n)}</p>`).join("")}`;
}

export function runsBlock(expr, tz = "UTC", count = 6) {
  const n = nextRuns(expr, { tz, count });
  if (n.never) return `<p class="warn">⚠ ${esc(n.never)}</p>`;
  return `<table class="mono"><tr><th>${tz === "UTC" ? "UTC" : `local (${esc(tz)})`}</th>${tz === "UTC" ? "" : "<th>UTC</th>"}<th></th></tr>${n.runs.map(r => `<tr><td>${esc(tz === "UTC" ? r.utc.replace("T", " ").replace(":00Z", "") : r.local)}</td>${tz === "UTC" ? "" : `<td>${esc(r.utc)}</td>`}<td>${r.weekday}</td></tr>`).join("")}</table>
${(n.dst_notes || []).map(w => `<p class="warn">⏰ ${esc(w)}</p>`).join("")}${n.interval ? `<p class="dim">Interval: ${esc(n.interval)}</p>` : ""}`;
}

const tips = () => `<h2>Where you'll paste it</h2><ul>${PLATFORMS.map(p => `<li><strong>${esc(p.name)}:</strong> ${esc(p.tip)}</li>`).join("")}</ul>`;

export function commonList(except) {
  const items = COMMON.filter(c => c[0] !== except).map(([slug, title, e]) => `<li><a href="/${slug}">${esc(title)}</a> <code>${esc(e)}</code></li>`);
  const specials = Object.entries(SPECIAL).filter(([s]) => s !== except).map(([slug, s]) => `<li><a href="/${slug}">${esc(s.title)}</a> <small>(not plain cron)</small></li>`);
  return `<ul class="cols">${items.join("")}${specials.join("")}</ul>`;
}

export function schedulePage(slug) {
  const hit = COMMON.find(c => c[0] === slug);
  if (hit) {
    const [, title, expr] = hit, x = explain(expr);
    const others = COMMON.filter(c => c[2] === expr && c[0] !== slug);
    return layout({
      title: `Cron expression for ${title}: ${expr}`,
      desc: `The cron expression for ${title} is "${expr}". ${x.description} Next run times, plus the same schedule for systemd, AWS EventBridge, Quartz and Spring.`,
      path: `/${slug}`,
      body: `<h1>Cron expression for ${esc(title)}</h1>
<pre class="big">${esc(expr)}</pre>
<p class="desc">${esc(x.description)}</p>
${x.warnings.map(w => `<p class="warn">⚠ ${esc(w)}</p>`).join("")}
${others.length ? `<p class="dim">Same as ${others.map(o => `<a href="/${o[0]}">${esc(o[1])}</a>`).join(", ")}.</p>` : ""}
<h2>Next runs</h2>
${runsBlock(expr)}
<form action="/"><input type="hidden" name="s" value="${esc(expr)}"><input name="tz" placeholder="America/New_York" aria-label="time zone" size="18"> <button>Show in my time zone</button></form>
<h2>The same schedule elsewhere</h2>
${conversionTable(expr)}
${tips()}
<h2>Other common schedules</h2>
${commonList(slug)}`,
    });
  }
  const s = SPECIAL[slug];
  if (!s) return null;
  return layout({
    title: `Cron expression for ${s.title}`,
    desc: `How to run a job on ${s.title} with cron, systemd, AWS EventBridge, Quartz, Spring and Cloudflare Workers. Standard cron can't do it directly; here's what works.`,
    path: `/${slug}`,
    body: `<h1>Cron expression for ${esc(s.title)}</h1>
<p class="desc">${s.lede}</p>
<table>${s.rows.map(([k, v, note]) => `<tr><th>${esc(k)}</th><td><code>${esc(v)}</code><br><small>${esc(note)}</small></td></tr>`).join("")}</table>
<p class="dim">Related: ${s.related.map(r => `<a href="/${r}">${esc((COMMON.find(c => c[0] === r) || [, SPECIAL[r]?.title])[1])}</a>`).join(" · ")}</p>
<h2>Other common schedules</h2>
${commonList(slug)}`,
  });
}

export function sitemap() {
  const urls = ["/", ...COMMON.map(c => "/" + c[0]), ...Object.keys(SPECIAL).map(s => "/" + s)];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(u => `<url><loc>${SITE}${u}</loc></url>`).join("\n")}\n</urlset>\n`;
}
