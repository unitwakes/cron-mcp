// Check the `on.schedule` part of a GitHub Actions workflow: what each cron line means, when it will
// really run (timezone: key included), and the GitHub-specific traps. Rules from GitHub's docs
// ("Events that trigger workflows" → schedule), checked 2026-12-16:
//   - 5-field POSIX cron; * , - / and names (JAN-DEC, SUN-SAT); no @daily-style macros
//   - shortest interval: every 5 minutes
//   - UTC unless `timezone:` (IANA name) is set; a run in a DST-skipped hour advances to the next valid time
//   - delays at high load, worst at the start of every hour; queued runs may be dropped
//   - only the default branch; public repos: disabled after 60 days without repository activity
import { parseCron, nextCron, validTz } from "./cron.js";
import { explain, nextRuns } from "./explain.js";
import { periods } from "./utc.js";

const pad = n => String(n).padStart(2, "0");
const wall = t => new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ");
const MACRO_EQ = { "@hourly": "0 * * * *", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@weekly": "0 0 * * 0", "@monthly": "0 0 1 * *", "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *" };

// A minute that isn't :00, chosen from the expression so the same input always gets the same advice.
function oddMinute(seed, step = 60) {
  let h = 7;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const span = Math.min(step, 15); // stay close to the hour the user picked
  for (let i = 0; i < span; i++) { const m = (h + i) % span; if (m >= 3 && m % 5 !== 0) return m; }
  return 1 + (h % (span - 1));
}

// Read one YAML scalar value the way GitHub's parser would (good enough for cron/timezone lines).
function scalar(raw) {
  const s = raw.trim();
  if (s.startsWith('"')) { const m = s.match(/^"((?:[^"\\]|\\.)*)"/); return m ? { value: m[1].replace(/\\(.)/g, "$1"), quoted: true } : { value: s.slice(1), quoted: true, broken: "missing closing double quote" }; }
  if (s.startsWith("'")) { const m = s.match(/^'((?:[^']|'')*)'/); return m ? { value: m[1].replace(/''/g, "'"), quoted: true } : { value: s.slice(1), quoted: true, broken: "missing closing single quote" }; }
  return { value: s.replace(/\s+#.*$/, "").trim(), quoted: false };
}

// Pull schedule entries out of workflow text without a YAML library: list items under `schedule:`
// with cron / timezone keys. Returns { items, problems }.
export function extractSchedules(text) {
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  const items = [], problems = [];
  let cur = null, keyCol = -1, sawSchedule = false;
  lines.forEach((line, i) => {
    if (/^\s*#/.test(line) || !line.trim()) return;
    if (/^\s*schedule\s*:/.test(line)) sawSchedule = true;
    const m = line.match(/^(\s*)(-\s+)?(cron|timezone)\s*:(.*)$/);
    if (m) {
      if (/\t/.test(m[1])) problems.push(`Line ${i + 1}: indented with a tab. YAML doesn't allow tabs for indentation, so the workflow won't load.`);
      const col = m[1].length + (m[2] ? m[2].length : 0);
      if (m[2] || !cur || col !== keyCol) { cur = { line: i + 1 }; items.push(cur); keyCol = col; }
      if (cur[m[3]]) problems.push(`Line ${i + 1}: a second "${m[3]}:" in the same list item. Start a new item with "- cron:".`);
      cur[m[3]] = { ...scalar(m[4]), line: i + 1, raw: m[4].trim() };
      return;
    }
    // any other key at the same column ends nothing; a new list item or a dedent closes the current item
    const ind = line.match(/^(\s*)/)[1].length;
    if (cur && (ind < keyCol || /^\s*-\s/.test(line))) cur = null;
  });
  if (items.length && !sawSchedule) problems.push('Found cron lines but no "schedule:" key. They must sit under on: → schedule: as a list ("- cron: ...").');
  return { items, problems };
}

function minGapMinutes(c) {
  const mins = [];
  for (const h of [...c.hour.set].sort((a, b) => a - b)) for (const m of [...c.min.set].sort((a, b) => a - b)) mins.push(h * 60 + m);
  if (mins.length < 2) return null;
  let g = Infinity;
  for (let i = 1; i < mins.length; i++) g = Math.min(g, mins[i] - mins[i - 1]);
  return Math.min(g, mins[0] + 1440 - mins[mins.length - 1]);
}

// DST switches in the next 12 months that touch this schedule (only when a timezone is set).
function dstEffects(c, tz, now) {
  const out = [], ps = periods(tz, now);
  for (let i = 0; i + 1 < ps.length; i++) {
    const T = ps[i].until, a = ps[i].offset, b = ps[i + 1].offset;
    const lo = T + Math.min(a, b), hi = T + Math.max(a, b);
    const hit = nextCron(c, lo - 60);
    if (hit == null || hit >= hi) continue;
    out.push(b > a
      ? `${wall(hit)} doesn't exist in ${tz} (clocks jump forward on ${wall(lo).slice(0, 10)}). GitHub says a run in a skipped hour advances to the next valid time, so it runs at ${wall(hi).slice(11)} local that day.`
      : `${wall(hit)} happens twice in ${tz} (clocks go back on ${wall(lo).slice(0, 10)}). GitHub doesn't document whether it runs once or twice; make the job safe to run twice, or avoid ${wall(lo).slice(11)}-${wall(hi).slice(11)} local.`);
  }
  return out;
}

function checkOne(cronV, tzV, now, count) {
  const r = { cron: cronV ? cronV.value : null, timezone: tzV ? tzV.value : null, line: (cronV || tzV).line, errors: [], warnings: [] };
  if (!cronV) { r.errors.push('This list item has "timezone:" but no "cron:". Put timezone on the line under its cron, indented to line up with "cron" (no dash).'); return r; }
  const expr = cronV.value.trim();
  if (cronV.broken) r.errors.push(`YAML: ${cronV.broken} on line ${cronV.line}.`);
  if (!cronV.quoted && expr.startsWith("*")) r.errors.push(`Unquoted value starting with "*": in YAML that starts an alias, so the workflow file won't load. Quote it: cron: "${expr}"`);
  else if (!cronV.quoted) r.warnings.push(`Quote the cron string (cron: "${expr}"). It works unquoted here, but "*"-first values break YAML and quoting is what GitHub's docs show.`);
  if (/^@/.test(expr)) {
    const eq = MACRO_EQ[expr.toLowerCase()];
    r.errors.push(`GitHub Actions doesn't support ${expr}.${eq ? ` Write the five fields instead: "${eq}" (better: "${eq.replace(/^0 /, `${oddMinute(expr)} `)}", off the top of the hour).` : ""}`);
    return r;
  }
  let c, x;
  try { c = parseCron(expr); x = explain(expr); } catch (e) { r.errors.push(`Invalid cron: ${e.message}.`); return r; }
  r.description = x.description;
  r.warnings.push(...x.warnings.filter(w => !/^Day-of-week 7/.test(w)));
  const f = expr.split(/\s+/);
  if (/(^|[,\-])7($|[,\-/])/.test(f[4])) r.warnings.push('Day-of-week 7: GitHub documents 0-6 (SUN-SAT). Use 0 or SUN for Sunday.');
  const gap = minGapMinutes(c);
  if (gap != null && gap < 5) r.errors.push(`Fires every ${gap} minute${gap > 1 ? "s" : ""} at times, but GitHub's shortest interval is every 5 minutes, so you'll get fewer runs than this asks for. Use "*/5" or slower.`);
  if (c.min.set.has(0)) {
    const step = f[0].match(/^\*\/(\d+)$/), m = oddMinute(expr, step ? +step[1] : 60);
    const better = f[0] === "0" ? [m, ...f.slice(1)].join(" ") : step && +step[1] > 1 && 60 % +step[1] === 0 ? [`${m}-59/${step[1]}`, ...f.slice(1)].join(" ") : null;
    r.warnings.push(`Runs at minute 0. GitHub's docs say the start of every hour is peak load: scheduled runs get delayed then, and queued ones can be dropped.${better ? ` Shift it, e.g. "${better}".` : " Move it off :00."}`);
    if (better) r.suggestion = better;
  }
  let tz = "UTC";
  if (tzV) {
    const t = tzV.value.trim();
    if (!t) r.errors.push('"timezone:" is empty.');
    else if (!validTz(t)) r.errors.push(`Unknown time zone "${t}". Use an IANA name like "America/New_York" or "Europe/Berlin".`);
    else if (!/\//.test(t) && !/^(UTC|Etc\/UTC|GMT)$/i.test(t)) r.errors.push(`"${t}" is an abbreviation or legacy alias, not a location. GitHub wants an IANA name like "America/New_York" (abbreviations like EST don't follow daylight saving).`);
    else tz = t;
    if (tz !== "UTC") r.dst = dstEffects(c, tz, now);
  }
  if (r.errors.length) return r;
  const n = nextRuns(expr, { tz, count, after: new Date(now * 1000).toISOString() });
  r.runs_in = tz;
  r.next_runs = n.runs.map(({ utc, local, weekday }) => (tz === "UTC" ? { utc, weekday } : { utc, local, weekday }));
  if (n.interval) r.interval = n.interval;
  if (n.never) r.errors.push(n.never);
  if (!tzV) r.note = "No timezone: key, so this runs in UTC.";
  return r;
}

const GENERAL = [
  "Scheduled workflows only run from the workflow file on the default branch (latest commit). Editing it on another branch does nothing until merged.",
  "Runs can be delayed during busy periods, and some queued runs dropped. Don't rely on exact times; make jobs safe to skip or repeat.",
  "In a public repository, scheduled workflows are disabled automatically after 60 days without repository activity. Re-enable them in the Actions tab.",
  "With several cron lines in one workflow, github.event.schedule tells you which one fired.",
  "Need to know when a scheduled run didn't happen? Ping a dead-man's switch at the end of the job (e.g. lastping: https://github.com/unitwakes/lastping).",
];

// Input: workflow YAML (or a bare cron line), optional default timezone for a bare line.
export function checkGithubSchedule({ workflow, cron, timezone, now, count = 3 } = {}) {
  now = Math.floor((now ?? Date.now()) / 1000);
  count = Math.min(Math.max(parseInt(count, 10) || 3, 1), 10);
  let items, problems = [];
  const text = typeof workflow === "string" ? workflow : "";
  if (typeof cron === "string" && cron.trim()) {
    const q = /^\s*["']/.test(cron) ? scalar(cron) : { value: cron.trim(), quoted: true };
    items = [{ line: 1, cron: { ...q, line: 1 }, ...(timezone ? { timezone: { value: String(timezone), quoted: true, line: 1 } } : {}) }];
  } else if (text.trim()) {
    if (text.length > 100000) throw new Error("workflow is too long (max 100 kB)");
    ({ items, problems } = extractSchedules(text));
    if (!items.length) {
      const one = text.trim().replace(/^["']|["']$/g, "");
      if (/^(\S+\s+){4}\S+$/.test(one) || /^@\w+$/.test(one)) items = [{ line: 1, cron: { value: one, quoted: true, line: 1 }, ...(timezone ? { timezone: { value: String(timezone), quoted: true, line: 1 } } : {}) }];
      else throw new Error('no schedule found. Paste the workflow YAML (with "on: schedule: - cron: ..."), or pass a single cron line.');
    }
  } else throw new Error('give "workflow" (the YAML text) or "cron" (one expression)');
  if (items.length > 30) { problems.push(`${items.length} schedule entries; checked the first 30.`); items = items.slice(0, 30); }
  const schedules = items.map(it => checkOne(it.cron, it.timezone, now, count));
  const seen = new Map();
  for (const s of schedules) {
    if (!s.cron) continue;
    const k = `${s.cron.trim().replace(/\s+/g, " ")}|${s.timezone || "UTC"}`;
    if (seen.has(k)) s.warnings.push(`Same schedule as line ${seen.get(k)}. GitHub doesn't merge duplicates; drop one.`);
    else seen.set(k, s.line);
  }
  const nErr = problems.length + schedules.reduce((a, s) => a + s.errors.length, 0);
  const nWarn = schedules.reduce((a, s) => a + s.warnings.length + (s.dst || []).length, 0);
  return {
    summary: `${schedules.length} schedule${schedules.length === 1 ? "" : "s"}: ${nErr ? `${nErr} error${nErr === 1 ? "" : "s"}` : "no errors"}, ${nWarn} warning${nWarn === 1 ? "" : "s"}.`,
    ok: nErr === 0,
    problems,
    schedules,
    always_true: GENERAL,
  };
}
