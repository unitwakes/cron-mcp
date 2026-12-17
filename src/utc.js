// Turn a cron schedule written in local time into the UTC schedule(s) a UTC-only scheduler needs
// (Cloudflare Workers, Vercel, EventBridge rules, a server whose crontab runs in UTC).
// With DST the UTC line changes twice a year, so we return one set of lines per offset period,
// plus an all-year option: fire at every candidate UTC time and let a one-line guard drop the wrong ones.
import { hasExtensions, parseCron, tzOffset, validTz } from "./cron.js";
import { render, convert } from "./convert.js";
import { explain } from "./explain.js";

const MACROS = { "@hourly": "0 * * * *", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@weekly": "0 0 * * 0", "@monthly": "0 0 1 * *", "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *" };
// Plain-cron rendering: "0/15" isn't valid in every cron, "*/15" or "5-59/15" is.
const cr = (vals, lo, hi, o) => render(vals, lo, hi, o).replace(/^(\d+)\/(\d+)$/, (_, a, st) => (+a === lo ? `*/${st}` : `${a}-${hi}/${st}`));
const sorted = set => [...set].sort((a, b) => a - b);
const pad = n => String(n).padStart(2, "0");
const fmtOff = s => `${s < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(s) / 3600))}:${pad(Math.abs(s) % 3600 / 60)}`;
const iso = t => new Date(t * 1000).toISOString().replace(".000", "");

// Offset periods for the 12 months after `from` (unix s): [{offset, from, until}], transitions found to the minute.
export function periods(tz, from) {
  const end = from + 366 * 86400, out = [];
  let cur = tzOffset(tz, from), start = from;
  for (let t = from; t < end; t += 86400) {
    const o = tzOffset(tz, t + 86400);
    if (o === cur) continue;
    let lo = t, hi = t + 86400; // offset(lo) = cur, offset(hi) = o
    while (hi - lo > 60) { const mid = lo + Math.floor((hi - lo) / 120) * 60; if (tzOffset(tz, mid) === cur) lo = mid; else hi = mid; }
    hi = Math.floor(hi / 60) * 60; // transitions happen on whole minutes; `from` may not be minute-aligned
    out.push({ offset: cur, from: start, until: hi });
    cur = o; start = hi;
  }
  out.push({ offset: cur, from: start, until: null });
  return out;
}

// Shift every local (hour, minute) by -offset. Returns UTC cron lines (strings) or throws a reason string.
function shift(c, off) {
  const offMin = off / 60, groups = new Map(); // key: dayShift|minuteGroup → {hours:Set, mins:Set, day}
  const byMin = new Map();
  for (const m of sorted(c.min.set)) {
    const um = (((m - offMin) % 60) + 60) % 60, carry = Math.floor((m - offMin - um) / 60); // hours to add
    if (!byMin.has(carry)) byMin.set(carry, []);
    byMin.get(carry).push(um);
  }
  for (const [carry, mins] of byMin) for (const h of sorted(c.hour.set)) {
    const total = h + carry, uh = ((total % 24) + 24) % 24, day = Math.floor(total / 24);
    const key = `${day}|${mins.join(",")}`;
    if (!groups.has(key)) groups.set(key, { day, mins, hours: [] });
    groups.get(key).hours.push(uh);
  }
  const daysAll = c.dom.star && c.dow.star, notes = new Set(), lines = [];
  // When every day matches, the day shift doesn't matter: merge groups that differ only by it.
  const merged = new Map();
  for (const g of groups.values()) {
    const key = daysAll ? `0|${g.mins.join(",")}` : `${g.day}|${g.mins.join(",")}`;
    if (!merged.has(key)) merged.set(key, { day: daysAll ? 0 : g.day, mins: g.mins, hours: [] });
    merged.get(key).hours.push(...g.hours);
  }
  const monF = cr(sorted(c.mon.set), 1, 12);
  for (const g of merged.values()) {
    const minF = cr([...new Set(g.mins)].sort((a, b) => a - b), 0, 59), hourF = cr([...new Set(g.hours)].sort((a, b) => a - b), 0, 23);
    let domF = "*", dowF = "*";
    if (!c.dom.star) {
      const d = sorted(c.dom.set).map(x => x + g.day);
      if (g.day !== 0 && (d.some(x => x < 1 || x > 28) || monF !== "*")) throw "a day-of-month that crosses a month boundary in UTC (e.g. local 1st at 00:30 east of UTC is the last day of the previous month in UTC), which cron can't express";
      domF = cr(d, 1, 31);
    } else if (c.dom.set.size < 31) domF = cr(sorted(c.dom.set), 1, 31); // "*/2"
    if (!c.dow.star || c.dow.set.size < 7) {
      if (!c.dom.star && !c.dow.star && g.day !== 0) throw "both day-of-month and day-of-week set, shifted across midnight";
      dowF = render(sorted(c.dow.set).map(x => (((x + g.day) % 7) + 7) % 7).sort((a, b) => a - b), 0, 6, { steps: false });
    }
    if (g.day !== 0 && c.mon.set.size < 12) notes.add("In UTC some runs land on the neighbouring day, so on the first/last day of a month the month field can be off by one.");
    lines.push(`${minF} ${hourF} ${domF} ${monF} ${dowF}`);
  }
  return { lines, notes: [...notes] };
}

export function toUtc(expr, tz, { after } = {}) {
  if (!tz || !validTz(tz)) throw new Error(`unknown time zone "${tz}" (use an IANA name like America/New_York)`);
  const raw = String(expr || "").trim(), c = parseCron(raw);
  if (hasExtensions(c)) throw new Error("this tool works on standard 5-field cron; L, W and # (Quartz/AWS/Cloudflare extensions) have no plain-cron equivalent. explain_cron and next_runs read them");
  const from = Math.floor((after ? Date.parse(after) : Date.now()) / 60000) * 60;
  if (!Number.isFinite(from)) throw new Error(`bad "after" time "${after}"`);
  const ps = periods(tz, from), notes = [];
  const offsets = [...new Set(ps.map(p => p.offset))];
  const byOff = new Map();
  for (const o of offsets) { try { byOff.set(o, shift(c, o)); } catch (reason) { byOff.set(o, { lines: null, notes: [], reason }); } }
  const cf = line => convert(line).cloudflare;
  const out = {
    expression: raw, tz, description: explain(raw).description.replace(/\.$/, `, ${tz} time.`),
    dst: offsets.length > 1,
    periods: ps.map(p => {
      const s = byOff.get(p.offset);
      return { utc_offset: fmtOff(p.offset), from: iso(p.from), until: p.until ? iso(p.until) : null, utc_cron: s.lines, cloudflare: s.lines && s.lines.map(cf) };
    }),
    notes,
  };
  for (const s of byOff.values()) { if (s.reason) notes.push(`Can't convert exactly: ${s.reason}. Use a scheduler with a time-zone setting (see native) or run daily and check the date in the job.`); notes.push(...s.notes); }
  notes.splice(0, notes.length, ...new Set(notes));
  if (offsets.length > 1 && [...byOff.values()].every(s => s.lines)) {
    const all = [...new Set([...byOff.values()].flatMap(s => s.lines))];
    const wholeHours = offsets.every(o => (o - offsets[0]) % 3600 === 0);
    const wanted = wholeHours ? sorted(c.hour.set).map(pad) : sorted(c.hour.set).flatMap(h => sorted(c.min.set).map(m => `${pad(h)}:${pad(m)}`));
    const fmt = wholeHours ? "%H" : "%H:%M";
    out.all_year = {
      utc_cron: all,
      cloudflare: all.map(cf),
      guard: wanted.length === 1
        ? `[ "$(TZ=${tz} date +${fmt})" = "${wanted[0]}" ] || exit 0`
        : `case "$(TZ=${tz} date +${fmt})" in ${wanted.join("|")}) ;; *) exit 0 ;; esac`,
      js_guard: `if (!${JSON.stringify(wanted.map(String))}.includes(new Intl.DateTimeFormat("en-GB", { timeZone: ${JSON.stringify(tz)}, hour: "2-digit"${wholeHours ? "" : ", minute: \"2-digit\""}, hourCycle: "h23" }).format(new Date()))) return;`,
      how: "Schedule all of these UTC lines; every run first checks the local hour in the job and exits if it isn't a wanted one. Right all year, no edits at DST changes. Costs one wasted no-op run per wanted time.",
    };
    notes.push(`${tz} changes its UTC offset during the year (${offsets.map(fmtOff).join(" / ")}), so a UTC-only scheduler needs a different line in each period: edit it on the dates in "periods", or use all_year with its guard.`);
  }
  if (c.min.set.size === 60 || (sorted(c.hour.set).length === 24 && offsets.every(o => o % 3600 === 0))) notes.push("This schedule runs every hour, so it's the same in UTC except for the day/month fields.");
  out.native = {
    github_actions: `on:\n  schedule:\n    - cron: "${raw}"\n      timezone: "${tz}"`,
    kubernetes: `spec:\n  schedule: "${raw}"\n  timeZone: "${tz}"`,
    cronie: `CRON_TZ=${tz}\n${raw} /path/to/job`,
    systemd: convert(raw).systemd.OnCalendar.map(s => `OnCalendar=${s} ${tz}`).join("\n"),
    eventbridge_scheduler: `ScheduleExpressionTimezone: ${tz}`,
  };
  notes.push("If your scheduler takes a time zone (GitHub Actions since March 2026, Kubernetes 1.27+, cronie's CRON_TZ, systemd, EventBridge Scheduler, Google Cloud Scheduler), use the native setting instead; DST is then handled for you. Cloudflare Workers cron triggers, Vercel cron and EventBridge rules are UTC-only.");
  return out;
}
