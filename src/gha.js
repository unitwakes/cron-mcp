// Check the `on.schedule` part of a GitHub Actions workflow: what each cron line means, when it will
// really run (timezone: key included), and the GitHub-specific traps. Rules from GitHub's docs
// ("Events that trigger workflows" → schedule), checked 2026-12-16:
//   - 5-field POSIX cron; * , - / and names (JAN-DEC, SUN-SAT); no @daily-style macros
//   - shortest interval: every 5 minutes
//   - UTC unless `timezone:` (IANA name) is set; a run in a DST-skipped hour advances to the next valid time
//   - delays at high load, worst at the start of every hour; queued runs may be dropped
//   - only the default branch; public repos: disabled after 60 days without repository activity
import { parseCron, nextCron, validTz, hasExtensions } from "./cron.js";
import { explain, nextRuns } from "./explain.js";
import { periods } from "./utc.js";

const pad = n => String(n).padStart(2, "0");
const wall = t => new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ");
const MACRO_EQ = { "@hourly": "0 * * * *", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@weekly": "0 0 * * 0", "@monthly": "0 0 1 * *", "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *" };

// A minute that isn't :00, chosen from the expression so the same input always gets the same advice.
function oddMinute(seed) {
  let h = 7;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  // Second half of the hour, not a multiple of 5. Measured Dec 2026 (17k scheduled runs, unitwakes.dev/posts/how-late-do-scheduled-workflows-start/):
  // each hour starts with a backlog; :41-:59 started a median 3.8 min late vs 8.2 at :00. Hashed so people don't herd onto one minute.
  const ok = [41, 42, 43, 44, 46, 47, 48, 49, 51, 52, 53, 54, 56, 57, 58];
  return ok[h % ok.length];
}

// A better line for a minute-0 schedule: same practical start time, but in the calm second half of the PREVIOUS hour
// ("0 9 * * *" -> "47 8 * * *"). Only when the hours are plain numbers and moving back an hour can't cross into another day
// (hour 0 with a day-of-month/day-of-week/month restriction); otherwise just move the minute.
function betterLine(expr) {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5 || f[0] !== "0") return null;
  const m = oddMinute(expr);
  if (/^\d+(,\d+)*$/.test(f[1])) {
    const hs = f[1].split(",").map(Number);
    const dayFree = f[2] === "*" && f[3] === "*" && f[4] === "*";
    if (hs.every(h => h > 0) || dayFree) {
      const prev = [...new Set(hs.map(h => (h + 23) % 24))].sort((a, b) => a - b);
      return [m, prev.join(","), ...f.slice(2)].join(" ");
    }
  }
  return [m, ...f.slice(1)].join(" ");
}

// Read one YAML scalar value the way GitHub's parser would (good enough for cron/timezone lines).
function scalar(raw) {
  const s = raw.trim();
  if (s.startsWith('"')) { const m = s.match(/^"((?:[^"\\]|\\.)*)"/); return m ? { value: m[1].replace(/\\(.)/g, "$1"), quoted: true } : { value: s.slice(1), quoted: true, broken: "missing closing double quote" }; }
  if (s.startsWith("'")) { const m = s.match(/^'((?:[^']|'')*)'/); return m ? { value: m[1].replace(/''/g, "'"), quoted: true } : { value: s.slice(1), quoted: true, broken: "missing closing single quote" }; }
  return { value: s.replace(/\s+#.*$/, "").trim(), quoted: false };
}

// Tiny YAML flow-collection parser ([...], {...}, quoted and plain scalars): enough for
// `schedule: [{cron: "..."}]` and `on: {schedule: [...]}`. Scalars become {value, quoted}.
function parseFlow(src) {
  let i = 0;
  const ws = () => { while (i < src.length && /\s/.test(src[i])) i++; };
  function value() {
    ws();
    const ch = src[i];
    if (ch === "[") { i++; const out = []; for (;;) { ws(); if (src[i] === "]") { i++; return out; } out.push(value()); ws(); if (src[i] === ",") i++; else if (src[i] === "]") { i++; return out; } else throw new Error("bad flow list"); } }
    if (ch === "{") {
      i++; const out = {};
      for (;;) {
        ws(); if (src[i] === "}") { i++; return out; }
        const k = value(); ws(); if (src[i] !== ":") throw new Error("bad flow mapping"); i++;
        out[k.value] = value(); ws();
        if (src[i] === ",") i++; else if (src[i] === "}") { i++; return out; } else throw new Error("bad flow mapping");
      }
    }
    if (ch === '"') { const m = src.slice(i).match(/^"((?:[^"\\]|\\.)*)"/); if (!m) throw new Error("unclosed quote"); i += m[0].length; return { value: m[1].replace(/\\(.)/g, "$1"), quoted: true }; }
    if (ch === "'") { const m = src.slice(i).match(/^'((?:[^']|'')*)'/); if (!m) throw new Error("unclosed quote"); i += m[0].length; return { value: m[1].replace(/''/g, "'"), quoted: true }; }
    const m = src.slice(i).match(/^(?:[^,\[\]{}:]|:(?!\s))*/); i += m[0].length;
    return { value: m[0].trim(), quoted: false };
  }
  return value();
}

