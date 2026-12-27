// measure_delay: how late did a GitHub Actions workflow's scheduled runs actually start?
// Input: the workflow file text + the created_at times of its `schedule` runs (+ optionally when the file was last
// changed, so runs from an older schedule are ignored). Delay = run created_at − latest nominal fire at or before it,
// over the union of the file's cron lines (GitHub doesn't say which line fired a run). Same method as
// https://unitwakes.dev/posts/small-repo-cron-tax/ — measured there: small repos median 5.2 h late, top-500 repos 4.8 min.
import { extractSchedules } from "./gha.js";
import { parseCron, nextCron, tzOffset, validTz, hasExtensions } from "./cron.js";

const MAX_FIRES = 40000, MAX_RUNS = 300; // only the latest MAX_RUNS runs are used
const toSec = v => { const t = typeof v === "number" ? v : Date.parse(v) / 1000; if (!Number.isFinite(t)) throw new Error(`bad time "${v}"`); return Math.floor(t); };
const q = (a, p) => a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : null;
const median = a => !a.length ? null : a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
const r1 = x => x == null ? null : Math.round(x * 10) / 10;

export function measureDelay({ workflow, crons, timezone, runs, since } = {}) {
  let lines = [];
  if (typeof workflow === "string" && workflow.trim()) {
    const { items } = extractSchedules(workflow);
    lines = items.filter(it => it.cron && it.cron.value).map(it => ({ cron: it.cron.value.trim(), tz: it.timezone ? it.timezone.value.trim() : "UTC" }));
  } else if (Array.isArray(crons)) lines = crons.map(c => ({ cron: String(c).trim(), tz: timezone || "UTC" }));
  if (!lines.length) throw new Error('no schedule found: send "workflow" (the workflow file text) or "crons": ["0 5 * * *", ...]');
  if (lines.length > 20) throw new Error("at most 20 cron lines");
  const parsed = lines.map(l => {
    if (!validTz(l.tz)) throw new Error(`unknown time zone "${l.tz}"`);
    const f = l.cron.split(/\s+/);
    if (f.length !== 5) throw new Error(`"${l.cron}": GitHub needs exactly 5 fields`);
    const c = parseCron(l.cron);
    if (hasExtensions(c)) throw new Error(`"${l.cron}": GitHub cron doesn't support L, W or #`);
    return { ...l, c };
  });
  if (!Array.isArray(runs) || !runs.length) throw new Error('give "runs": the created_at times of the workflow\'s schedule runs (ISO strings)');
  if (runs.length > 1000) throw new Error("at most 1000 runs");
  let from = -Infinity;
  if (since) { try { from = toSec(since); } catch { throw new Error(`"since": bad time "${since}" (use ISO 8601, e.g. 2026-12-01T00:00:00Z)`); } }
  const all = [...new Set(runs.map(toSec))].sort((a, b) => a - b).slice(-MAX_RUNS); // CPU: Workers free plan = 10 ms
  const ts = all.filter(t => t >= from);
  const base = { schedules: parsed.map(p => p.tz === "UTC" ? p.cron : `${p.cron} (${p.tz})`), runs_given: all.length, runs_used: ts.length, ignored_before_edit: all.length - ts.length };
  if (!ts.length) return { ...base, summary: "No runs since the file was last changed, so nothing to measure yet." };

  // Latest fire at or before the first run: widen the look-back until one turns up (dense schedules stay cheap).
  const first = ts[0], last = ts[ts.length - 1];
  // Next fire strictly after t. Local wall times are mapped to every UTC instant they occur at (both on a fall-back
  // day); a wall time that doesn't exist (spring-forward gap) maps to the same wall time on the old offset, i.e. 1 h later.
  const nextLocal = (p, t) => {
    if (p.tz === "UTC") return nextCron(p.c, t);
    let wall = t + tzOffset(p.tz, t) - 3600, best = null;
    for (let k = 0; k < 200; k++) {
      const W = nextCron(p.c, wall);
      if (W == null) return best;
      const offs = [...new Set([tzOffset(p.tz, W - 50400), tzOffset(p.tz, W + 50400)])];
      let us = offs.map(o => W - o).filter(u => tzOffset(p.tz, u) + u === W);
      if (!us.length) us = [W - tzOffset(p.tz, W - 50400)];
      for (const u of us) if (u > t && (best == null || u < best)) best = u;
      // In a repeated (fall-back) hour a later wall time can be an earlier instant: scan one more hour of wall time.
      if (best != null && W > best + tzOffset(p.tz, best) + 3600) return best;
      wall = W;
    }
    return best;
  };
  const nextFire = t => {
    let best = null;
    for (const p of parsed) { const n = nextLocal(p, t); if (n != null && (best == null || n < best)) best = n; }
    return best;
  };
  let start = null;
  for (const back of [3600, 86400, 8 * 86400, 32 * 86400, 367 * 86400]) {
    let t = Math.max(first - back, from - 1), f, prev = null;
    while ((f = nextFire(t)) != null && f <= first) { prev = f; t = f; }
    if (prev != null) { start = prev; break; }
    if (first - back <= from) break;
  }
  const fires = [];
  if (start != null) {
    fires.push(start);
    let t = start, f;
    while ((f = nextFire(t)) != null && f <= last) { fires.push(f); t = f; if (fires.length > MAX_FIRES) throw new Error("schedule fires too often for this span; send fewer runs (a shorter window)"); }
  }
  const delays = [], matched = new Map();
  let unmatched = 0, early = 0, i = 0;
  for (const t of ts) {
    while (i + 1 < fires.length && fires[i + 1] <= t) i++;
    if (!fires.length || fires[i] > t) { unmatched++; continue; }
    const delay = (t - fires[i]) / 60, ahead = i + 1 < fires.length ? (fires[i + 1] - t) / 60 : (nextFire(t) - t) / 60;
    // GitHub never fires early: a run just before a slot after a long "delay" means an old schedule or a DST shift, not lateness.
    if (delay > 120 && ahead < 0.05 * delay) { early++; continue; }
    delays.push(delay); if (!matched.has(fires[i])) matched.set(fires[i], delay);
  }
  const d = [...delays].sort((a, b) => a - b);
  let minGap = Infinity;
  for (let k = 1; k < fires.length; k++) minGap = Math.min(minGap, fires[k] - fires[k - 1]);
  const med = median(d);
  // A slot counts as skipped only when delays are clearly shorter than the gap between fires (else a late run looks like the next slot's).
  const lastFire = fires.length ? fires[fires.length - 1] : null;
  const firstMatched = matched.size ? Math.min(...matched.keys()) : Infinity;
  // A wall time in a repeated (fall-back) hour maps to two instants, but GitHub runs it once: keep one per local wall time.
  const tzAll = parsed.every(p => p.tz === parsed[0].tz) ? parsed[0].tz : null;
  const wallKey = f => tzAll && tzAll !== "UTC" ? f + tzOffset(tzAll, f) : f;
  const seen = new Map();
  for (const f of fires) { const k = wallKey(f); if (!seen.has(k) || (!matched.has(seen.get(k)) && matched.has(f))) seen.set(k, f); }
  const judged = fires.filter(f => seen.get(wallKey(f)) === f && f >= firstMatched && (matched.has(f) || (f < last - (q(d, 0.9) || 0) * 60 && f !== lastFire)));
  const skipOk = d.length >= 3 && minGap < Infinity && (q(d, 0.9) || 0) * 60 < minGap / 2;
  const skipped = skipOk ? judged.filter(f => !matched.has(f)).length : null;
  const out = {
    ...base,
    window: { from: new Date(first * 1000).toISOString(), to: new Date(last * 1000).toISOString() },
    measured: d.length,
    median_min: r1(med), p90_min: r1(q(d, 0.9)), max_min: r1(d.length ? d[d.length - 1] : null),
    within_20_min_pct: d.length ? r1(100 * d.filter(x => x <= 20).length / d.length) : null,
    slots: seen.size, skipped_slots: skipped, slots_judged: skipOk ? judged.length : null,
    min_gap_min: minGap === Infinity ? null : minGap / 60,
    delays_min: delays.map(r1),
  };
  if (skipOk) {
    // Slot-indexed views: a slot that never ran shows up as a gap even when the median looks clean.
    if (judged.length > 120) out.slot_timeline_note = `only the latest 120 of ${judged.length} judged slots are listed`;
    out.slot_timeline = judged.slice(-120).map(f => ({ slot: new Date(f * 1000).toISOString().slice(0, 16) + "Z", delay_min: matched.has(f) ? r1(matched.get(f)) : null }));
    const tz0 = parsed.every(p => p.tz === parsed[0].tz) ? parsed[0].tz : "UTC", by = new Map();
    const off = f => tz0 === "UTC" ? 0 : tzOffset(tz0, f), hm = loc => new Date(loc * 1000).toISOString().slice(11, 16);
    // Spring-forward day: a nonexistent wall time (02:30) fires at 03:30 local. File it under its nominal slot.
    const shifted = f => off(f) !== off(f - 86400);
    const normal = new Set(judged.filter(f => !shifted(f)).map(f => hm(f + off(f))));
    for (const f of judged) {
      let key = hm(f + off(f));
      if (shifted(f) && !normal.has(key)) { const k2 = hm(f + off(f - 86400)); if (normal.has(k2)) key = k2; }
      if (!by.has(key)) by.set(key, { expected: 0, d: [] });
      const e = by.get(key); e.expected++; if (matched.has(f)) e.d.push(matched.get(f));
    }
    if (by.size >= 2 && by.size <= 48) {
      out.by_slot_time_zone = tz0;
      out.by_slot = [...by].sort((a, b) => a[0] < b[0] ? -1 : 1).map(([slot, e]) => ({ slot, expected: e.expected, ran: e.d.length, median_min: r1(median([...e.d].sort((a, b) => a - b))) }));
      const bad = out.by_slot.filter(b => b.expected >= 3 && b.ran <= b.expected / 2);
      if (bad.length && bad.length < out.by_slot.length) out.slot_note = `Slot${bad.length > 1 ? "s" : ""} ${bad.map(b => b.slot).join(", ")} (${tz0}) mostly never ran while other slots did: GitHub drops specific slots, not just random runs.`;
    }
  }
  if (runs.length > MAX_RUNS) out.runs_note = `only the latest ${MAX_RUNS} distinct runs are used (${runs.length} sent)`;
  if (unmatched) out.unmatched_runs = unmatched;
  if (early) out.early_runs = early, out.early_note = `${early} run(s) started shortly BEFORE a slot. GitHub doesn't fire early, so these probably belong to an older schedule or a DST shift; left out.`;
  const near = med != null && minGap !== Infinity && d[d.length - 1] * 60 >= minGap * 0.75;
  const ambiguous = near && q(d, 0.9) * 60 >= minGap * 0.75; // most runs near the gap: can't classify at all
  if (near) out.warning = `Delays reach ${fmt(d[d.length - 1])} with only ${fmt(minGap / 60)} between fires, so a late run can't be told apart from an earlier-looking run of a later slot. Delays near the gap are lower bounds; the real delay may be longer. ` + (minGap >= 86400 ? "At delays this long even a daily schedule can't settle it." : "Measure with a schedule whose fires are further apart than the delay (e.g. once a day).");
  const few = d.length < 3;
  const sparse = skipped != null && out.slots_judged >= 4 && skipped > out.slots_judged / 2;
  out.tier = med == null ? null : few ? "too few runs" : sparse ? "skipping" : ambiguous ? "unclear" : med <= 15 ? "fast" : med <= 90 ? "slow" : "hours";
  out.summary = med == null ? "No run could be matched to a schedule slot." :
    `${d.length} scheduled run${d.length === 1 ? "" : "s"}: median ${fmt(med)} late, 90th percentile ${fmt(q(d, 0.9))}, worst ${fmt(d[d.length - 1])}. ` +
    (few ? "Too few runs to say which tier this is. " : "") + (few ? "" : sparse ? "Most slots never ran at all, so the runs that did are a poor guide; GitHub is dropping this schedule." : out.tier === "unclear" ? `Can't classify: the schedule fires every ${fmt(minGap / 60)} or so, too often to tell lateness from the next slot.` :
     out.tier === "fast" ? "This is GitHub's fast lane (big repos in my sample: median 4.8 min)." :
     out.tier === "slow" ? "Slower than big repos (median 4.8 min), better than most small ones (median 5.2 h)." :
     "This is the small-repo tier: hours late, like most small repos I measured (median 5.2 h). Trigger it externally with workflow_dispatch if timing matters.");
  if (skipped && out.slots_judged) out.summary += ` ${skipped} of ${out.slots_judged} slots never got a run at all.`;
  if (early) out.summary += ` ${early} run(s) left out (see early_note).`;
  return out;
}
export function fmt(m) { return m == null ? "?" : m < 1 ? `${Math.round(m * 60)} s` : m < 90 ? `${Math.round(m)} min` : `${(m / 60).toFixed(1)} h`; }
