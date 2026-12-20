// /github-actions-schedule-checker: paste a workflow, see what each schedule does and what GitHub will do to it.
import { checkGithubSchedule } from "./gha.js";
import { layout, esc, commonList } from "./pages.js";

export const GHA_PATH = "/github-actions-schedule-checker";

const SAMPLE = `on:
  schedule:
    - cron: "0 9 * * 1-5"
      timezone: "America/New_York"
    - cron: '30 2 * * SUN'
      timezone: "Europe/Berlin"`;

function report(r) {
  const li = (cls, icon, t) => `<p class="${cls}">${icon} ${esc(t)}</p>`;
  const one = s => `<div class="card ${s.errors.length ? "bad" : "good"}">
<h3>${s.errors.length ? "✗" : "✓"} <code>${esc(s.cron ?? "(no cron)")}</code>${s.timezone ? ` <small>timezone ${esc(s.timezone)}</small>` : ""} <small>line ${s.line}</small></h3>
${s.description ? `<p class="desc">${esc(s.description)}${s.note ? ` <small>${esc(s.note)}</small>` : ""}</p>` : ""}
${s.errors.map(e => li("err", "✗", e)).join("")}${s.warnings.map(w => li("warn", "⚠", w)).join("")}${(s.dst || []).map(w => li("warn", "⏰", w)).join("")}
${s.next_runs && s.next_runs.length ? `<table class="mono"><tr><th>next runs (${esc(s.runs_in)})</th>${s.runs_in === "UTC" ? "" : "<th>UTC</th>"}<th></th></tr>${s.next_runs.map(n => `<tr><td>${esc(n.local || n.utc.replace("T", " ").replace(":00Z", ""))}</td>${s.runs_in === "UTC" ? "" : `<td>${esc(n.utc)}</td>`}<td>${n.weekday}</td></tr>`).join("")}</table>` : ""}
${s.suggestion ? `<p class="dim">Suggested: <code>- cron: "${esc(s.suggestion)}"</code></p>` : ""}</div>`;
  return `<p class="desc">${r.ok ? "✓" : "✗"} ${esc(r.summary)}</p>
${r.problems.map(p => li("err", "✗", p)).join("")}
${r.schedules.map(one).join("")}`;
}

export function ghaPage(input) {
  const workflow = input ?? SAMPLE;
  let out;
  try { out = report(checkGithubSchedule({ workflow })); } catch (e) { out = `<p class="err">✗ ${esc(e.message)}</p>`; }
  return layout({
    title: "GitHub Actions schedule checker: when will my cron workflow actually run?",
    desc: "Paste a GitHub Actions workflow and check its on.schedule cron lines: plain-English meaning, next run times with the timezone: key, DST skips, YAML quoting errors, the 5-minute minimum, @daily, and top-of-the-hour delays.",
    path: GHA_PATH,
    body: `<h1>GitHub Actions schedule checker</h1>
<p>Paste a workflow file (or just its <code>on:</code> block, or one cron line). Nothing is stored.</p>
<form method="post" action="${GHA_PATH}"><textarea name="workflow" rows="10" aria-label="workflow YAML" spellcheck="false">${esc(workflow)}</textarea><br><button>Check schedule</button></form>
<style>textarea{width:100%;font:13px/1.4 ui-monospace,monospace;background:#161b22;color:inherit;border:1px solid #30363d;border-radius:6px;padding:.6em;margin-bottom:.4em}
.card{border:1px solid #30363d;border-left:4px solid #3fb950;border-radius:6px;padding:.2em .9em .5em;margin:1em 0}.card.bad{border-left-color:#f85149}.err{color:#f85149}.card h3 small{color:#8b949e;font-weight:400}</style>
${out}
<h2>What it checks</h2><ul>
<li><strong>Meaning and next runs</strong>, in the zone from <code>timezone:</code> (IANA name, supported since March 2026) or UTC without it. <a href="/github-actions-cron-timezone">More on the timezone key</a>.</li>
<li><strong>Daylight saving</strong>: times that don't exist on the spring-forward day (GitHub moves them to the next valid time) and times that happen twice in autumn.</li>
<li><strong>YAML</strong>: an unquoted value starting with <code>*</code> is an alias in YAML, so <code>- cron: */15 * * * *</code> breaks the whole file. Tabs, <code>timezone</code> without <code>cron</code>, a cron line outside <code>schedule:</code>.</li>
<li><strong>GitHub's limits</strong>: nothing more often than every 5 minutes, no <code>@daily</code>/<code>@hourly</code> macros, weekdays 0-6.</li>
<li><strong>Top of the hour</strong>: GitHub's docs say the start of every hour is peak load, when scheduled runs are delayed and some dropped. Measured on 17k real runs (Dec 2026): each hour starts with a backlog that clears by the second half, and the 00:xx UTC hour is the slowest of the day. It suggests a minute in the second half of the previous hour, which starts at about the same time. <a href="https://unitwakes.dev/posts/how-late-do-scheduled-workflows-start/">The data</a>.</li>
<li>Classic cron traps: day-of-month <em>or</em> day-of-week, Feb 30, uneven <code>*/7</code>.</li></ul>
<h2>Always true for scheduled workflows</h2><ul>
<li>They run only from the default branch (latest commit).</li>
<li>In public repos they're disabled after 60 days without repository activity.</li>
<li>With several cron lines, <code>github.event.schedule</code> says which one fired.</li>
<li>Runs can be late or dropped. If a missed run matters, have the job ping a dead-man's switch like <a href="https://github.com/unitwakes/lastping">lastping</a>.</li></ul>
<p class="dim">API: <code>POST /api/github</code> with the YAML as the body, or <code>GET /api/github?cron=…&amp;timezone=…</code>. MCP tool: <code>check_github_schedule</code>.</p>
<h2>Common schedules</h2>${commonList()}`,
  });
}