// Text from line i, column col onward until the brackets opened there are balanced (quotes respected).
function collectFlow(lines, i, col) {
  let depth = 0, q = null, out = "";
  for (let j = i; j < lines.length; j++) {
    const s = j === i ? lines[j].slice(col) : lines[j];
    for (let k = 0; k < s.length; k++) {
      const ch = s[k];
      if (q) { if (ch === "\\" && q === '"') { out += ch + (s[k + 1] ?? ""); k++; continue; } if (ch === q) q = null; }
      else if (ch === '"' || ch === "'") q = ch;
      else if (ch === "#" && (k === 0 || /\s/.test(s[k - 1]))) break;
      else if (ch === "[" || ch === "{") depth++;
      else if (ch === "]" || ch === "}") { depth--; if (depth === 0) return { text: out + ch, end: j }; }
      out += ch;
    }
    out += "\n";
  }
  return { text: out, end: lines.length - 1, unclosed: true };
}

const fromFlowItem = (obj, line, problems) => {
  const it = { line };
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || "value" in obj && "quoted" in obj && Object.keys(obj).length === 2 && typeof obj.value === "string") {
    problems.push(`Line ${line}: each schedule entry must be a mapping like {cron: "..."}.`); return null;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k === "cron" || k === "timezone") it[k] = { value: v && typeof v.value === "string" ? v.value : "", quoted: !!(v && v.quoted), line };
    else problems.push(`Line ${line}: unknown key "${k}" in a schedule entry (only cron and timezone are allowed).`);
  }
  return it;
};

