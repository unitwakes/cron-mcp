// Read cron expressions written for other schedulers and turn them into the 5-field form the engine runs.
//   cron      : standard 5 fields (Vixie/cronie/GitHub/Kubernetes). Weekdays 0-7, 0 and 7 = Sunday.
//   cloudflare: 5 fields, weekdays 1-7 = Sunday-Saturday, L/W/# allowed.
//   aws       : cron(min hour dom mon dow year), weekdays 1-7 = Sunday-Saturday, one day field must be ?.
//   quartz    : sec min hour dom mon dow [year], weekdays 1-7 = Sunday-Saturday, one day field must be ?.
//   spring    : sec min hour dom mon dow, weekdays 0-7 (0 and 7 = Sunday, 1 = Monday), day fields ANDed.
// Day-of-week numbers are shifted into Vixie numbering; everything else passes through unchanged.

export const DIALECTS = {
  cron: "standard cron (crontab, GitHub Actions, Kubernetes)",
  cloudflare: "Cloudflare Workers cron trigger",
  aws: "AWS EventBridge cron()",
  quartz: "Quartz",
  spring: "Spring @Scheduled",
};

const WD = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const wdNum = x => (/^\d+$/.test(x) ? +x : WD.indexOf(x.toUpperCase()) + 1); // 1-7 numbering
// Shift numeric weekdays 1-7 (Sun-Sat) down to 0-6. Steps keep their size; "n/s" and "*/s" get an explicit end (7)
// first, because the engine's own range ends at 7 = Sunday. Wrapping ranges (FRI-MON) become two ranges.
function shiftDow(f, label) {
  return f.split(",").flatMap(part => {
    let [range, step] = part.split("/");
    if (step !== undefined && range === "*") range = "1-7";
    else if (step !== undefined && /^(\d+|[a-z]{3})$/i.test(range)) range = `${range}-7`;
    const r = range.match(/^(\d+|[a-z]{3})-(\d+|[a-z]{3})$/i);
    if (r) {
      const a = wdNum(r[1]), b = wdNum(r[2]);
      if (a < 1 || a > 7 || b < 1 || b > 7) throw new Error(`${label} numbers weekdays 1-7 (1 = Sunday); "${range}" is out of range`);
      if (a > b) { // wrap: FRI-MON = FRI-SAT,SUN-MON
        if (step !== undefined) throw new Error(`"${part}": a wrapping weekday range with a step isn't supported here; write the days as a list`);
        return [`${a - 1}-6`, `0-${b - 1}`];
      }
      return [`${a - 1}-${b - 1}${step === undefined ? "" : "/" + step}`];
    }
    return [part.replace(/^(\d+)(?=$|L|#)/, (all, n) => {
      if (+n < 1 || +n > 7) throw new Error(`${label} numbers weekdays 1-7 (1 = Sunday); "${n}" is out of range`);
      return String(+n - 1);
    })];
  }).join(",");
}
function simpleSet(f, lo, hi, name) {
  const out = new Set();
  for (const part of f.split(",")) {
    const [r, st] = part.split("/"), step = st === undefined ? 1 : +st;
    if (!(step >= 1)) throw new Error(`bad step in ${name} field "${part}"`);
    let a, b;
    if (r === "*") [a, b] = [lo, hi];
    else if (r.includes("-")) [a, b] = r.split("-").map(Number);
    else { a = +r; b = st === undefined ? a : hi; }
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < lo || b > hi || a > b) throw new Error(`bad ${name} field "${part}" (${lo}-${hi})`);
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}

const hasDigitDow = f => /(^|[,\-])\d/.test(f);

