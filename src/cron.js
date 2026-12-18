// Minimal 5-field cron parser (minute hour day-of-month month day-of-week), evaluated in UTC.
// Supports * , - / and names (jan-dec, sun-sat). Day-of-week 0 and 7 are Sunday.
// If both day fields are restricted, a day matches when EITHER matches (classic cron behaviour).

const NAMES = {
  3: ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"],
  4: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"],
};
const RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
const MACROS = { "@hourly": "0 * * * *", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@weekly": "0 0 * * 0", "@monthly": "0 0 1 * *", "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *" };

function num(s, i) {
  const n = NAMES[i] ? NAMES[i].indexOf(s.toLowerCase()) : -1;
  if (n >= 0) return i === 3 ? n + 1 : n;
  if (s === "") throw new Error(`empty value in field ${["minute", "hour", "day-of-month", "month", "day-of-week"][i]} (negative numbers, stray commas and dangling dashes aren't allowed)`);
  if (!/^\d+$/.test(s)) throw new Error(`bad value "${s}"`);
  return parseInt(s, 10);
}

// Extensions (Quartz, Spring, AWS, Cloudflare; NOT Vixie/cronie/GitHub/Kubernetes):
// day-of-month L, L-n, LW, nW; day-of-week nL (last <weekday>), n#k (k-th <weekday>). Weekday numbers here are Vixie (0 = Sunday).
const lastDay = d => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
function nearestWeekday(y, m, n, last) {
  if (n > last) return null;
  const wd = new Date(Date.UTC(y, m, n)).getUTCDay();
  if (wd === 6) return n === 1 ? 3 : n - 1;
  if (wd === 0) return n === last ? n - 2 : n + 1;
  return n;
}
function special(part, i) {
  if (i === 2) {
    let m;
    if (/^L$/i.test(part)) return { kind: "L", test: d => d.getUTCDate() === lastDay(d) };
    if (/^L-0$/i.test(part)) return { kind: "L", test: d => d.getUTCDate() === lastDay(d) };
    if ((m = part.match(/^L-(\d+)$/i))) { const n = +m[1]; if (n > 30) throw new Error(`"${part}": offset must be 0-30`); return { kind: "L-", n, test: d => d.getUTCDate() === lastDay(d) - n }; }
    if (/^LW$/i.test(part)) return { kind: "LW", test: d => { const L = lastDay(d); return d.getUTCDate() === nearestWeekday(d.getUTCFullYear(), d.getUTCMonth(), L, L); } };
    if ((m = part.match(/^(\d+)W$/i))) { const n = +m[1]; if (n < 1 || n > 31) throw new Error(`"${part}": day must be 1-31`); return { kind: "W", n, test: d => d.getUTCDate() === nearestWeekday(d.getUTCFullYear(), d.getUTCMonth(), n, lastDay(d)) }; }
  }
  if (i === 4) {
    let m;
    if ((m = part.match(/^(\w+?)L$/i)) && m[1]) { const w = num(m[1], 4) % 7; if (w > 6) throw new Error(`bad weekday in "${part}"`); return { kind: "dL", w, test: d => d.getUTCDay() === w && d.getUTCDate() + 7 > lastDay(d) }; }
    if ((m = part.match(/^(\w+)#(\d+)$/))) { const w = num(m[1], 4) % 7, k = +m[2]; if (k < 1 || k > 5) throw new Error(`"${part}": the week number after # must be 1-5`); return { kind: "#", w, k, test: d => d.getUTCDay() === w && Math.ceil(d.getUTCDate() / 7) === k }; }
  }
  return null;
}

function field(src, i) {
  const [lo, hi] = RANGES[i];
  const set = new Set(), specials = [];
  if (src === "?" && (i === 2 || i === 4)) src = "*";
  for (const part of src.split(",")) {
    const sp = (i === 2 || i === 4) && /[LW#]/i.test(part) && !/^[a-z]{3}$/i.test(part) && special(part, i);
    if (sp) { specials.push(sp); continue; }
    const [range, stepS] = part.split("/");
    const step = stepS === undefined ? 1 : parseInt(stepS, 10);
    if (!(step >= 1) || (stepS !== undefined && !/^\d+$/.test(stepS))) throw new Error(`bad step in "${part}"`);
    let a, b;
    if (range === "*") { a = lo; b = hi; }
    else if (range.includes("-")) { const [x, y] = range.split("-"); a = num(x, i); b = num(y, i); }
    else { a = num(range, i); b = stepS === undefined ? a : hi; }
    if (a > b && a <= hi && b >= lo) {
      const [x, y] = range.split("-"), named = /[a-z]/i.test(range);
      const end = named ? ["", "", "", "dec", "sat"][i] : hi, start = named ? ["", "", "", "jan", "sun"][i] : (i === 4 ? 0 : lo);
      throw new Error(`"${part}": range start is after its end (cron ranges don't wrap; use a list like "${x}-${end},${start}-${y}")`);
    }
    if (a < lo || b > hi) throw new Error(`"${part}" is out of range ${lo}-${hi}`);
    for (let v = a; v <= b; v += step) set.add(i === 4 && v === 7 ? 0 : v);
  }
  return { set, specials, star: src === "*" || src.startsWith("*/") };
}
export const hasExtensions = c => c.dom.specials.length > 0 || c.dow.specials.length > 0;

export function parseCron(expr) {
  if (/^@reboot$/i.test(expr.trim())) throw new Error("@reboot runs once at startup, not on a schedule, so there are no times to compute");
  if (/^@/.test(expr.trim()) && !MACROS[expr.trim().toLowerCase()]) throw new Error(`unknown macro "${expr.trim()}" (supported: ${Object.keys(MACROS).join(" ")})`);
  const src = (MACROS[expr.trim().toLowerCase()] || expr).trim().split(/\s+/);
  if (src.length !== 5) throw new Error(`need 5 fields: minute hour day-of-month month day-of-week${src.length === 6 || src.length === 7 ? ` (got ${src.length}: Quartz/Spring put seconds first, AWS adds a year; explain_cron and next_runs read those)` : ""}`);
  const [min, hour, dom, mon, dow] = src.map(field);
  return { min, hour, dom, mon, dow };
}

function dayMatches(c, d) {
  const domOk = c.dom.set.has(d.getUTCDate()) || c.dom.specials.some(x => x.test(d)), dowOk = c.dow.set.has(d.getUTCDay()) || c.dow.specials.some(x => x.test(d));
  // Vixie cron: if either field starts with "*" (incl. "*/2"), both must match; otherwise either.
  if (c.and || c.dom.star || c.dow.star) return domOk && dowOk;
  return domOk || dowOk;
}

// Next fire time strictly after `t` (unix seconds). Returns unix seconds, or null if none within ~5 years.
export function nextCron(c, t) {
  const d = new Date((Math.floor(t / 60) + 1) * 60000);
  const limit = t + 5 * 366 * 86400;
  while (d.getTime() / 1000 < limit) {
    if (c.years && !c.years.has(d.getUTCFullYear())) { d.setUTCFullYear(d.getUTCFullYear() + 1, 0, 1); d.setUTCHours(0, 0, 0, 0); continue; }
    if (!c.mon.set.has(d.getUTCMonth() + 1)) { d.setUTCMonth(d.getUTCMonth() + 1, 1); d.setUTCHours(0, 0, 0, 0); continue; }
    if (!dayMatches(c, d)) { d.setUTCDate(d.getUTCDate() + 1); d.setUTCHours(0, 0, 0, 0); continue; }
    if (!c.hour.set.has(d.getUTCHours())) { d.setUTCHours(d.getUTCHours() + 1, 0, 0, 0); continue; }
    if (!c.min.set.has(d.getUTCMinutes())) { d.setUTCMinutes(d.getUTCMinutes() + 1, 0, 0); continue; }
    return d.getTime() / 1000;
  }
  return null;
}

// Offset of time zone `tz` from UTC at unix time t, in seconds (e.g. America/New_York in winter → -18000).
const FMT = new Map();
// Memoized per 15-minute block: every offset change since 1970 happens on a quarter-hour boundary in UTC.
const OFF = new Map();
export function tzOffset(tz, t) {
  if (tz === "UTC" || tz === "Etc/UTC") return 0;
  const key = tz + "|" + Math.floor(t / 900);
  const hit = OFF.get(key);
  if (hit !== undefined) return hit;
  if (OFF.size > 20000) OFF.clear();
  const v = tzOffsetRaw(tz, t);
  OFF.set(key, v);
  return v;
}
function tzOffsetRaw(tz, t) {
  let f = FMT.get(tz);
  if (!f) FMT.set(tz, f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }));
  const p = Object.fromEntries(f.formatToParts(new Date(t * 1000)).map(x => [x.type, x.value]));
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - t * 1000) / 1000;
}

// Next fire time after t for a schedule written in local time of `tz` (default UTC).
// Works by running the UTC matcher on shifted "wall clock" time; around DST switches a run can move by an hour.
export function nextInTz(c, t, tz) {
  if (!tz || tz === "UTC") return nextCron(c, t);
  const off = tzOffset(tz, t);
  const local = nextCron(c, t + off);
  if (local == null) return null;
  return local - tzOffset(tz, local - off);
}

export function validTz(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}
