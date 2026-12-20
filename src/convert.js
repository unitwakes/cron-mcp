// Convert a standard 5-field cron expression into the schedule syntax of other systems:
// systemd OnCalendar, AWS EventBridge cron(), Quartz (Java), Spring @Scheduled. Plus per-platform gotchas.
// The tricky part is day-of-month + day-of-week: standard cron ORs them when both are restricted,
// systemd ANDs them, and EventBridge/Quartz don't allow both at all. In that case we emit two schedules.
import { hasExtensions, parseCron } from "./cron.js";
import { explain } from "./explain.js";

const MACROS = { "@hourly": "0 * * * *", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@weekly": "0 0 * * 0", "@monthly": "0 0 1 * *", "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *" };
const SYSD_DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const AWS_DOW = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const sorted = set => [...set].sort((a, b) => a - b);
const pad = n => String(n).padStart(2, "0");

// Render a set of values. full → "*"; evenly spaced to the end → "start/step"; else lists with ranges.
export function render(vals, lo, hi, { sep = "-", label = String, steps = true } = {}) {
  if (vals.length === hi - lo + 1) return "*";
  if (steps && vals.length >= 3) {
    const s = vals[1] - vals[0];
    if (s > 1 && vals.every((v, i) => !i || v - vals[i - 1] === s) && hi - vals[vals.length - 1] < s) return `${label(vals[0])}/${s}`;
  }
  const out = [];
  for (let i = 0; i < vals.length; i++) {
    let j = i;
    while (j + 1 < vals.length && vals[j + 1] === vals[j] + 1) j++;
    if (j - i >= 2) out.push(`${label(vals[i])}${sep}${label(vals[j])}`);
    else for (let k = i; k <= j; k++) out.push(label(vals[k]));
    i = j;
  }
  return out.join(",");
}

const ALL_DAYS = { dom: [...Array(31)].map((_, i) => i + 1), dow: [0, 1, 2, 3, 4, 5, 6] };

// Split into "day rules" that are each an AND of (dom set, dow set). Standard cron's OR case becomes two rules.
function dayRules(c) {
  const dom = sorted(c.dom.set), dow = sorted(c.dow.set);
  if (!c.dom.star && !c.dow.star) return [{ dom, dow: ALL_DAYS.dow }, { dom: ALL_DAYS.dom, dow }];
  return [{ dom, dow }];
}

function systemd(c, r) {
  // systemd weeks run Mon..Sun and it rejects ranges that wrap (Sun..Tue), so render in Monday-first order.
  const monFirst = r.dow.map(d => (d + 6) % 7).sort((a, b) => a - b);
  const dow = r.dow.length === 7 ? "" : render(monFirst, 0, 6, { sep: "..", label: i => SYSD_DOW[(i + 1) % 7], steps: false }) + " ";
  const p = (vals, lo, hi) => render(vals, lo, hi, { sep: "..", label: pad });
  return `${dow}*-${p(sorted(c.mon.set), 1, 12)}-${p(r.dom, 1, 31)} ${p(sorted(c.hour.set), 0, 23)}:${p(sorted(c.min.set), 0, 59)}:00`;
}

// EventBridge / Quartz share field syntax: exactly one of day-of-month / day-of-week must be "?".
function awsFields(c, r) {
  const dowR = r.dow.length === 7 ? "*" : render(r.dow, 0, 6, { label: d => AWS_DOW[d], steps: false });
  let dom = render(r.dom, 1, 31), dow = dowR;
  if (dow === "*") dow = "?";
  else if (dom === "*") dom = "?";
  else return null; // both restricted inside one rule: not expressible (only happens for */N day-of-month + weekday)
  return [render(sorted(c.min.set), 0, 59), render(sorted(c.hour.set), 0, 23), dom, render(sorted(c.mon.set), 1, 12), dow];
}

export function convert(expr) {
  const raw = String(expr || "").trim();
  const norm = MACROS[raw.toLowerCase()] || raw.replace(/\s+/g, " ");
  const c = parseCron(raw);
  if (hasExtensions(c)) throw new Error("this tool works on standard 5-field cron; L, W and # (Quartz/AWS/Cloudflare extensions) have no plain-cron equivalent. explain_cron and next_runs read them");
  const rules = dayRules(c);
  const split = rules.length > 1;
  const notes = [];
  if (split) notes.push("Standard cron runs when day-of-month OR day-of-week matches. systemd would AND them, and EventBridge/Quartz allow only one, so this needs two schedules (two OnCalendar= lines in one .timer; two rules or triggers elsewhere).");
  const aws = rules.map(r => awsFields(c, r));
  const out = {
    expression: raw,
    description: explain(raw).description,
    warnings: explain(raw).warnings,
    crontab: norm,
    systemd: { OnCalendar: rules.map(r => systemd(c, r)) },
    eventbridge: aws.every(Boolean) ? aws.map(f => `cron(${f.join(" ")} *)`) : null,
    quartz: aws.every(Boolean) ? aws.map(f => `0 ${f.join(" ")}`) : null,
    spring: split ? null : `0 ${norm}`,
    // Cloudflare numbers weekdays 1-7 from Sunday, so standard numeric weekdays shift by one: always emit names.
    cloudflare: split ? null : norm.split(" ").slice(0, 4).concat(c.dow.star && norm.split(" ")[4] === "*" ? "*" : render(sorted(c.dow.set), 0, 6, { label: d => AWS_DOW[d], steps: false })).join(" "),
    notes,
  };
  if (!out.eventbridge) notes.push("EventBridge/Quartz can't combine a day-of-month step with a weekday; use the weekday rule and check the date in the job.");
  if (c.dow.set.size < 7 && /\d/.test(norm.split(" ")[4])) notes.push("Cloudflare Workers number weekdays 1-7 starting at Sunday (not 0-6), so the Cloudflare version uses day names.");
  if (split) notes.push("Spring's @Scheduled cron requires every field to match (AND), so use two @Scheduled annotations, one per day rule.");
  out.systemd.timer = `[Timer]\n${out.systemd.OnCalendar.map(s => `OnCalendar=${s}`).join("\n")}\nPersistent=true`;
  return out;
}

// Where the same expression runs, and what bites people there. Short, factual, platform-specific.
export const PLATFORMS = [
  { name: "crontab (Linux: cronie, Vixie cron)", tip: "Uses the machine's local time zone. cronie also understands CRON_TZ=Area/City on the line before the job. A literal % in the command must be escaped as \\%. Jobs run with a minimal PATH, so use absolute paths." },
  { name: "GitHub Actions", tip: "on.schedule.cron uses this 5-field syntax. It is evaluated in UTC unless you add timezone: \"America/New_York\" (any IANA name) next to cron: (supported since March 2026; DST handled for you). The shortest interval is 5 minutes, runs are often delayed under load (a backlog builds at the top of each hour and clears by the second half, so pick a minute like :47 of the previous hour), and schedules in public repos are disabled after 60 days without repository activity." },
  { name: "Kubernetes CronJob", tip: "spec.schedule takes this 5-field syntax (macros like @hourly work too). Set spec.timeZone (e.g. \"America/New_York\") for a local-time schedule; without it the controller's time zone is used. CRON_TZ= inside the schedule is not supported." },
  { name: "Cloudflare Workers cron triggers", tip: "5-field syntax, always UTC. Careful: weekdays are 1-7 = Sunday-Saturday, not 0-6, so \"0 9 * * 1-5\" runs Sunday to Thursday there. Use names (MON-FRI). Also accepts Quartz-style L, W and #. New or changed triggers can take up to 15 minutes to propagate." },
  { name: "systemd timers", tip: "Use the OnCalendar= line(s) above in a .timer unit. You can append a time zone (e.g. \"... 09:00:00 Europe/Berlin\"). Persistent=true runs a missed job at boot. Check any expression with: systemd-analyze calendar --iterations=5 '<expr>'." },
  { name: "AWS EventBridge", tip: "6 fields (with year) wrapped in cron(...), one day field must be ?, days of week are 1-7 = SUN-SAT. EventBridge rules run in UTC; EventBridge Scheduler accepts a time zone." },
];