export function normalize(expr, dialect) {
  let raw = String(expr || "").trim();
  if (/^rate\(/i.test(raw)) throw new Error(`${raw} is an AWS rate expression (a fixed interval from when the rule was created), not cron; there are no fixed clock times to explain`);
  if (dialect && !DIALECTS[dialect]) throw new Error(`unknown dialect "${dialect}" (use one of: ${Object.keys(DIALECTS).join(", ")})`);
  if (/^cron\(/i.test(raw) && !/\)$/.test(raw)) throw new Error("cron( is missing its closing parenthesis");
  const m = raw.match(/^cron\((.*)\)$/i);
  if (m) { raw = m[1].trim(); dialect = dialect || "aws"; }
  if (raw.startsWith("@")) return { dialect: "cron", cron5: raw, warnings: [] };
  const f = raw.split(/\s+/);
  if (!dialect) {
    if (f.length === 7) dialect = "quartz";
    else if (f.length === 6) dialect = /^(\*|\d{4}([-,/]\d{4})*)$/.test(f[5]) && /^\d{4}/.test(f[5]) ? "aws" : f.includes("?") ? "quartz" : "spring";
    else dialect = "cron";
  }
  const warnings = [], label = DIALECTS[dialect];
  let sec = null, years = null, five;
  if (dialect === "aws") {
    if (f.length !== 6) throw new Error(`AWS cron() takes 6 fields: minute hour day-of-month month day-of-week year (got ${f.length})`);
    five = f.slice(0, 5); years = f[5];
  } else if (dialect === "quartz") {
    if (f.length !== 6 && f.length !== 7) throw new Error(`Quartz takes 6 or 7 fields: second minute hour day-of-month month day-of-week [year] (got ${f.length})`);
    sec = f[0]; five = f.slice(1, 6); years = f[6] ?? null;
  } else if (dialect === "spring") {
    if (f.length !== 6) throw new Error(`Spring takes 6 fields: second minute hour day-of-month month day-of-week (got ${f.length})`);
    sec = f[0]; five = f.slice(1, 6);
  } else {
    if (f.length !== 5) return { dialect, cron5: raw, warnings }; // let the parser give its usual error
    five = f.slice();
  }
  if (dialect === "aws" || dialect === "quartz") {
    const q = [five[2], five[4]].filter(x => x === "?").length;
    if (q !== 1) warnings.push(`${label} requires ? in exactly one of day-of-month and day-of-week${q ? " (not both)" : ""}; the real scheduler would reject this expression.`);
  }
  if (dialect === "spring" && five[2] !== "*" && five[2] !== "?" && five[4] !== "*" && five[4] !== "?")
    warnings.push("Spring checks BOTH day fields (a day must match day-of-month AND day-of-week), unlike crontab, which runs when either matches. The runs below follow Spring.");
  if (dialect === "aws" || dialect === "quartz" || dialect === "cloudflare") {
    if (hasDigitDow(five[4]) && dialect === "quartz" && f.length === 6 && five[4] !== "?")
      warnings.push("Read as Quartz, where weekday 1 = Sunday. If this is a Spring cron, 1 = Monday: pass dialect \"spring\".");
    five[4] = shiftDow(five[4], label);
    if (dialect !== "cloudflare") five[4] = five[4].split(",").map(x => /^L$/i.test(x) ? "6" : x).join(","); // bare L = last day of the week = Saturday
  } else if (dialect === "spring" && hasDigitDow(five[4]) && five.includes("?"))
    warnings.push("Read as Spring, where weekday 1 = Monday. In Quartz, 1 = Sunday: pass dialect \"quartz\".");
  // Spring ANDs the day fields; the engine's dayMatches honours c.and.
  const andDays = dialect === "spring" && !["*", "?"].includes(five[2]) && !["*", "?"].includes(five[4]);
  const out = { dialect, label, cron5: five.join(" "), warnings, andDays };
  if (sec != null && sec !== "0") {
    out.seconds = [...simpleSet(sec, 0, 59, "second")].sort((a, b) => a - b);
    warnings.push(`Seconds field "${sec}": runs at second${out.seconds.length > 1 ? "s" : ""} ${out.seconds.join(", ")} of each matching minute. Times below are per minute.`);
  }
  if (sec != null) out.secondsField = sec;
  if (years != null && years !== "*") out.years = simpleSet(years, 1970, 2199, "year");
  return out;
}
