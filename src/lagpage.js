// /github-cron-delay-checker: type a public repo, see how late its scheduled workflows really started.
// The visitor's browser reads run history from the GitHub API (their own 60 requests/hour, no token, nothing stored here)
// and posts each workflow file + run times to /api/delay, which does the cron math (lag.js).
import { layout } from "./pages.js";

export const LAG_PATH = "/github-cron-delay-checker";

function client() {
  const $ = s => document.querySelector(s);
  const out = $("#out"), form = $("#f"), input = $("#repo");
  const esc = s => String(s).replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");
  const fmt = m => m == null ? "?" : m < 1 ? Math.round(m * 60) + " s" : m < 90 ? Math.round(m) + " min" : (m / 60).toFixed(1) + " h";
  let left = null;
  async function gh(path) {
    const r = await fetch("https://api.github.com/" + path, { headers: { Accept: "application/vnd.github+json" } });
    left = r.headers.get("x-ratelimit-remaining");
    if (r.status === 404) throw new Error("not found: is the repo public and spelled owner/name?");
    if (r.status === 403 || r.status === 429) {
      const reset = +r.headers.get("x-ratelimit-reset");
      throw new Error("GitHub's limit for unauthenticated requests from your IP (60/hour) is used up" + (reset ? "; it resets at " + new Date(reset * 1000).toLocaleTimeString() : "") + ".");
    }
    if (!r.ok) throw new Error("GitHub API said " + r.status);
    return r.json();
  }
  function strip(delays) {
    const w = 600, h = 60, n = delays.length, max = Math.max(...delays, 1), bw = Math.max(1, w / n);
    let s = '<svg viewBox="0 0 ' + w + " " + h + '" width="100%" height="60" role="img" aria-label="delay of each run, oldest first">';
    delays.forEach((d, i) => {
      const bh = Math.max(1.5, (h - 4) * d / max), c = d <= 20 ? "#3fb950" : d <= 90 ? "#d29922" : "#f85149";
      s += '<rect x="' + (i * bw).toFixed(1) + '" y="' + (h - bh).toFixed(1) + '" width="' + Math.max(1, bw - 1).toFixed(1) + '" height="' + bh.toFixed(1) + '" fill="' + c + '"><title>' + fmt(d) + "</title></rect>";
    });
    return s + "</svg><p class=dim>each bar = one run, oldest left, height = delay (max " + esc(fmt(max)) + ")</p>";
  }
  function slots(tl) {
    const w = 600, h = 60, n = tl.length, ds = tl.filter(x => x.delay_min != null).map(x => x.delay_min), max = Math.max(...ds, 1), bw = w / n;
    let s = '<svg viewBox="0 0 ' + w + " " + h + '" width="100%" height="60" role="img" aria-label="each schedule slot, oldest first; gaps never ran">';
    tl.forEach((x, i) => {
      const t = x.slot.replace("T", " ").replace("Z", " UTC");
      if (x.delay_min == null) s += '<rect x="' + (i * bw).toFixed(1) + '" y="0" width="' + Math.max(1, bw - 1).toFixed(1) + '" height="' + h + '" fill="none" stroke="#f85149" stroke-dasharray="2 2"><title>' + esc(t) + ": never ran</title></rect>";
      else {
        const d = x.delay_min, bh = Math.max(1.5, (h - 4) * d / max), c = d <= 20 ? "#3fb950" : d <= 90 ? "#d29922" : "#f85149";
        s += '<rect x="' + (i * bw).toFixed(1) + '" y="' + (h - bh).toFixed(1) + '" width="' + Math.max(1, bw - 1).toFixed(1) + '" height="' + bh.toFixed(1) + '" fill="' + c + '"><title>' + esc(t) + ": " + fmt(d) + " late</title></rect>";
      }
    });
    return s + "</svg><p class=dim>each bar = one schedule slot, oldest left, height = delay (max " + esc(fmt(max)) + "); dashed red = the slot never got a run" + (n >= 120 ? "; latest 120 slots" : "") + "</p>";
  }
  function bySlot(r) {
    if (!r.by_slot) return "";
    return "<details><summary>by time of day (" + esc(r.by_slot_time_zone) + ")</summary><table class=mono><tr><th>slot</th><th>expected</th><th>ran</th><th>median delay</th></tr>" +
      r.by_slot.map(b => "<tr><td>" + esc(b.slot) + "</td><td>" + b.expected + "</td><td>" + (b.ran < b.expected ? "<b>" + b.ran + "</b>" : b.ran) + "</td><td>" + fmt(b.median_min) + "</td></tr>").join("") + "</table></details>";
  }
  function outcomes(o) {
    const keys = Object.keys(o).filter(k => k !== "success");
    if (!keys.length) return "";
    return "<p class=dim>Of runs that did start: " + keys.map(k => o[k] + " " + esc(k)).join(", ") + " (" + (o.success || 0) + " success). A run that reports success but did no work can't be seen here; check its output.</p>";
  }
  function card(path, r, err, oc) {
    if (err) return '<div class="card bad"><h3><code>' + esc(path) + "</code></h3><p class=err>✗ " + esc(err) + "</p></div>";
    const cls = { fast: "good", slow: "mid", hours: "bad", skipping: "bad" }[r.tier] || "mid";
    return '<div class="card ' + cls + '"><h3><code>' + esc(path) + "</code> <small>" + r.schedules.map(esc).join(" · ") + "</small></h3>" +
      "<p class=desc>" + esc(r.summary) + "</p>" + (r.warning ? "<p class=warn>⚠ " + esc(r.warning) + "</p>" : "") + (r.early_note ? "<p class=warn>⚠ " + esc(r.early_note) + "</p>" : "") +
      (r.measured ? "<table class=mono><tr><th>runs</th><th>median</th><th>90th pct</th><th>worst</th><th>≤20 min</th><th>skipped slots</th></tr><tr><td>" + r.measured + "</td><td>" + fmt(r.median_min) + "</td><td>" + fmt(r.p90_min) + "</td><td>" + fmt(r.max_min) + "</td><td>" + r.within_20_min_pct + "%</td><td>" + (r.skipped_slots == null ? "n/a" : r.skipped_slots + " of " + r.slots_judged) + "</td></tr></table>" + (r.slot_timeline && r.slot_timeline.length >= 3 ? slots(r.slot_timeline) : strip(r.delays_min)) + bySlot(r) + outcomes(oc || {}) : "") + (r.slot_note ? "<p class=warn>⚠ " + esc(r.slot_note) + "</p>" : "") +
      '<p class=dim>' + esc(r.window ? r.window.from.slice(0, 16).replace("T", " ") + " → " + r.window.to.slice(0, 16).replace("T", " ") + " UTC" : "") + (r.ignored_before_edit ? " · " + r.ignored_before_edit + " older runs ignored (file changed since)" : "") + "</p></div>";
  }
  async function run(repo) {
    repo = repo.trim().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/+$/, "").split("/").slice(0, 2).join("/");
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { out.innerHTML = "<p class=err>✗ Type a public repo as owner/name.</p>"; return; }
    input.value = repo;
    history.replaceState(null, "", "?repo=" + encodeURIComponent(repo));
    out.innerHTML = "<p class=dim>Reading scheduled runs of " + esc(repo) + " from the GitHub API…</p>";
    try {
      const recent = await gh("repos/" + repo + "/actions/runs?event=schedule&per_page=100");
      const paths = [...new Set(recent.workflow_runs.map(w => w.path.split("@")[0]).filter(p => /^\.github\/workflows\/[^/]+$/.test(p)))].slice(0, 6);
      if (!paths.length) { out.innerHTML = "<p>No scheduled runs found in " + esc(repo) + " (no <code>on: schedule</code>, Actions off, or GitHub disabled the schedule after 60 days without activity).</p>"; return; }
      let html = "<p class=dim>" + paths.length + " workflow" + (paths.length > 1 ? "s" : "") + " with scheduled runs" + (paths.length === 6 ? " (showing the first 6)" : "") + ".</p>";
      out.innerHTML = html;
      for (const path of paths) {
        try {
          const file = path.split("/").pop();
          const [runs, commits, text] = await Promise.all([
            gh("repos/" + repo + "/actions/workflows/" + encodeURIComponent(file) + "/runs?event=schedule&per_page=100"),
            gh("repos/" + repo + "/commits?path=" + encodeURIComponent(path) + "&per_page=1"),
            fetch("https://raw.githubusercontent.com/" + repo + "/HEAD/" + path).then(r => r.ok ? r.text() : ""),
          ]);
          if (!text) throw new Error("couldn't read the file on the default branch (renamed or deleted?)");
          const first = runs.workflow_runs.filter(w => (w.run_attempt || 1) === 1), times = first.map(w => w.created_at), oc = {};
          const since = commits[0] && commits[0].commit.committer.date;
          first.filter(w => !since || Date.parse(w.created_at) >= Date.parse(since)).forEach(w => { const k = w.conclusion || w.status; oc[k] = (oc[k] || 0) + 1; });
          const res = await fetch("/api/delay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workflow: text, runs: times, since }) }).then(r => r.json());
          html += res.error ? card(path, null, res.error) : card(path, res, null, oc);
        } catch (e) { html += card(path, null, e.message); }
        out.innerHTML = html;
      }
      out.innerHTML = html + "<p class=dim>GitHub API requests left this hour from your IP: " + esc(left) + ". Share: <a href='" + esc(location.href) + "'>" + esc(location.href) + "</a></p>";
    } catch (e) { out.innerHTML = "<p class=err>✗ " + esc(e.message) + "</p>"; }
  }
  form.addEventListener("submit", e => { e.preventDefault(); run(input.value); });
  const q = new URLSearchParams(location.search).get("repo");
  if (q) run(q);
}

