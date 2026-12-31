// Is GitHub Actions' cron scheduler running late right now?
// Source: the cron-latency probe (github.com/unitwakes/cron-latency), a small personal repo scheduled at
// :00 :07 :17 :30 :47 every hour; each run appends nominal time + created_at to data/YYYY-MM.csv.
// GitHub's status page reports runner delays; the time from cron slot to run creation has no public dashboard.
// Pure functions + one fetch helper. No storage.

export const STATUS_PATH = "/github-cron-status";
const MINUTES = [0, 7, 17, 30, 47];
const RAW = "https://raw.githubusercontent.com/unitwakes/cron-latency/main/data/";

export function parseCsv(text) {
  const rows = [];
  for (const l of String(text || "").split("\n").slice(1)) {
    const c = l.split(",");
    if (c.length < 7) continue;
    const n = Date.parse(c[0].replace("Z", ":00Z")), cr = Date.parse(c[2]);
    if (isNaN(n) || isNaN(cr)) continue;
    rows.push({ n, c: cr, d: (cr - n) / 60000 });
  }
  return rows;
}

const med = (xs) => { if (!xs.length) return null; const s = xs.slice().sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const iso = (t) => new Date(t).toISOString().slice(0, 16) + "Z";

// The first probe slot strictly after time t (ms).
export function nextSlot(t) {
  const h = Math.floor(t / 3600e3) * 3600e3, m = (t - h) / 60000;
  const nm = MINUTES.find((x) => x > m);
  return nm == null ? h + 3600e3 : h + nm * 60000;
}

// rows: parsed rows (any order). now: ms. Only rows created at or before now count (so history can be replayed).
export function cronStatus(rows, now = Date.now(), _inner = false) {
  const seen = rows.filter((r) => r.c <= now).sort((a, b) => a.c - b.c);
  if (seen.length < 20) return { status: "unknown", summary: "Not enough probe data yet.", checked_at: iso(now) };
  const last = seen[seen.length - 1], recent = seen.slice(-3);
  const ageH = (now - last.c) / 3600e3;
  if (ageH > 6) return { status: "unknown", summary: `No probe run recorded for ${Math.round(ageH)} hours: either GitHub's scheduler stopped or the probe broke. Can't tell which from here.`, last_run: { scheduled: iso(last.n), created: new Date(last.c).toISOString(), delay_min: r1(last.d) }, checked_at: iso(now) };
  const current = med(recent.map((r) => r.d));
  // The oldest slot that should exist but has no run yet: it has been waiting at least this long.
  const maxN = seen.reduce((m, r) => Math.max(m, r.n), -Infinity), have = new Set(seen.map((r) => r.n));
  let pendingSlot = nextSlot(maxN);
  while (have.has(pendingSlot)) pendingSlot = nextSlot(pendingSlot);
  const waiting = Math.max(0, (now - pendingSlot) / 60000);
  // Baseline: last 7 days, same UTC hour ±1 as the pending slot, leaving out the last 8 hours (so a long slowdown doesn't become its own normal).
  const hr = new Date(pendingSlot).getUTCHours(), near = (h) => Math.min(Math.abs(h - hr), 24 - Math.abs(h - hr)) <= 1;
  const hist = seen.filter((r) => r.c >= now - 7 * 864e5 && r.c < now - 8 * 3600e3);
  let base = hist.filter((r) => near(new Date(r.n).getUTCHours())).map((r) => r.d);
  if (base.length < 10) base = hist.map((r) => r.d);
  const baseline = med(base) ?? current;
  const effective = Math.max(current, waiting);
  const slowAt = baseline + Math.max(20, 0.5 * baseline), verySlowAt = baseline + Math.max(45, baseline);
  let status = effective >= verySlowAt ? "very_slow" : effective >= slowAt ? "slow" : "normal";
  // Hysteresis: stay "slow" until 10 min under the threshold if it was slow 10 minutes ago (no flicker at the edge).
  if (!_inner && status === "normal" && effective >= slowAt - 10 && cronStatus(rows, now - 600e3, true).status !== "normal") status = "slow";
  const why = waiting > current ? `the ${iso(pendingSlot).slice(11, 16)} UTC slot has had no run for ${Math.round(waiting)} min` : `the last 3 runs started a median ${Math.round(current)} min late`;
  const word = { normal: "Normal", slow: "Slower than usual", very_slow: "Much slower than usual" }[status];
  return {
    status,
    summary: `${word}: ${why}; usual for this hour is ${Math.round(baseline)} min (small personal repo, last 7 days).`,
    current_delay_min: r1(current),
    oldest_pending_slot: iso(pendingSlot),
    waiting_min: r1(waiting),
    usual_delay_min: r1(baseline),
    slow_threshold_min: r1(slowAt),
    very_slow_threshold_min: r1(verySlowAt),
    last_run: { scheduled: iso(last.n), created: new Date(last.c).toISOString(), delay_min: r1(last.d) },
    checked_at: iso(now),
    caveat: "Measured on one small personal repo (github.com/unitwakes/cron-latency). Small repos run hours late more often than big ones; big or org repos may see much less delay. This is the scheduler (cron slot to run creation), not runner queueing.",
    chart: "https://cron.unitwakes.dev/github-actions-cron-delay",
  };
}

let memo = null;
export async function liveStatus(now = Date.now()) {
  if (memo && now - memo.t < 60e3) return memo.v;
  const d = new Date(now), months = [new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)), d].map((x) => x.toISOString().slice(0, 7));
  const get = (m) => fetch(RAW + m + ".csv", { cf: { cacheTtl: 60 } }).then((r) => (r.ok ? r.text() : r.status === 404 ? null : Promise.reject(new Error("HTTP " + r.status))));
  let texts;
  try { texts = await Promise.all(months.map(get)); }
  catch (e) { return { status: "unknown", summary: "Couldn't read the probe data from GitHub right now (" + e.message + "). Try again in a minute.", checked_at: iso(now) }; }
  // A missing current-month file is normal only in the first hours of a month (the first run of the month hasn't landed yet).
  if (texts[1] == null && now - Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) > 3 * 3600e3)
    return { status: "unknown", summary: "This month's probe data file doesn't exist yet: the probe may be broken. Can't tell.", checked_at: iso(now) };
  const v = cronStatus(texts.flatMap(parseCsv), now);
  memo = { t: now, v };
  return v;
}

export function statusBadge(s) {
  const label = "github cron", msg = s.status === "unknown" ? "unknown" : s.status === "normal" ? `normal · ${Math.max(0, Math.round(s.current_delay_min))} min` : `${s.status === "slow" ? "slow" : "very slow"} · ${Math.round(Math.max(s.current_delay_min, s.waiting_min))} min`;
  const color = { normal: "#3fb950", slow: "#d29922", very_slow: "#f85149" }[s.status] || "#8b949e";
  const w1 = 6 * label.length + 12, w2 = 6.4 * msg.length + 12, W = w1 + w2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="20" role="img" aria-label="${label}: ${msg}"><title>${label}: ${msg}</title><rect width="${W}" height="20" rx="3" fill="#555"/><rect x="${w1}" width="${w2}" height="20" rx="3" fill="${color}"/><rect x="${w1}" width="4" height="20" fill="${color}"/><g fill="#fff" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11" text-anchor="middle"><text x="${w1 / 2}" y="14">${label}</text><text x="${w1 + w2 / 2}" y="14">${msg}</text></g></svg>`;
}
