// Explain one find: meaning, zone, next run, problems. Pure (no fs), so cron-mcp can run it on a Worker.
import { explain, nextRuns } from "./explain.js";
import { validTz } from "./cron.js";

const KIND_TEXT = {
  rate: e => `Fixed interval (${e.replace(/^rate\(|\)$/g, "")}) counted from when the rule was created, not clock times.`,
  once: e => `Runs once, at ${e.replace(/^at\(|\)$/g, "")}.`,
  systemd: () => "systemd calendar/timer syntax (not cron). Check with: systemd-analyze calendar '<spec>' --iterations=5",
  dynamic: () => "Built at runtime (template or variable), so cronscan can't read it.",
  reboot: () => "Runs once at boot (@reboot), not on a clock.",
  interval: e => `Every ${e}, counted from when pg_cron started the job.`,
  airflow_once: () => "Runs once (@once).",
  every: e => `Fixed interval (${e.replace(/^@every\s+/, "")}) from when the scheduler started, not clock times.`,
  aps_day: e => `APScheduler day expression ${e.replace(/^day=/, "")} (e.g. "last sun", "1st fri"): no cron equivalent, so no times are listed.`,
  aps_week: e => `APScheduler trigger with year/week fields (${e}): no cron equivalent, so no times are listed.`,
  airflow_continuous: () => "Starts a new run as soon as the previous one finishes (@continuous).",
};