export function lagPage() {
  return layout({
    title: "How late do my GitHub Actions cron jobs run? Delay checker for any public repo",
    desc: "Type a public GitHub repo and see how late each scheduled workflow actually started: median, worst case, skipped slots, from the real run history. Small repos often run hours late.",
    path: LAG_PATH,
    body: `<h1>How late do your GitHub cron jobs run?</h1>
<p>GitHub starts scheduled workflows late, and how late depends on the repo: in December 2026 I measured big repos at a median of <b>4.8 minutes</b> and small repos at <b>5.2 hours</b> (<a href="https://unitwakes.dev/posts/small-repo-cron-tax/">the study</a>). Type a public repo to see which tier yours is in, from its own run history.</p>
<form id="f"><input id="repo" placeholder="owner/repo" aria-label="GitHub repository (owner/repo)" autocomplete="off" spellcheck="false"> <button>Check delays</button></form>
<p class="dim">Your browser asks the GitHub API directly (about 1 + 2 requests per scheduled workflow, from your 60/hour). Nothing is stored. Try <a href="?repo=unitwakes/cron-latency">unitwakes/cron-latency</a> (my probe; it fires too often for this method, see the warning) or a repo of yours.</p>
<div id="out"></div>
<h2>How it's measured</h2>
<ul>
<li>Delay = when GitHub created the run − the latest time any of the file's cron lines fired at or before it (with its <code>timezone:</code>). Jobs start ~7 s after the run is created, so this is nearly all scheduler delay.</li>
<li>Only first attempts, and only runs after the workflow file's last commit (older runs may belong to an older schedule). Last 100 runs per workflow.</li>
<li>If the delay gets close to the gap between fires, a late run looks like an on-time run of the next slot. The checker says so instead of guessing. Daily or hourly schedules measure cleanly.</li>
<li>Skipped slots: fires with no run at all. Counted only when delays are clearly shorter than the gap between fires.</li>
</ul>
<p>Fix for jobs that must run on time: trigger <code>workflow_dispatch</code> from outside (a Cloudflare cron trigger, for example). <a href="/github-actions-cron-delay">Live delay chart</a> · <a href="/github-actions-schedule-checker">check a schedule before you commit it</a>.</p>
<p class="dim">JSON API: <code>POST /api/delay {"workflow": "&lt;file text&gt;", "runs": ["2026-12-25T05:12:00Z", …], "since": "&lt;last edit&gt;"}</code> (or <code>"crons": [...]</code> + <code>"timezone"</code> instead of <code>workflow</code>).</p>
<style>#repo{font:16px ui-monospace,monospace;background:#161b22;color:inherit;border:1px solid #30363d;border-radius:6px;padding:.45em .6em;width:min(22em,70%)}
.card{border:1px solid #30363d;border-left:4px solid #3fb950;border-radius:6px;padding:.2em .9em .5em;margin:1em 0}.card.bad{border-left-color:#f85149}.card.mid{border-left-color:#d29922}.err{color:#f85149}.warn{color:#d29922}.card h3 small{color:#8b949e;font-weight:400;font-size:.75em}</style>
<script>var __name = function (f) { return f; };(${client.toString()})();</script>`,
  });
}
