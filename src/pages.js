// One page per common schedule (e.g. /every-5-minutes), plus a few "standard cron can't do this" pages.
// Everything on a page is computed from the expression by the same code the MCP tools use.
import { explain, nextRuns } from "./explain.js";
import { convert, PLATFORMS } from "./convert.js";
import { toUtc } from "./utc.js";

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
  ["every-3-minutes", "every 3 minutes", "*/3 * * * *"],
  ["every-20-minutes", "every 20 minutes", "*/20 * * * *"],
  ["every-4-hours", "every 4 hours", "0 */4 * * *"],
  ["every-8-hours", "every 8 hours", "0 */8 * * *"],
  ["every-tuesday", "every Tuesday", "0 0 * * 2"],
  ["every-wednesday", "every Wednesday", "0 0 * * 3"],
  ["every-thursday", "every Thursday", "0 0 * * 4"],
  ["every-friday", "every Friday", "0 0 * * 5"],
  ["every-saturday", "every Saturday", "0 0 * * 6"],
  ["every-day-at-1am", "every day at 1 AM", "0 1 * * *"],
  ["every-day-at-2am", "every day at 2 AM", "0 2 * * *"],
  ["every-day-at-6am", "every day at 6 AM", "0 6 * * *"],
  ["every-day-at-8am", "every day at 8 AM", "0 8 * * *"],
  ["every-day-at-5pm", "every day at 5 PM", "0 17 * * *"],
  ["every-day-at-11pm", "every day at 11 PM", "0 23 * * *"],
  ["every-weekday-at-8am", "every weekday at 8 AM", "0 8 * * 1-5"],
  ["every-sunday-at-2am", "every Sunday at 2 AM", "0 2 * * 0"],
  ["every-6-months", "every 6 months", "0 0 1 1,7 *"],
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
      ["AWS EventBridge", "cron(0 17 ? * 6L *)", "EventBridge numbers days 1-7 from Sunday, so 6L = last Friday (AWS's own example uses it)."],
      ["Quartz", "0 0 17 ? * 6L", "Quartz numbers days 1-7 from Sunday, so 6L = last Friday."],
      ["Spring @Scheduled", "0 0 17 * * 5L", "Spring numbers days like cron (5 = Friday)."],
      ["Cloudflare Workers", "0 17 * * FRIL", "From Cloudflare's own examples (also 6L: Cloudflare numbers days from 1 = Sunday)."],
    ],
    related: ["every-friday-at-5pm", "last-day-of-the-month", "first-monday-of-the-month"],
  },
  "every-other-day": {
    title: "every other day",
    lede: "The usual answer, <code>0 0 */2 * *</code>, means \"days 1, 3, 5 … 31 of the month\", not every 48 hours. After the 31st it runs again on the 1st (two days in a row); after the 30th (or Feb 27 in a normal year) the gap is two days, after Feb 29 one. If you need a strict every-other-day rhythm, run daily and let the job decide.",
    rows: [
      ["crontab (Linux)", "0 0 * * * [ $(( $(date +\\%s) / 86400 \\% 2 )) -eq 0 ] && /path/to/job", "Days since 1970 (UTC), even ones only: a strict 48-hour rhythm across month ends. Use -eq 1 for the other half. Escape % in crontab."],
      ["crontab, if month ends don't matter", "0 0 */2 * *", "Odd days of the month. Fine for cleanup jobs; wrong for anything that must not run twice in a row."],
      ["systemd timer", "OnCalendar=*-*-* 00:00:00 + the same date check, or OnUnitActiveSec=2d", "OnCalendar=*-*-1/2 has the same month-end problem. OnUnitActiveSec=2d counts from the last activation instead, so it drifts by however late each run starts."],
      ["AWS EventBridge", "rate(2 days)", "A rate expression gives a true 48-hour interval, counted from when you create the rule."],
      ["Quartz", "0 0 0 1/2 * ?", "Same month-end restart as cron. For a strict interval use a SimpleTrigger with a 48-hour repeat instead of a CronTrigger."],
      ["Cloudflare Workers", "0 0 * * * + a check in scheduled()", "Run daily; in the handler, skip unless Math.floor(event.scheduledTime / 86400000) % 2 === 0."],
    ],
    related: ["every-day-at-midnight", "every-7-days", "every-other-week"],
  },
  "every-other-week": {
    title: "every other week (every 2 weeks)",
    lede: "No cron dialect can count weeks. <code>0 9 * * */2</code> means Sunday, Tuesday, Thursday and Saturday; <code>0 9 1-7,15-21 * 1</code> fires on every day 1–7 and 15–21 <em>plus</em> every Monday (day-of-month and day-of-week are ORed). Run weekly and let the job check week parity.",
    rows: [
      ["crontab (Linux)", "0 9 * * 1 [ $(( $(date +\\%s) / 604800 \\% 2 )) -eq 0 ] && /path/to/job", "Weeks since 1970 (which started on a Thursday, but the parity is still a strict 14-day rhythm). Use -eq 1 for the other week. Avoid date +%V: ISO years with 53 weeks break the pattern."],
      ["systemd timer", "OnCalendar=Mon *-*-* 09:00:00 + the same check", "systemd has no week step either."],
      ["AWS EventBridge", "rate(14 days)", "True 14-day interval from rule creation (time of day = when you created it)."],
      ["Quartz", "CalendarIntervalTrigger, interval 2 WEEK", "Quartz's cron can't; its calendar interval trigger can."],
      ["GitHub Actions / Cloudflare Workers", "weekly cron + a parity check in the first step / in scheduled()", "Math.floor(Date.now() / 604800000) % 2 === 0"],
    ],
    related: ["every-monday", "every-week", "every-other-day"],
  },
  "every-7-days": {
    title: "every 7 days",
    lede: "<code>0 0 */7 * *</code> is not every 7 days: it fires on days 1, 8, 15, 22 and 29, so from the 29th to the 1st is only 1–3 days (or, in February, 7). For a real 7-day cycle, pick a weekday.",
    rows: [
      ["crontab (Linux)", "0 0 * * 0", "Every Sunday at midnight: exactly 7 days apart, always. Pick any weekday 0–6."],
      ["systemd OnCalendar", "Sun *-*-* 00:00:00", "Or OnUnitActiveSec=7d for \"7 days after the last run\"."],
      ["AWS EventBridge", "cron(0 0 ? * SUN *) or rate(7 days)", "EventBridge needs ? in day-of-month when day-of-week is set."],
      ["Quartz / Spring", "0 0 0 ? * SUN / 0 0 0 * * SUN", ""],
      ["Cloudflare Workers", "0 0 * * SUN", "Use the name: Cloudflare numbers weekdays 1–7 from Sunday."],
    ],
    related: ["every-week", "every-sunday", "every-other-week"],
  },
  "every-90-minutes": {
    title: "every 90 minutes",
    lede: "A step can't cross the hour, so <code>*/90</code> is invalid. But 90 minutes divides a day evenly (16 runs), so two lines cover it exactly: on the hour every 3 hours from 00:00, and at :30 every 3 hours from 01:30.",
    rows: [
      ["crontab (Linux)", "0 0-21/3 * * * /path/to/job\n30 1-22/3 * * * /path/to/job", "00:00, 01:30, 03:00, 04:30 … 21:00, 22:30, then 00:00 again: always 90 minutes apart."],
      ["systemd OnCalendar", "OnCalendar=*-*-* 00/3:00:00\nOnCalendar=*-*-* 01/3:30:00", "One timer can have several OnCalendar lines."],
      ["AWS EventBridge", "rate(90 minutes)", "Or two cron rules with the lines above."],
      ["GitHub Actions", "- cron: '0 0-21/3 * * *'\n- cron: '30 1-22/3 * * *'", "A schedule takes a list of cron lines."],
      ["Cloudflare Workers", "crons = [\"0 0-21/3 * * *\", \"30 1-22/3 * * *\"]", ""],
    ],
    lines: ["0 0-21/3 * * *", "30 1-22/3 * * *"], gap: 90,
    related: ["every-hour", "every-2-hours", "every-45-minutes"],
  },
  "every-45-minutes": {
    title: "every 45 minutes",
    lede: "<code>*/45 * * * *</code> runs at :00 and :45, so the gap alternates 45 and 15 minutes. A true 45-minute rhythm repeats every 3 hours (00:00, 00:45, 01:30, 02:15, 03:00), so it takes three lines.",
    rows: [
      ["crontab (Linux)", "0,45 */3 * * * /path/to/job\n30 1-22/3 * * * /path/to/job\n15 2-23/3 * * * /path/to/job", "32 runs a day, every gap exactly 45 minutes, including across midnight."],
      ["systemd OnCalendar", "OnCalendar=*-*-* 00/3:00,45:00\nOnCalendar=*-*-* 01/3:30:00\nOnCalendar=*-*-* 02/3:15:00", ""],
      ["AWS EventBridge", "rate(45 minutes)", ""],
      ["GitHub Actions", "- cron: '0,45 */3 * * *'\n- cron: '30 1-22/3 * * *'\n- cron: '15 2-23/3 * * *'", "GitHub may delay scheduled runs at busy times, so real gaps vary anyway."],
      ["Cloudflare Workers", "crons = [\"0,45 */3 * * *\", \"30 1-22/3 * * *\", \"15 2-23/3 * * *\"]", "Uses 3 of the 5 cron triggers the Workers Free plan allows per account."],
    ],
    lines: ["0,45 */3 * * *", "30 1-22/3 * * *", "15 2-23/3 * * *"], gap: 45,
    related: ["every-30-minutes", "every-hour", "every-90-minutes"],
  },
  "every-30-seconds": {
    title: "every 30 seconds",
    lede: "Cron's smallest unit is one minute. To run every 30 seconds, start the job twice per minute, once delayed by 30 seconds, or use a scheduler with seconds.",
    rows: [
      ["crontab (Linux)", "* * * * * /path/to/job\n* * * * * sleep 30; /path/to/job", "Two lines. If the job can take longer than 30 s, wrap it in flock -n /tmp/job.lock to avoid overlaps."],
      ["systemd timer", "OnCalendar=*-*-* *:*:00/30", "systemd has seconds. Add AccuracySec=1s, or it may batch runs within a minute."],
      ["Quartz / Spring", "0/30 * * * * ? / */30 * * * * *", "Both have a seconds field first."],
      ["AWS EventBridge", "not possible (minimum 1 minute)", "Use a Step Functions loop or a long-running worker."],
      ["GitHub Actions / Cloudflare Workers", "not possible (5 minutes / 1 minute minimum)", "GitHub's minimum interval is 5 minutes; Cloudflare cron triggers are per minute."],
    ],
    related: ["every-minute", "every-2-minutes", "every-5-minutes"],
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
${path === "/" ? "" : `<nav><a href="/">cron.unitwakes.dev</a> · <a href="/#common">common schedules</a> · <a href="/utc">local time → UTC</a> · <a href="/github-actions-schedule-checker">GitHub Actions checker</a> · <a href="/github-actions-cron-delay">GitHub cron delay (live)</a> · <a href="/github-cron-status">is GitHub cron slow now?</a> · <a href="/github-cron-delay-checker">how late are my cron jobs?</a> · <a href="/find-cron-jobs">find cron jobs</a> · <a href="/aws-eventbridge-cron">AWS</a> · <a href="/quartz-cron">Quartz</a> · <a href="/spring-cron">Spring</a> · <a href="/cloudflare-cron-triggers">Cloudflare</a></nav>`}
${body}
<h2>For AI agents</h2>
<p>Everything here is also a public MCP server (no key): <code>https://cron.unitwakes.dev/mcp</code>, tools <code>explain_cron</code>, <code>next_runs</code>, <code>convert_cron</code>, <code>cron_to_utc</code> and <code>check_github_schedule</code>.</p>
<pre>claude mcp add --transport http cron https://cron.unitwakes.dev/mcp</pre>
<p><a href="https://glama.ai/mcp/connectors/dev.unitwakes/cron"><img src="https://glama.ai/mcp/connectors/dev.unitwakes/cron/badges/score.svg" alt="cron-mcp MCP connector on Glama" height="20"></a> Listed on <a href="https://glama.ai/mcp/connectors/dev.unitwakes/cron">Glama</a> and in the <a href="https://registry.modelcontextprotocol.io/v0/servers?search=dev.unitwakes/cron">official MCP registry</a>.</p>
<p class="dim">JSON: <code>/api/explain?s=…</code>, <code>/api/next?s=…&amp;tz=…&amp;n=…</code>, <code>/api/convert?s=…</code>, <code>/api/utc?s=…&amp;tz=…</code></p>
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

export function runsBlock(expr, tz = "UTC", count = 6, dialect) {
  const n = nextRuns(expr, { tz, count, dialect });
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
<table>${s.rows.map(([k, v, note]) => `<tr><th>${esc(k)}</th><td><code>${esc(v).replace(/\n/g, "<br>")}</code>${note ? `<br><small>${esc(note)}</small>` : ""}</td></tr>`).join("")}</table>
<p class="dim">Related: ${s.related.map(r => `<a href="/${r}">${esc((COMMON.find(c => c[0] === r) || [, SPECIAL[r]?.title])[1])}</a>`).join(" · ")}</p>
<h2>Other common schedules</h2>
${commonList(slug)}`,
  });
}

export function sitemap() {
  const urls = ["/", "/github-actions-schedule-checker", "/github-actions-cron-delay", "/github-cron-status", "/github-cron-delay-checker", "/find-cron-jobs", "/aws-eventbridge-cron", "/quartz-cron", "/spring-cron", "/cloudflare-cron-triggers", ...Object.keys(UTC_PAGES), ...COMMON.map(c => "/" + c[0]), ...Object.keys(SPECIAL).map(s => "/" + s)];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(u => `<url><loc>${SITE}${u}</loc></url>`).join("\n")}\n</urlset>\n`;
}

// ---- local time → UTC ----
const fmtDate = s => s ? s.slice(0, 16).replace("T", " ") + " UTC" : "…";

export function utcBlock(expr, tz) {
  let x;
  try { x = toUtc(expr, tz); } catch (e) { return `<p class="warn">✗ ${esc(e.message)}</p>`; }
  const code = a => a ? a.map(l => `<code>${esc(l)}</code>`).join("<br>") : `<span class="warn">not expressible</span>`;
  const rows = x.periods.map(p => `<tr><td>${esc(fmtDate(p.from))} → ${esc(fmtDate(p.until))}</td><td>UTC${esc(p.utc_offset)}</td><td>${code(p.utc_cron)}</td><td>${code(p.cloudflare)}</td></tr>`).join("");
  return `<p class="desc">${esc(x.description)}</p>
<table class="mono"><tr><th>period</th><th>offset</th><th>UTC cron</th><th>Cloudflare</th></tr>${rows}</table>
${x.all_year ? `<h3>Or: one setup for the whole year</h3>
<p>Schedule all of these UTC lines:</p><pre>${esc(x.all_year.utc_cron.join("\n"))}</pre>
<p>…and make the job exit unless it's the wanted local hour. Shell:</p><pre>${esc(x.all_year.guard)}</pre>
<p>JavaScript (e.g. a Worker's <code>scheduled()</code> handler):</p><pre>${esc(x.all_year.js_guard)}</pre>
<p class="dim">${esc(x.all_year.how)}</p>` : ""}
${x.notes.map(n => `<p class="dim">${esc(n)}</p>`).join("")}
<h3>If your scheduler has a time-zone setting, use it instead</h3>
<table class="mono"><tr><th>GitHub Actions</th><td><pre>${esc(x.native.github_actions)}</pre></td></tr>
<tr><th>Kubernetes CronJob</th><td><pre>${esc(x.native.kubernetes)}</pre></td></tr>
<tr><th>cronie (Fedora/RHEL/Arch crontab)</th><td><pre>${esc(x.native.cronie)}</pre></td></tr>
<tr><th>systemd timer</th><td><pre>${esc(x.native.systemd)}</pre></td></tr></table>`;
}

const ZONES = ["America/New_York", "America/Chicago", "America/Los_Angeles", "Europe/London", "Europe/Berlin", "Asia/Kolkata", "Asia/Tokyo", "Australia/Sydney"];
function zoneTable(expr) {
  return `<table class="mono"><tr><th>9 AM weekdays in…</th><th>UTC cron (winter / summer)</th></tr>${ZONES.map(z => {
    const x = toUtc(expr, z);
    const offMin = o => (o[0] === "-" ? -1 : 1) * (+o.slice(1, 3) * 60 + +o.slice(4, 6));
    // Standard time (smaller offset) first = winter, in each zone's own sense.
    const lines = [...new Set([...x.periods].sort((a, b) => offMin(a.utc_offset) - offMin(b.utc_offset)).map(p => (p.utc_cron || ["?"]).join(" + ")))];
    return `<tr><td><a href="/utc?s=${encodeURIComponent(expr)}&amp;tz=${encodeURIComponent(z)}">${esc(z)}</a></td><td>${lines.map(l => `<code>${esc(l)}</code>`).join(" / ")}</td></tr>`;
  }).join("")}</table><p class="dim">"Winter / summer" in each zone's own sense: Sydney's summer is December. Zones without DST have one line.</p>`;
}

const UTC_FORM = (expr, tz) => `<form action="/utc"><input name="s" value="${esc(expr)}" aria-label="cron expression in local time"> <input name="tz" value="${esc(tz)}" aria-label="time zone" size="18"> <button>Convert to UTC</button></form>`;

export const UTC_PAGES = {
  "/utc": null, // the tool itself, handled below
  "/github-actions-cron-timezone": {
    title: "GitHub Actions cron time zone: the timezone key (and the old UTC workaround)",
    desc: "GitHub Actions schedules used to be UTC-only. Since March 2026 you can add timezone: with an IANA name next to cron:, and DST is handled for you. Here's the syntax, plus the UTC lines if you still need them.",
    body: () => `<h1>GitHub Actions cron in your time zone</h1>
<p class="desc">For years <code>on.schedule</code> was evaluated in UTC only, so "9 AM in New York" meant <code>0 14 * * *</code> in winter and <code>0 13 * * *</code> in summer. Since March 2026 GitHub accepts a <code>timezone</code> key next to <code>cron</code>:</p>
<pre>on:
  schedule:
    - cron: "0 9 * * 1-5"
      timezone: "America/New_York"</pre>
<p>The value is an IANA time zone name (<code>Europe/Berlin</code>, <code>Asia/Tokyo</code>, …), not an abbreviation like EST, and daylight saving is handled for you. Many guides and answers online predate this and still say it's impossible.</p>
<h2>Still true</h2><ul>
<li>The shortest interval is every 5 minutes.</li>
<li>Scheduled runs start late when GitHub is busy: in Dec 2026, a median 8 min at :00, about 4 min at :41-:59, and 19 min at 00:00 UTC. For 9:00, <code>47 8 * * 1-5</code> starts at about 9:00 (<a href="https://unitwakes.dev/posts/how-late-do-scheduled-workflows-start/">data</a>).</li>
<li>In public repos, scheduled workflows are disabled after 60 days without repository activity.</li>
<li>No <code>@daily</code>-style macros: write the five fields.</li></ul>
<h2>Without the timezone key: the UTC lines</h2>
<p>For GitHub Enterprise Server versions without the feature, or any other UTC-only scheduler, here's 9 AM on weekdays:</p>
${zoneTable("0 9 * * 1-5")}
<p>To stay right all year without editing the file twice a year, schedule both lines and skip the wrong one in the first step:</p>
<pre>on:
  schedule:
    - cron: "0 13 * * 1-5"
    - cron: "0 14 * * 1-5"
jobs:
  run:
    runs-on: ubuntu-latest
    steps:
      - name: Only at 9 AM New York time
        run: '[ "$(TZ=America/New_York date +%H)" = "09" ] || exit 1'</pre>
<p class="dim">GitHub's own delays can push a 13:00 UTC run past 14:00, so with this trick a badly delayed run is skipped. The <code>timezone</code> key doesn't have that problem.</p>
<p>Check a whole workflow, timezone key included: <a href="/github-actions-schedule-checker">GitHub Actions schedule checker</a>.</p>
<h2>Convert any schedule</h2>${UTC_FORM("0 9 * * 1-5", "America/New_York")}`,
  },
  "/cloudflare-workers-cron-timezone": {
    title: "Cloudflare Workers cron triggers in your local time zone (they run in UTC)",
    desc: "Cloudflare Workers cron triggers are always UTC and number weekdays 1-7 from Sunday. How to run a Worker at 9 AM local time all year, DST included.",
    body: () => `<h1>Cloudflare Workers cron triggers in local time</h1>
<p class="desc">Cron triggers always run in UTC, and there is no time-zone setting. Two traps at once: the UTC hour changes when your clocks change, and Cloudflare numbers weekdays <strong>1-7 from Sunday</strong>, so <code>0 9 * * 1-5</code> runs Sunday to Thursday. Use names (<code>MON-FRI</code>).</p>
${zoneTable("0 9 * * 1-5")}
<h2>Right all year: both lines + a check in scheduled()</h2>
<pre>[triggers]
crons = ["0 13 * * MON-FRI", "0 14 * * MON-FRI"]</pre>
<pre>export default {
  async scheduled(event, env, ctx) {
    const hour = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", hourCycle: "h23" }).format(new Date(event.scheduledTime));
    if (hour !== "09") return; // the other line, wrong half of the year
    // ... your job
  },
};</pre>
<p class="dim">Using <code>event.scheduledTime</code> (not "now") keeps the check right even if the run starts a little late. Changed triggers can take up to 15 minutes to propagate.</p>
<h2>Convert any schedule</h2>${UTC_FORM("0 9 * * 1-5", "America/New_York")}`,
  },
  "/vercel-cron-timezone": {
    title: "Vercel cron jobs time zone: they run in UTC (how to get local time)",
    desc: "Vercel cron jobs are always UTC. The UTC lines for 9 AM local time in common time zones, and the two-line + guard pattern that survives daylight saving changes.",
    body: () => `<h1>Vercel cron jobs in local time</h1>
<p class="desc">Vercel cron jobs (<code>crons</code> in <code>vercel.json</code>) are evaluated in UTC with no time-zone option. So a local-time schedule needs a UTC line, and a different one after each DST change.</p>
${zoneTable("0 9 * * 1-5")}
<h2>Right all year</h2>
<pre>{
  "crons": [
    { "path": "/api/daily", "schedule": "0 13 * * 1-5" },
    { "path": "/api/daily", "schedule": "0 14 * * 1-5" }
  ]
}</pre>
<p>…and in the handler, return early unless it's 9 in New York:</p>
<pre>const hour = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", hourCycle: "h23" }).format(new Date());
if (hour !== "09") return new Response("skipped: other DST half");</pre>
<p class="dim">Check your plan's limits on how many cron jobs you can have and how often they may run.</p>
<h2>Convert any schedule</h2>${UTC_FORM("0 9 * * 1-5", "America/New_York")}`,
  },
};

const MEMO = new Map();
export function utcPage(url) {
  if (!(url.pathname in UTC_PAGES)) return null;
  const pg = UTC_PAGES[url.pathname];
  if (pg) {
    // Same content all day: build once per isolate per UTC day (Workers free plan = 10 ms CPU per request).
    const key = url.pathname + new Date().toISOString().slice(0, 10);
    if (MEMO.has(key)) return MEMO.get(key);
    if (MEMO.size > 20) MEMO.clear();
    const out = layout({ title: pg.title, desc: pg.desc, path: url.pathname, body: pg.body() + `<h2>Common schedules</h2>${commonList()}` });
    MEMO.set(key, out);
    return out;
  }
  const expr = url.searchParams.get("s") ?? "0 9 * * 1-5", tz = url.searchParams.get("tz") || "America/New_York";
  return layout({
    title: url.searchParams.has("s") ? `${expr} in ${tz} → UTC cron` : "Convert a cron schedule from local time to UTC (DST-aware)",
    desc: "Turn a cron schedule meant in your local time into the UTC lines that Cloudflare Workers, Vercel, EventBridge rules or a UTC server need, with the exact DST switch dates and an all-year guard.",
    path: "/utc",
    body: `<h1>Local time → UTC cron</h1>
<p>Many schedulers only speak UTC. Type the schedule as you mean it locally and your time zone.</p>
${UTC_FORM(expr, tz)}
${utcBlock(expr, tz)}
<p class="dim">Guides: <a href="/github-actions-cron-timezone">GitHub Actions</a> · <a href="/cloudflare-workers-cron-timezone">Cloudflare Workers</a> · <a href="/vercel-cron-timezone">Vercel</a></p>
<h2>Common schedules</h2>${commonList()}`,
  });
}