// Pull schedule entries out of workflow text without a YAML library: only `on:` → `schedule:`
// (block or flow style), keys cron / timezone. Returns { items, problems }.
export function extractSchedules(text) {
  const lines = String(text).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  const items = [], problems = [];
  const KEY = /^(\s*)(-\s*)?(["']?)([A-Za-z_][\w-]*)\3\s*:(?=\s|$)(.*)$/;
  let stack = [], sched = null, cur = null, keyCol = -1, sawSchedule = false;
  const flowSchedule = (list, line) => {
    if (!Array.isArray(list)) { problems.push(`Line ${line}: schedule must be a list of {cron: "..."} entries.`); return; }
    for (const o of list) { const it = fromFlowItem(o, line, problems); if (it) items.push(it); }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(#|$)/.test(line)) continue;
    if (/^(---|\.\.\.)(\s|$)/.test(line)) { stack = []; sched = null; cur = null; continue; }
    const ind = line.match(/^[ \t]*/)[0].length;
    if (sched && (ind < sched.indent || (ind === sched.indent && !/^\s*-/.test(line)))) { sched = null; cur = null; }
    const m = line.match(KEY);
    if (sched) {
      if (/\t/.test(line.match(/^[ \t]*/)[0])) problems.push(`Line ${i + 1}: indented with a tab. YAML doesn't allow tabs for indentation, so the workflow won't load.`);
      if (/^\s*\[/.test(line)) { // flow list on the line after "schedule:"
        const f = collectFlow(lines, i, line.indexOf("["));
        try { flowSchedule(parseFlow(f.text), i + 1); } catch (e) { problems.push(`Line ${i + 1}: can't read this flow list (${e.message}).`); }
        i = f.end; cur = null; continue;
      }
      if (/^\s*-\s*$/.test(line)) { cur = null; keyCol = -1; continue; } // "-" alone: the entry's keys follow on the next lines
      const fm = line.match(/^(\s*-\s*)\{/);
      if (fm) {
        const f = collectFlow(lines, i, fm[1].length);
        try { const it = fromFlowItem(parseFlow(f.text), i + 1, problems); if (it) items.push(it); } catch (e) { problems.push(`Line ${i + 1}: can't read this flow mapping (${e.message}).`); }
        i = f.end; cur = null; continue;
      }
      if (!m) { if (/^\s*-/.test(line)) { cur = null; problems.push(`Line ${i + 1}: schedule entries must look like "- cron: ...".`); } continue; }
      const col = m[1].length + (m[2] ? m[2].length : 0);
      if (m[2] || !cur || col !== keyCol) {
        if (!m[2] && cur && col > keyCol) continue; // nested deeper than the entry's keys: not ours
        cur = { line: i + 1 }; items.push(cur); keyCol = col;
      }
      const k = m[4];
      if (k !== "cron" && k !== "timezone") { problems.push(`Line ${i + 1}: unknown key "${k}" in a schedule entry (only cron and timezone are allowed).`); continue; }
      if (cur[k]) problems.push(`Line ${i + 1}: a second "${k}:" in the same list item. Start a new item with "- cron:".`);
      let v = scalar(m[5]);
      if (!v.quoted && /^[>|][-+0-9]*$/.test(v.value)) { // block scalar: value on the next line
        const nx = lines.slice(i + 1).find(l => l.trim() && !/^\s*#/.test(l));
        v = { value: nx ? nx.trim() : "", quoted: true };
        while (i + 1 < lines.length && (!lines[i + 1].trim() || lines[i + 1].match(/^[ \t]*/)[0].length > col)) i++;
      }
      cur[k] = { ...v, line: i + 1 };
      continue;
    }
    if (!m) continue;
    const col = m[1].length + (m[2] ? m[2].length : 0), key = m[4], rest = m[5].trim();
    while (stack.length && stack[stack.length - 1].indent >= col) stack.pop();
    const parent = stack.length ? stack[stack.length - 1].key : null;
    if (key === "schedule" && stack.length === 1 && (parent === "on" || parent === "true")) {
      sawSchedule = true;
      if (rest.startsWith("[")) {
        const f = collectFlow(lines, i, line.indexOf("[", line.indexOf(":") + 1));
        try { flowSchedule(parseFlow(f.text), i + 1); } catch (e) { problems.push(`Line ${i + 1}: can't read this flow list (${e.message}).`); }
        i = f.end;
      } else if (!rest || rest.startsWith("#")) sched = { indent: ind };
      else problems.push(`Line ${i + 1}: schedule must be a list of "- cron: ..." entries.`);
      continue;
    }
    if ((key === "on" || key === "true") && !stack.length && rest.startsWith("{")) {
      const f = collectFlow(lines, i, line.indexOf("{", line.indexOf(":") + 1));
      try {
        const o = parseFlow(f.text);
        if (o.schedule) { sawSchedule = true; flowSchedule(o.schedule, i + 1); }
      } catch (e) { problems.push(`Line ${i + 1}: can't read the on: mapping (${e.message}).`); }
      i = f.end;
      continue;
    }
    stack.push({ indent: col, key });
  }
  return { items, problems, sawSchedule };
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
    r.errors.push(`GitHub Actions doesn't support ${expr}.${eq ? ` Write the five fields instead: "${eq}" (better: "${betterLine(eq)}", which starts at about the same time, outside the start-of-hour backlog).` : ""}`);
    return r;
  }
  if (/[^\x20-\x7e]/.test(expr)) { r.errors.push("Contains a non-ASCII character (e.g. a non-breaking space or a smart quote). Retype it with plain spaces."); return r; }
  let c, x;
  try { c = parseCron(expr); x = explain(expr); } catch (e) { r.errors.push(`Invalid cron: ${e.message}.`); return r; }
  if (hasExtensions(c) || /\?/.test(expr)) { r.errors.push("GitHub Actions uses POSIX cron: L, W, # and ? aren't supported, so the workflow won't schedule. Write the five standard fields (for \"last day\" or \"first Monday\", run more often and check the date in the first step)."); return r; }
  r.description = x.description;
  r.warnings.push(...x.warnings.filter(w => !/^Day-of-week 7/.test(w)));
  const f = expr.split(/\s+/);
  if (/(^|[,\-])7($|[,\-/])/.test(f[4])) r.warnings.push('Day-of-week 7: GitHub documents 0-6 (SUN-SAT). Use 0 or SUN for Sunday.');
  const gap = minGapMinutes(c);
  if (gap != null && gap < 5) r.errors.push(`Runs as often as every ${gap} minute${gap > 1 ? "s" : ""}, but GitHub's shortest interval is every 5 minutes, so you'll get fewer runs than this asks for. Use "*/5" or slower.`);
  // Minute 0 matters for hourly-or-slower schedules; "*/5" can't avoid :00 and isn't worse for it.
  if (c.min.set.has(0) && !/\//.test(f[0])) {
    const better = betterLine(expr);
    const midnight = c.hour.set.has(0) && /^\d/.test(f[1]) && (!tzV || /^(UTC|Etc\/UTC|GMT)$/i.test(tzV.value.trim()));
    r.warnings.push(`Runs at minute 0. GitHub's docs say the start of every hour is peak load. Measured (Dec 2026, 17k runs): every hour starts with a backlog, so :00 runs started a median 8 min late vs about 4 min for :41-:59${midnight ? ", and the 00:xx UTC hour is the worst of the day: 19 min late at 00:00 and 27 min for 00:01-00:20, so moving a few minutes later doesn't help" : ""}.${better ? ` Try "${better}"${better.split(" ")[1] !== f[1] ? ", the second half of the previous hour: it starts at about the same time" : ""}.` : " Move it to the second half of an hour."}${midnight && better ? " Careful if the job is date-keyed (processes \"yesterday\", writes a daily partition): the earlier line runs before the day has ended. Keep it after midnight and accept the delay (in that sample it eased by about 01:30 UTC), and don't use the clock for the date: GitHub gives you the cron line (github.event.schedule), not the scheduled instant, so take the last time that line matched at or before the run started. That holds while the delay is shorter than the gap between runs; fail loudly if the gap looks too big." : ""}`);
    if (better) r.suggestion = better;
  }
  let tz = "UTC";
  if (tzV) {
    const t = tzV.value.trim();
    if (!t) r.errors.push('"timezone:" is empty.');
    else if (!validTz(t)) r.errors.push(`Unknown time zone "${t}". Use an IANA name like "America/New_York" or "Europe/Berlin".`);
    else if (!/\//.test(t) && !/^(UTC|Etc\/UTC|GMT)$/i.test(t)) r.errors.push(`"${t}" is an abbreviation or legacy alias, not a location. GitHub wants an IANA name like "America/New_York" (abbreviations like EST don't follow daylight saving).`);
    else {
      tz = t;
      const canon = new Intl.DateTimeFormat("en-US", { timeZone: t }).resolvedOptions().timeZone;
      if (canon !== t && canon.toLowerCase() === t.toLowerCase()) r.warnings.push(`Write the time zone as "${canon}". IANA names are case-sensitive in many tools.`);
    }
    if (tz !== "UTC") r.dst = dstEffects(c, tz, now);
  }
  if (r.errors.length) return r;
  const n = nextRuns(expr, { tz, count, after: new Date(now * 1000).toISOString() });
  r.runs_in = tz;
  r.next_runs = n.runs.map(({ utc, local, weekday }) => (tz === "UTC" ? { utc, weekday } : { utc, local, weekday }));
  if (n.never) r.errors.push(n.never);
  if (!tzV) r.note = "No timezone: key, so this runs in UTC.";
  return r;
}

const GENERAL = [
  "Scheduled workflows only run from the workflow file on the default branch (latest commit). Editing it on another branch does nothing until merged.",
  "Runs can be delayed during busy periods, and some queued runs dropped. Don't rely on exact times; make jobs safe to skip or repeat.",
  "Small repos wait much longer: in a Dec 2026 sample, daily jobs in repos with <=10 stars started a median 5.2 hours late (top-500 repos: 5 minutes), whatever the minute. If the time matters, trigger workflow_dispatch from an external cron (https://unitwakes.dev/posts/small-repo-cron-tax/).",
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
    let sawSchedule;
    ({ items, problems, sawSchedule } = extractSchedules(text));
    items = items.filter(it => it.cron || it.timezone);
    if (!items.length && sawSchedule) problems.push('"schedule:" has no "- cron:" entries, so this workflow never runs on a schedule.');
    else if (!items.length) {
      const one = text.trim().replace(/^["']|["']$/g, "");
      if (/^(\S+\s+){4}\S+$/.test(one) || /^@\w+$/.test(one)) items = [{ line: 1, cron: { value: one, quoted: true, line: 1 }, ...(timezone ? { timezone: { value: String(timezone), quoted: true, line: 1 } } : {}) }];
      else throw new Error('no schedule found (no on: → schedule: in this workflow, so it never runs on a timer). Paste the workflow YAML (with "on: schedule: - cron: ..."), or pass a single cron line.');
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