const TEMPLATED = /\{\{|\$\{|<%|%\{|^%\w+%$|\$\(/;
const restricted = f => !["*", "?"].includes(f);
export function evaluate(find, { now = Date.now(), tz: viewTz, count = 100 } = {}) {
  const r = { file: find.file, line: find.line, platform: find.platform, expression: find.expr, zone: find.tz || null, errors: [], warnings: [], notes: [] };
  if (find.problem) { r.errors.push(find.problem); return r; }
  if (find.from) r.notes.push(`Read from ${find.from}.`);
  if (find.command) r.command = find.command;
  if (find.gha) {
    const s = find.gha;
    r.zone = s.timezone || "UTC";
    r.description = s.description || null;
    r.errors.push(...s.errors); r.warnings.push(...s.warnings); r.notes.push(...(s.dst || []));
    if (s.next_runs && s.next_runs[0]) r.next = s.next_runs[0].utc;
    if (!s.errors.length && s.cron) {
      const keep = { next: r.next, notes: r.notes.slice() };
      addRuns(r, s.cron, "cron", r.zone, now, false, count);
      r.next = keep.next; r.notes = keep.notes; // GitHub's own DST rules (from the checker), not Vixie's
    }
    return r;
  }
  if (!find.kind && TEMPLATED.test(find.expr)) { r.kind = "dynamic"; r.description = KIND_TEXT.dynamic(); return r; }
  if (r.zone && TEMPLATED.test(r.zone)) { r.notes.push(`Time zone ${r.zone} is filled in at deploy time; times below are UTC.`); r.zone = null; }
  if (find.kind) {
    r.kind = find.kind; r.description = KIND_TEXT[find.kind](find.expr);
    const rate = find.kind === "rate" && find.expr.match(/^rate\(\s*(\S+)\s+(\S+?)\s*\)$/i);
    if (rate) {
      const n = +rate[1], unit = rate[2];
      if (!Number.isInteger(n) || n < 1) r.errors.push(`AWS rate() needs a whole number of at least 1 (got "${rate[1]}").`);
      else if (!/^(minute|hour|day)s?$/.test(unit)) r.errors.push(`AWS rate() units are minute(s), hour(s) or day(s), lowercase (got "${unit}").`);
      else if (n === 1 && unit.endsWith("s")) r.errors.push(`AWS wants the singular for 1: rate(1 ${unit.slice(0, -1)}).`);
      else if (n > 1 && !unit.endsWith("s")) r.errors.push(`AWS wants the plural above 1: rate(${n} ${unit}s).`);
    }
    return r;
  }
  if (find.tzNote) r.notes.push(`Time zone: ${find.tzNote}.`);
  let expr = find.expr.trim(), dialect = find.dialect, andNote = null;
  if (/^(CRON_TZ|TZ)=/.test(expr)) {
    const m = expr.match(/^(?:CRON_TZ|TZ)=(\S+)\s+(.*)$/);
    if (find.platform === "Kubernetes CronJob") r.errors.push("Kubernetes rejects CRON_TZ=/TZ= inside spec.schedule (since 1.27). Use spec.timeZone instead.");
    if (m) { r.zone = m[1]; expr = m[2]; }
  }
  if (dialect === "node" || dialect === "ncrontab") {
    const f = expr.split(/\s+/);
    if (f.length === 6) {
      // 6 fields = seconds first, weekdays 0-7 like crontab: that's Spring's layout. Spring ANDs the day fields,
      // these libraries OR them, so only borrow Spring when at most one day field is restricted.
      const both = !["*", "?"].includes(f[3]) && !["*", "?"].includes(f[5]);
      if (both) { if (f[0] !== "0") r.notes.push(`Seconds field "${f[0]}" (first of 6 fields).`); expr = f.slice(1).join(" "); dialect = "cron"; }
      else dialect = "spring";
    } else {
      if (dialect === "ncrontab" && !expr.startsWith("@")) r.errors.push(`Azure Functions NCRONTAB takes 6 fields: {second} {minute} {hour} {day} {month} {day-of-week} (got ${f.length}).`);
      dialect = "cron";
    }
  }
  if (dialect === "apscheduler") {
    // APScheduler 3.x from_crontab() hands the 5th field to CronTrigger(day_of_week=...), where 0 = Monday.
    // Shift numbers by one into crontab numbering (0/7 = Sunday) so the runs shown are the real ones.
    dialect = "cron";
    const f = expr.split(/\s+/);
    if (f.length === 5 && /\d/.test(f[4])) {
      r.warnings.push(`APScheduler 3.x numbers weekdays from 0 = Monday (crontab uses 0 = Sunday), so "${f[4]}" here means a day later than in crontab. The meaning below is what APScheduler does. Use names (mon-fri) to avoid the trap.`);
      f[4] = f[4].replace(/^\*\//, "0-6/").replace(/\d+/g, n => String(+n + 1));
      expr = f.join(" ");
    }
    if (f.length === 5 && restricted(f[2]) && restricted(f[4])) { expr = "0 " + expr; dialect = "spring"; andNote = "APScheduler"; }
  }
  if (dialect === "celery") {
    dialect = "cron";
    const f = expr.split(/\s+/);
    if (f.length === 5 && restricted(f[2]) && restricted(f[4])) { expr = "0 " + expr; dialect = "spring"; andNote = "Celery"; }
  }
  let pg = false;
  if (dialect === "pgcron") {
    dialect = "cron"; pg = true;
    const f = expr.split(/\s+/);
    if (f.length === 5 && f[2] === "$") { f[2] = "L"; expr = f.join(" "); r.notes.push('"$" in day-of-month = the last day of the month (pg_cron).'); }
  }
  if (find.seconds) r.notes.push(`Also a seconds field: second=${find.seconds}.`);
  if (r.zone && !validTz(r.zone)) { r.errors.push(`Unknown time zone "${r.zone}". Use an IANA name like America/New_York.`); r.zone = null; }
  else if (r.zone && !/\//.test(r.zone) && !/^(UTC|GMT|Etc\/UTC)$/i.test(r.zone)) r.warnings.push(`"${r.zone}" is an abbreviation or legacy alias, not a location; it may not follow daylight saving the way you expect. Prefer an IANA name like America/New_York.`);
  let x;
  try { x = explain(expr, { dialect }); } catch (e) { r.errors.push(`Invalid: ${e.message}.`); return r; }
  r.description = x.description;
  for (const w of x.warnings) {
    if (/^Seconds field/.test(w)) r.notes.push(w);
    else if (/^Spring checks BOTH/.test(w) && andNote) r.notes.push(`${andNote} requires BOTH day fields to match (day-of-month AND day-of-week), unlike crontab, which runs when either matches. The meaning below follows ${andNote}.`);
    else if ((pg || find.platform === "APScheduler") && /^L, W and # are extensions/.test(w)) continue;
    else if (!/^Read as (Quartz|Spring)/.test(w)) r.warnings.push(w);
  }
  platformChecks(r, find, expr, x);
  addRuns(r, expr, dialect, r.zone || "UTC", now, !r.zone, count);
  if (x.fields.second && x.fields.second.length > 1) r.interval = null;
  if (viewTz && r.runs && r.runs[0]) r.next_local = nextRuns(expr, { tz: viewTz, count: 1, dialect, after: new Date(now).toISOString() }).runs[0]?.local;
  return r;
}

function addRuns(r, expr, dialect, tz, now, assumed, count = 100) {
  try {
    const n = nextRuns(expr, { tz, count, dialect, after: new Date(now).toISOString() });
    r.runs = n.runs.map(x => x.unix);
    r.next = n.runs[0] ? n.runs[0].utc : null;
    if (tz !== "UTC") r.next_in_zone = n.runs[0] ? n.runs[0].local : null;
    if (assumed) r.zone_assumed = "UTC";
    r.interval = n.interval || null;
    if (n.never) r.errors.push(n.never);
    if (n.dst_notes) r.notes.push(n.dst_notes[0]);
  } catch (e) { r.errors.push(e.message); }
}

function platformChecks(r, find, expr, x) {
  const f = x.fields, perDay = (f.minute.length) * (f.hour.length);
  if (find.platform === "Vercel cron" && perDay > 1) r.warnings.push("On Vercel's Hobby plan a cron job may run at most once a day (and anywhere within the hour); this schedule needs a Pro plan.");
  if (find.platform === "Cloudflare Workers" && /\d/.test(expr.split(/\s+/)[4] || "")) r.notes.push("Cloudflare numbers weekdays 1-7 starting Sunday (1 = SUN), unlike crontab's 0 = Sunday.");
  if (/^crontab/.test(find.platform) && find.command && /(^|[^\\])%/.test(find.command)) r.errors.push('Unescaped % in the command: cron turns % into a newline and feeds the rest to stdin, so the command is cut off there (e.g. date +%F). Escape it as \\%.');
  if (/^crontab/.test(find.platform) && find.command && !find.mailto && !/>|\|\s*logger/.test(find.command)) r.notes.push("Output isn't redirected: cron mails it to the user, or drops it if no mailer is set up. Add >> /path/log 2>&1 to keep it.");
  if (find.platform === "Kubernetes CronJob" && f.minute.length * f.hour.length >= 1440 / 1) r.notes.push("Runs every minute: check concurrencyPolicy (Allow by default) so slow jobs don't pile up.");
}

// Moments where several jobs start in the same minute (next 7 days, UTC). Ignores jobs that run more often than hourly.
export function collisions(results, now = Date.now()) {
  const until = now / 1000 + 7 * 86400, byMin = new Map();
  for (const r of results) {
    if (!r.runs || r.runs.length < 1) continue;
    const gaps = r.runs.slice(1).map((t, i) => t - r.runs[i]);
    if (gaps.length && Math.min(...gaps) < 3600) continue;
    for (const t of r.runs) if (t < until) {
      const k = new Date(t * 1000).toISOString().slice(11, 16);
      if (!byMin.has(k)) byMin.set(k, new Set());
      byMin.get(k).add(`${r.file}:${r.line}`);
    }
  }
  return [...byMin].filter(([, s]) => s.size >= 3).map(([utc, s]) => ({ utc, count: s.size, jobs: [...s] })).sort((a, b) => b.count - a.count).slice(0, 5);
}
