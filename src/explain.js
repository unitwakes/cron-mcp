// Explain a 5-field cron expression in English and list its next runs in any IANA time zone,
// handling DST gaps (a local time that doesn't exist) and overlaps (a local time that happens twice).
import { parseCron, nextCron, tzOffset, validTz, hasExtensions } from "./cron.js";
import { normalize } from "./dialect.js";

// Parse any supported dialect into the engine's form (+ years, Spring AND rule).
export function parseAny(expr, dialect) {
  const n = normalize(expr, dialect);
  let c;
  try { c = parseCron(n.cron5); } catch (e) {
    if (n.dialect === "cron") throw e;
    throw new Error(`${e.message} (read as ${n.label}; weekday numbers in this message use 0 = Sunday)`);
  }
  if (n.years) c.years = n.years;
  if (n.andDays) c.and = true;
  return { c, n };
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MACROS = { "@hourly": "0 * * * *", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@weekly": "0 0 * * 0", "@monthly": "0 0 1 * *", "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *" };
const DAYS_IN = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const pad = n => String(n).padStart(2, "0");
const sorted = set => [...set].sort((a, b) => a - b);

// Collapse [1,2,3,5] into "1-3, 5" style runs, with a label function.
function runs(vals, label = String, joiner = "–", conj = " and ") {
  const out = [];
  for (let i = 0; i < vals.length; i++) {
    let j = i;
    while (j + 1 < vals.length && vals[j + 1] === vals[j] + 1) j++;
    if (j - i >= 2) out.push(`${label(vals[i])}${joiner}${label(vals[j])}`);
    else for (let k = i; k <= j; k++) out.push(label(vals[k]));
    i = j;
  }
  return list(out, conj);
}
const list = (a, conj = " and ") => (a.length <= 1 ? a.join("") : a.slice(0, -1).join(", ") + conj + a[a.length - 1]);

// Evenly spaced set → step (e.g. minutes 0,15,30,45 → 15), else null.
function stepOf(vals, lo, hi) {
  if (vals.length < 3) return null;
  const s = vals[1] - vals[0];
  if (!vals.every((v, i) => i === 0 || v - vals[i - 1] === s)) return null;
  return { step: s, start: vals[0], full: vals[0] - lo < s && hi - vals[vals.length - 1] < s };
}

function timePart(c) {
  const m = sorted(c.min.set), h = sorted(c.hour.set);
  const allH = h.length === 24, allM = m.length === 60;
  if (allM && allH) return "every minute";
  if (allM) return `every minute during hour${h.length > 1 ? "s" : ""} ${runs(h, pad)}`;
  const ms = stepOf(m, 0, 59);
  if (allH) {
    if (ms && ms.full) return ms.start === 0 ? `every ${ms.step} minutes` : `every ${ms.step} minutes starting at minute ${ms.start}`;
    return m.length === 1 ? `at minute ${m[0]} of every hour` : `at minutes ${runs(m)} of every hour`;
  }
  if (h.length * m.length <= 6) return "at " + list(h.flatMap(x => m.map(y => `${pad(x)}:${pad(y)}`)));
  const hs = stepOf(h, 0, 23);
  const hours = hs && hs.full ? `every ${hs.step} hours${hs.start ? ` from ${pad(hs.start)}:00` : ""}` : h.length === 1 ? `between ${pad(h[0])}:00 and ${pad(h[0])}:59` : `during hours ${runs(h, pad)}`;
  if (m.length === 1) return `at minute ${m[0]}, ${hours}`;
  if (ms && ms.full) return `every ${ms.step} minutes, ${hours}`;
  return `at minutes ${runs(m)}, ${hours}`;
}

function dayPart(c) {
  const dom = sorted(c.dom.set), mon = sorted(c.mon.set), dow = sorted(c.dow.set);
  const parts = [];
  const ORD = ["", "first", "second", "third", "fourth", "fifth"];
  const spTxt = x => x.kind === "L" ? "the last day of the month" : x.kind === "L-" ? `${x.n} day${x.n === 1 ? "" : "s"} before the last day of the month`
    : x.kind === "LW" ? "the last weekday (Monday–Friday) of the month" : x.kind === "W" ? `the weekday (Monday–Friday) nearest day ${x.n} of the month`
    : x.kind === "dL" ? `the last ${DOW[x.w]} of the month` : `the ${ORD[x.k]} ${DOW[x.w]} of the month`;
  const domParts = [...(dom.length ? [`day${dom.length > 1 ? "s" : ""} ${runs(dom)} of the month`] : []), ...c.dom.specials.map(spTxt)];
  const domTxt = `on ${list(domParts, " and on ")}`;
  const dowSp = c.dow.specials.map(spTxt);
  const dowTxt0 = dow.length === 5 && dow.join() === "1,2,3,4,5" ? "on weekdays (Monday–Friday)"
    : dow.length === 2 && dow.join() === "0,6" ? "on weekends" : dow.length ? `on ${runs(dow, d => DOW[d])}` : "";
  const dowTxt = [dowTxt0, ...dowSp.map(t => "on " + t)].filter(Boolean).join(" and ");
  // c.dom.star / c.dow.star decide OR vs AND (Vixie: "*/2" counts as star); what to SAY depends on the actual sets.
  const domAll = dom.length === 31, dowAll = dow.length === 7;
  if (!c.and && !c.dom.star && !c.dow.star) parts.push(`${domTxt} OR ${dowTxt}`);
  else if (!domAll && !dowAll) {
    const which = dowSp.length ? (dow.length ? "a " + runs(dow, d => DOW[d], "–", " or ") + " or " : "") + dowSp.join(" or ")
      : dow.join() === "1,2,3,4,5" ? "a weekday" : dow.join() === "0,6" ? "a Saturday or Sunday" : "a " + runs(dow, d => DOW[d], "–", " or ");
    parts.push(`${domTxt}, but only if it's ${which}`);
  }
  else if (!domAll) parts.push(domTxt);
  else if (!dowAll) parts.push(dowTxt);
  if (mon.length < 12) parts.push(`in ${runs(mon, x => MON[x - 1])}`);
  return parts.join(", ");
}

export function explain(expr, { dialect } = {}) {
  const raw = String(expr || "").trim();
  const { c, n } = parseAny(raw, dialect); // throws with a readable message
  const norm = MACROS[n.cron5.toLowerCase()] || n.cron5.replace(/\s+/g, " ");
  const f = norm.split(" ");
  const warnings = [...n.warnings];
  if (hasExtensions(c) && n.dialect === "cron") warnings.push("L, W and # are extensions: Cloudflare, Quartz, Spring and AWS accept them; standard crontab (cronie, Vixie), GitHub Actions and Kubernetes reject them.");
  if (hasExtensions(c) && n.dialect === "cron" && /\d/.test(f[4])) warnings.push(`Weekday numbers read as standard cron (0 = Sunday). Cloudflare numbers them 1-7 from Sunday, so there "${f[4]}" means something else: pass dialect "cloudflare", or use names (MON, FRI).`);
  if (!c.and && !c.dom.star && !c.dow.star)
    warnings.push(`Both day-of-month (${f[2]}) and day-of-week (${f[4]}) are set, so standard cron runs when EITHER matches, not both. For "the first Monday", use day-of-week plus a date check inside the job.`);
  const doms = sorted(c.dom.set), mons = sorted(c.mon.set);
  if (!c.and && !c.dom.star && doms.length === 31 && (c.dow.set.size < 7 || c.dow.specials.length)) warnings.push(`Day-of-month ${f[2]} covers every day, and because neither day field starts with *, cron runs when EITHER matches: this runs every day, not just on the listed weekdays. Use * for day-of-month.`);
  if (!c.dom.star && doms.length && doms.length < 31) {
    const never = mons.filter(m => doms.every(d => d > DAYS_IN[m - 1]));
    const short = mons.filter(m => doms.some(d => d > DAYS_IN[m - 1]) && !never.includes(m));
    if (never.length && c.dow.star) warnings.push(`Never runs in ${list(never.map(m => MON[m - 1]))}: ${never.length > 1 ? "those months don't" : "that month doesn't"} have day ${list(doms.filter(d => d > 28).map(String))}.`);
    const skips = doms.filter(d => d > 28).map(d => [d, mons.filter(m => d > DAYS_IN[m - 1] && !never.includes(m))]).filter(([, ms]) => ms.length);
    if (skips.length && c.dow.star) warnings.push(`Skipped in shorter months: ${skips.map(([d, ms]) => `day ${d} in ${list(ms.map(m => MON[m - 1]))}`).join("; ")}.`);
    if (doms.includes(29) && mons.includes(2) && c.dow.star) warnings.push("Feb 29 only exists in leap years.");
  }
  for (const [i, name, hi] of [[0, "minute", 60], [1, "hour", 24]]) {
    const m = f[i].match(/^\*\/(\d+)$/);
    if (m && +m[1] < hi && hi % +m[1] !== 0) warnings.push(`*/${m[1]} in the ${name} field restarts at 0 every ${name === "minute" ? "hour" : "day"}, so the gap around the wrap is shorter than ${m[1]} (${hi % +m[1]} ${name}s).`);
  }
  {
    const m = f[2].match(/^(\*|\d+|\d+-31)\/(\d+)$/), n = m && +m[2];
    if (n > 1 && n <= 30 && mons.length === 12 && doms.length > 1 && doms[0] <= 2 * n && c.dow.set.size === 7) {
      const lens = [...new Set(mons.flatMap(mo => mo === 2 ? [28, 29] : [DAYS_IN[mo - 1]]))];
      const gaps = [...new Set(lens.filter(D => doms[0] <= D).map(D => D - Math.max(...doms.filter(d => d <= D)) + doms[0]))].sort((a, b) => a - b);
      if (gaps.some(g => g !== n)) warnings.push(`${f[2]} in day-of-month is not "every ${n} days": it restarts on the 1st of each month, so the gap from a month's last run to the next month's first run is ${list(gaps.map(g => g === 1 ? "1 day (two days in a row)" : g + " days"))}, depending on the month's length. For a true ${n}-day cycle, run daily and let the job check the day number (e.g. [ $(( $(date +\\%s) / 86400 \\% ${n} )) -eq 0 ] && job).`);
    }
    const w = f[4].match(/^\*\/(\d+)$/), k = w && +w[1];
    if (k > 1 && k < 7 && 7 % k !== 0) warnings.push(`*/${k} in day-of-week restarts every Sunday, so it's not "every ${k} days": ${runs(sorted(c.dow.set), d => DOW[d])}, then Sunday again right after Saturday.`);
    const mm = f[3].match(/^\*\/(\d+)$/), q = mm && +mm[1];
    if (q > 1 && q < 12 && 12 % q !== 0) warnings.push(`*/${q} in the month field restarts every January, so the gap around the year boundary is ${13 - Math.max(...mons)} month${13 - Math.max(...mons) > 1 ? "s" : ""}, not ${q}.`);
  }
  ["minute", "hour", "day-of-month", "month", "day-of-week"].forEach((name, i) => {
    const span = [59, 23, 30, 11, 6][i];
    for (const m of f[i].matchAll(/\/(\d+)/g)) if (+m[1] > span) warnings.push(`Step /${m[1]} in the ${name} field is larger than the field's range, so it only matches the start value once per cycle. Cron can't express "every ${m[1]} ${name.replace("day-of-", "")}s" across that boundary.`);
  });
  if (/(^|[,\-\s])7($|[,\-])/.test(f[4])) warnings.push("Day-of-week 7 means Sunday (same as 0).");
  if (c.min.set.size === 60 && c.hour.set.size < 24 && f[0] === "*") warnings.push(`Minute is "*", so this runs every minute during the listed hours, ${c.hour.set.size * 60} times a day. If you meant once, set the minute (e.g. "0 ${f.slice(1).join(" ")}").`);
  const day = dayPart(c);
  let description = timePart(c) + (day ? ", " + day : day);
  if (n.seconds) description = description.replace(/^at /i, `at second${n.seconds.length > 1 ? "s" : ""} ${runs(n.seconds)} past `).replace(/^every /i, `at second${n.seconds.length > 1 ? "s" : ""} ${runs(n.seconds)} of every `);
  if (n.years) description += `, only in ${runs([...n.years].sort((a, b) => a - b))}`;
  const out = {
    expression: raw,
    ...(n.dialect !== "cron" ? { dialect: n.dialect, read_as: n.label } : {}),
    normalized: norm,
    description: description.replace(/^./, s => s.toUpperCase()) + ".",
    fields: {
      minute: sorted(c.min.set), hour: sorted(c.hour.set), day_of_month: doms.length === 31 ? "*" : doms,
      month: c.mon.set.size === 12 ? "*" : mons, day_of_week: c.dow.set.size === 7 ? "*" : sorted(c.dow.set),
      ...(n.seconds ? { second: n.seconds } : {}), ...(n.years ? { year: [...n.years].sort((a, b) => a - b) } : {}),
      ...(hasExtensions(c) ? { special: [...c.dom.specials, ...c.dow.specials].map(x => x.kind === "#" ? `${x.w}#${x.k}` : x.kind === "dL" ? `${x.w}L` : x.kind === "L-" ? `L-${x.n}` : x.kind === "W" ? `${x.n}W` : x.kind) } : {}),
    },
    warnings,
  };
  if (n.dialect !== "cron") out.normalized_note = "normalized = the same days and times as 5-field cron, weekdays 0 = Sunday (seconds and years dropped)";
  return out;
}

const iso = t => new Date(t * 1000).toISOString().replace(".000Z", "Z");
function localStr(t, tz) {
  const off = tzOffset(tz, t);
  const d = new Date((t + off) * 1000);
  const sign = off < 0 ? "-" : "+", a = Math.abs(off);
  return `${d.toISOString().slice(0, 16).replace("T", " ")} (UTC${sign}${pad(Math.floor(a / 3600))}:${pad(Math.floor((a % 3600) / 60))})`;
}

// Real instants (unix s) whose wall-clock time in tz equals `local` (unix s, read as wall clock). 0, 1 or 2 results.
function instantsFor(local, tz) {
  const offs = new Set([tzOffset(tz, local - 86400), tzOffset(tz, local), tzOffset(tz, local + 86400)]);
  return [...offs].map(o => local - o).filter(t => tzOffset(tz, t) === local - t).sort((a, b) => a - b);
}

export function nextRuns(expr, { tz = "UTC", count = 5, after, dialect } = {}) {
  tz = tz || "UTC";
  if (!validTz(tz)) throw new Error(`unknown time zone "${tz}" (use an IANA name like Europe/Berlin or America/New_York)`);
  const { c } = parseAny(String(expr || ""), dialect);
  count = Math.min(Math.max(parseInt(count, 10) || 5, 1), 100);
  let start = after ? Math.floor(Date.parse(after) / 1000) : Math.floor(Date.now() / 1000);
  if (!Number.isFinite(start)) throw new Error(`can't parse "after" (${after}); use ISO 8601 like 2027-03-28T00:00:00Z`);
  const runsOut = [], notes = [];
  let local = start + tzOffset(tz, start) - 60; // wall clock "now", minus a minute so nextCron includes the current minute+1
  for (let guard = 0; runsOut.length < count && guard < count + 50; guard++) {
    const next = nextCron(c, local);
    if (next == null) break;
    local = next;
    const inst = instantsFor(next, tz).filter(t => t > start);
    const wall = new Date(next * 1000).toISOString().slice(0, 16).replace("T", " ");
    if (!inst.length) {
      if (instantsFor(next, tz).length === 0) notes.push(`${wall} doesn't exist in ${tz} (DST gap, clocks jump forward). Vixie cron/cronie run such jobs right after the jump; systemd timers and some schedulers skip them.`);
      continue;
    }
    if (inst.length === 2) notes.push(c.hour.star
      ? `${wall} happens twice in ${tz} (DST overlap, clocks go back). Listed once here; since the hour field is a wildcard, Vixie cron/cronie also run it in the repeated hour.`
      : `${wall} happens twice in ${tz} (DST overlap, clocks go back). Vixie cron/cronie run fixed-time jobs once, at the first occurrence (listed here).`);
    runsOut.push({ utc: iso(inst[0]), local: localStr(inst[0], tz), weekday: DOW[new Date(next * 1000).getUTCDay()], unix: inst[0] });
  }
  const out = { expression: String(expr).trim(), tz, after: iso(start), runs: runsOut };
  if (!runsOut.length) out.never = "No run in the next 5 years. This schedule probably never fires (e.g. Feb 30).";
  if (notes.length) out.dst_notes = notes;
  if (runsOut.length > 1) {
    const gaps = runsOut.slice(1).map((r, i) => r.unix - runsOut[i].unix);
    const min = Math.min(...gaps), max = Math.max(...gaps);
    const h = s => (s % 86400 === 0 ? `${s / 86400}d` : s % 3600 === 0 ? `${s / 3600}h` : s < 3600 ? (s % 60 === 0 ? `${s / 60}m` : `${s}s`)
      : [[Math.floor(s / 86400), "d"], [Math.floor((s % 86400) / 3600), "h"], [Math.floor((s % 3600) / 60), "m"], [s % 60, "s"]].filter(([v]) => v).map(([v, u]) => v + u).join(" "));
    out.interval = min === max ? `every ${h(min)}` : `between ${h(min)} and ${h(max)} apart`;
  }
  return out;
}
