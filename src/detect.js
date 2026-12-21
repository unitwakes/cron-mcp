// Find scheduled jobs in source files. Each detector looks at a path (and maybe the text) and returns raw finds:
//   { line, expr, platform, dialect?, tz?, tzNote?, kind?: "cron" | "rate" | "systemd" | "dynamic", seconds?: true, gha? }
// No YAML/TOML/HCL parsers: line-based scanning, tuned to how each platform documents its config.
import { checkGithubSchedule } from "./gha.js";
import { validTz } from "./cron.js";

const unq = s => { s = String(s).trim(); const m = s.match(/^(["'`])(.*)\1$/s); return m ? m[2] : s; };
const lineAt = (text, idx) => text.slice(0, idx).split("\n").length;
const base = p => p.split("/").pop();
const ext = p => (base(p).match(/\.([^.]+)$/) || [, ""])[1].toLowerCase();
const CRONISH = /^(@(yearly|annually|monthly|weekly|daily|midnight|hourly)|(\S+\s+){4,6}\S+)$/i;
const looksCron = s => CRONISH.test(s.trim()) && /^[\d*@?LW#,\-\/\sA-Za-z]+$/.test(s.trim()) && (/[\d*]/.test(s) || /^@/.test(s.trim()));
const templated = s => /\{\{|\$\{|<%|%\{|^%\w+%$|\$\(/.test(s);
// Strip a trailing YAML/TOML comment that isn't inside quotes.
const stripComment = v => { const m = v.match(/^\s*(["'])(.*?)\1/); return m ? m[0] : v.replace(/\s+#.*$/, ""); };

const D = [];

// --- GitHub Actions ---
function onBlockOnly(text) {
  const lines = text.split("\n"); let inOn = false;
  return lines.map(l => {
    if (/^\S/.test(l) && !/^#/.test(l)) inOn = /^(on|"on"|'on'|true)\s*:/.test(l);
    return inOn ? l : "";
  }).join("\n");
}
D.push({
  id: "github-actions",
  match: p => /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i.test(p),
  scan(text, path, opts = {}) {
    if (!/^\s*schedule\s*:/m.test(text) && !/schedule\s*:\s*\[/.test(text)) return [];
    let r;
    // The checker caps input at 100 kB (public endpoint CPU budget). Big workflows (openclaw's ci.yml is 476 kB) keep only
    // the top-level on: block, with every other line blanked so line numbers still match.
    if (text.length > 90000) text = onBlockOnly(text);
    try { r = checkGithubSchedule({ workflow: text, count: 1, now: opts.now }); }
    catch (e) { return [{ line: 1, expr: "", platform: "GitHub Actions", problem: `Couldn't check this workflow: ${e.message}.` }]; }
    return r.schedules.map(s => ({ line: s.line, expr: s.cron ?? "", platform: "GitHub Actions", dialect: "cron", tz: s.timezone || "UTC", gha: s }))
      .concat(r.problems.map(p => ({ line: +(p.match(/^Line (\d+)/) || [, 1])[1], expr: "", platform: "GitHub Actions", problem: p })));
  },
});

// --- YAML documents: Kubernetes CronJob, Argo CronWorkflow, CloudFormation/SAM, serverless, render.yaml, generic ---
function yamlKeys(text, keys) { // all `key: value` lines for the given keys (any indent), with line numbers
  const out = [], re = new RegExp(`^(\\s*)(-\\s+)?(${keys.join("|")})\\s*:\\s*(.*)$`);
  text.split("\n").forEach((l, i) => { const m = l.match(re); if (m) out.push({ line: i + 1, key: m[3], value: unq(stripComment(m[4])), indent: m[1].length + (m[2] ? m[2].length : 0) }); });
  return out;
}
// Keys that are siblings of the key on `line` (same mapping): same indent, no shallower line in between.
function siblingValue(text, line, re) {
  const L = text.split("\n"), m0 = L[line - 1].match(/^(\s*)(-\s+)?/), ind = m0[1].length + (m0[2] ? m0[2].length : 0);
  const look = (from, step) => {
    for (let i = from; i >= 0 && i < L.length; i += step) {
      const l = L[i];
      if (/^\s*(#.*)?$/.test(l)) continue;
      const m = l.match(/^(\s*)(-\s+)?["']?([\w.-]+)["']?\s*:\s*(.*)$/), li = l.match(/^\s*/)[0].length;
      const ki = m ? m[1].length + (m[2] ? m[2].length : 0) : li;
      if (ki < ind) return null;
      if (m && ki === ind && m[2] && step > 0) return null; // next list item
      if (m && ki === ind && re.test(m[3])) return unq(stripComment(m[4]));
      if (m && ki === ind && m[2] && step < 0) return null; // reached the start of this list item
    }
    return null;
  };
  return (m0[2] ? null : look(line - 2, -1)) ?? look(line, 1);
}
function yamlDocs(text) { // split on --- and keep line offsets
  const docs = []; let start = 0; const lines = text.split("\n");
  lines.forEach((l, i) => { if (/^---/.test(l)) { docs.push({ off: start, text: lines.slice(start, i).join("\n") }); start = i + 1; } });
  docs.push({ off: start, text: lines.slice(start).join("\n") });
  return docs;
}
D.push({
  id: "yaml",
  match: p => /\.ya?ml$/i.test(p) && !/(^|\/)\.github\/workflows\//.test(p),
  scan(text, path) {
    const out = [];
    for (const doc of yamlDocs(text)) {
      const t = doc.text, at = l => l + doc.off;
      const kind = (t.match(/^\s*kind\s*:\s*["']?(\w+)/m) || [])[1];
      if (kind === "CronJob") {
        const tz = yamlKeys(t, ["timeZone"])[0];
        for (const s of yamlKeys(t, ["schedule"])) out.push({ line: at(s.line), expr: s.value, platform: "Kubernetes CronJob", dialect: "cron", tz: tz ? tz.value : null, tzNote: tz ? null : "no spec.timeZone: kube-controller-manager's local zone (UTC on most clusters)" });
        continue;
      }
      if (kind === "CronWorkflow") {
        const tz = yamlKeys(t, ["timezone"])[0];
        for (const s of yamlKeys(t, ["schedule", "schedules"])) {
          if (/^\[.*\]$/.test(s.value)) for (const v of s.value.slice(1, -1).split(",").map(x => unq(x)).filter(Boolean)) out.push({ line: at(s.line), expr: v, platform: "Argo CronWorkflow", dialect: "cron", tz: tz ? tz.value : null, tzNote: tz ? null : "no timezone: the controller's local zone" });
          else if (s.value) out.push({ line: at(s.line), expr: s.value, platform: "Argo CronWorkflow", dialect: "cron", tz: tz ? tz.value : null, tzNote: tz ? null : "no timezone: the controller's local zone" });
          else t.split("\n").slice(s.line).every((l, j) => { const m = l.match(/^\s*-\s+["']?(.+?)["']?\s*$/); if (!m) return /^\s*$/.test(l); out.push({ line: at(s.line + j + 1), expr: m[1], platform: "Argo CronWorkflow", dialect: "cron", tz: tz ? tz.value : null }); return true; });
        }
        continue;
      }
      // AWS: CloudFormation / SAM / serverless. cron(...) and rate(...) values under any key.
      for (const m of t.matchAll(/^(\s*)(-\s+)?([\w]+)\s*:\s*(?:!Sub\s+)?["']?((cron|rate)\(((?<=cron\()[^)\n]*|(?<=rate\()\s*[\w${}.]+\s+[A-Za-z]+\s*)\))/gim)) {
        const line = at(lineAt(t, m.index));
        const tzk = siblingValue(t, lineAt(t, m.index), /^(ScheduleExpressionTimezone|timezone|Timezone|timeZone)$/);
        const types = [...t.slice(0, m.index).matchAll(/Type\s*:\s*["']?(AWS::[\w:]+)/g)], ty = types.length ? types[types.length - 1][1] : "";
        const platform = /serverless\.ya?ml$/i.test(path) ? "Serverless (AWS)" : /^AWS::Scheduler/.test(ty) || tzk ? "AWS EventBridge Scheduler" : /^AWS::Serverless/.test(ty) ? "AWS SAM" : "AWS EventBridge";
        out.push(m[5].toLowerCase() === "rate" ? { line, expr: m[4], platform, kind: "rate" } : { line, expr: m[4], platform, dialect: "aws", tz: tzk || "UTC", tzNote: tzk ? null : "EventBridge rules run in UTC" });
      }
      // Render cron jobs
      if (/(^|\/)render\.ya?ml$/i.test(path)) {
        for (const s of yamlKeys(t, ["schedule"])) if (looksCron(s.value)) out.push({ line: at(s.line), expr: s.value, platform: "Render cron job", dialect: "cron", tz: "UTC" });
        continue;
      }
      // Generic: schedule/cron keys with a cron-looking value (Helm values, docker labels, app config...)
      const seen = new Set(out.map(o => o.line));
      for (const s of yamlKeys(t, ["schedule", "cron", "cronSchedule", "cron_schedule", "crontab", "cronExpression", "cron_expression", "[\\w.-]*\\.schedule"]))
        if (!seen.has(at(s.line)) && looksCron(s.value) && !/^(cron|rate)\(/i.test(s.value)) out.push({ line: at(s.line), expr: s.value, platform: kind ? `YAML (${kind})` : "YAML config", dialect: guessDialect(s.value), ...genericTz(siblingValue(t, s.line, /^(time_?zone|timeZone|tz|TZ)$/)) });
    }
    return out;
  },
});
const genericTz = z => (z ? { tz: z } : { tz: null, tzNote: "zone depends on the program reading this file" });
const guessDialect = v => (v.trim().split(/\s+/).length === 5 || v.startsWith("@") ? "cron" : undefined);

// --- crontab files ---
D.push({
  id: "crontab",
  match: p => /(^|\/)(crontab|cron\.d\/[^/]+|[^/]*\.cron|[^/]*\.crontab|crontab\.txt|cron\.(hourly|daily)\b.*)$/i.test(p) && !/\.(sh|py|js|md)$/i.test(p),
  scan(text, path) {
    const out = [], sysFmt = /(^|\/)(cron\.d\/|etc\/crontab$)/.test(path);
    let tz = null, mailto = false;
    text.split("\n").forEach((raw, i) => {
      const l = raw.trim();
      if (!l || l.startsWith("#")) return;
      const env = l.match(/^(CRON_TZ|TZ)\s*=\s*["']?([^"'\s]+)/);
      if (env) { tz = env[2]; return; }
      if (/^MAILTO\s*=\s*\S/.test(l)) mailto = !/^MAILTO\s*=\s*["']{0,2}\s*$/.test(l);
      if (/^\w+\s*=/.test(l)) return;
      let m = l.match(/^(@\w+)\s+(.*)$/);
      if (m) { if (m[1].toLowerCase() === "@reboot") out.push({ line: i + 1, expr: m[1], platform: "crontab", kind: "reboot" }); else out.push({ line: i + 1, expr: m[1], platform: "crontab", dialect: "cron", tz: tz || null, tzNote: tz ? null : "the system's local time zone", command: m[2], mailto }); return; }
      const f = l.split(/\s+/);
      if (f.length >= 6 && f.slice(0, 5).every(x => /^[\d*?LW#,\-\/A-Za-z]+$/.test(x)) && /[\d*]/.test(f[0]))
        out.push({ line: i + 1, expr: f.slice(0, 5).join(" "), platform: sysFmt ? "crontab (system)" : "crontab", dialect: "cron", tz: tz || null, tzNote: tz ? null : "the system's local time zone", command: f.slice(sysFmt ? 6 : 5).join(" "), mailto });
    });
    return out;
  },
});

// --- TOML: wrangler, netlify, railway, fly ---
D.push({
  id: "toml",
  match: p => /\.toml$/i.test(p),
  scan(text, path) {
    const out = [], b = base(path);
    if (/^wrangler/i.test(b)) {
      for (const m of text.matchAll(/^\s*crons\s*=\s*\[([^\]]*)\]/gm)) {
        const start = lineAt(text, m.index);
        for (const s of m[1].matchAll(/(["'])(.*?)\1/g)) out.push({ line: start + m[1].slice(0, s.index).split("\n").length - 1, expr: s[2], platform: "Cloudflare Workers", dialect: "cloudflare", tz: "UTC" });
      }
      return out;
    }
    text.split("\n").forEach((l, i) => {
      const m = l.match(/^\s*(schedule|cronSchedule|cron|crons|cron_schedule)\s*=\s*(["'])(.*?)\2/);
      if (!m || !looksCron(m[3])) return;
      const platform = /^netlify/i.test(b) ? "Netlify scheduled function" : /^railway/i.test(b) ? "Railway cron" : "TOML config";
      out.push({ line: i + 1, expr: m[3], platform, dialect: guessDialect(m[3]), tz: platform === "TOML config" ? null : "UTC", tzNote: platform === "TOML config" ? "zone depends on the program reading this file" : null });
    });
    return out;
  },
});

// --- JSON: vercel, wrangler.json(c), railway.json, Azure function.json, generic ---
D.push({
  id: "json",
  match: p => /\.jsonc?$/i.test(p) && !/(^|\/)(package-lock|composer\.lock|tsconfig)/i.test(p),
  scan(text, path) {
    const out = [], b = base(path);
    const plat = /^vercel/i.test(b) ? ["Vercel cron", "cron", "UTC"] : /^wrangler/i.test(b) ? ["Cloudflare Workers", "cloudflare", "UTC"]
      : /^railway/i.test(b) ? ["Railway cron", "cron", "UTC"] : /^function\.json$/i.test(b) && /timerTrigger/.test(text) ? ["Azure Functions timer", "ncrontab", "UTC"] : null;
    for (const m of text.matchAll(/"(?:ScheduleExpression|schedule_expression)"\s*:\s*"((?:cron|rate|at)\([^"]*\))"/g)) {
      const line = lineAt(text, m.index);
      const prevType = text.lastIndexOf('"Type"', m.index), nextType = text.indexOf('"Type"', m.index);
      const win = text.slice(prevType < 0 ? Math.max(0, m.index - 600) : prevType, nextType < 0 ? m.index + 600 : nextType);
      const z = (win.match(/"ScheduleExpressionTimezone"\s*:\s*"([^"]+)"/) || [])[1];
      const kind = m[1].slice(0, 4) === "rate" ? "rate" : m[1].startsWith("at(") ? "once" : null;
      out.push(kind ? { line, expr: m[1], platform: "AWS (CloudFormation JSON)", kind } : { line, expr: m[1], platform: z || /AWS::Scheduler/.test(win) ? "AWS EventBridge Scheduler" : "AWS EventBridge", dialect: "aws", tz: z || "UTC", tzNote: z ? null : "EventBridge rules run in UTC" });
    }
    for (const m of text.matchAll(/"(schedule|crons|cronSchedule|cron|cronExpression|cron_expression)"\s*:\s*(\[[^\]]*\]|"(?:[^"\\]|\\.)*")/g)) {
      const start = lineAt(text, m.index);
      for (const s of m[2].matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
        const v = s[1];
        if (!looksCron(v)) continue;
        const line = start + m[2].slice(0, s.index).split("\n").length - 1;
        if (plat) out.push({ line, expr: v, platform: plat[0], dialect: plat[1], tz: plat[2], tzNote: plat[1] === "ncrontab" ? "UTC unless WEBSITE_TIME_ZONE / TZ is set on the app" : null });
        else out.push({ line, expr: v, platform: "JSON config", dialect: guessDialect(v), tz: null, tzNote: "zone depends on the program reading this file" });
      }
    }
    return out;
  },
});

// --- Terraform: AWS EventBridge/Scheduler, Google Cloud Scheduler ---
D.push({
  id: "terraform",
  match: p => /\.tf$/i.test(p),
  scan(text) {
    const out = [];
    let res = null;
    const lines = text.split("\n");
    lines.forEach((l, i) => {
      const r = l.match(/^resource\s+"([\w-]+)"/);
      if (r) res = { type: r[1], line: i + 1 };
      if (!res) return;
      const block = () => { const rest = []; for (let j = res.line; j < lines.length && !/^resource\s/.test(lines[j]); j++) rest.push(lines[j]); return rest.join("\n"); };
      let m = l.match(/^\s*schedule_expression\s*=\s*"((cron|rate|at)\(([^)]*)\))"/);
      if (m) {
        const tz = block().match(/schedule_expression_timezone\s*=\s*"([^"]+)"/);
        const platform = res.type === "aws_scheduler_schedule" ? "AWS EventBridge Scheduler" : "AWS EventBridge";
        out.push(m[2] === "cron" ? { line: i + 1, expr: m[1], platform, dialect: "aws", tz: tz ? tz[1] : "UTC" } : { line: i + 1, expr: m[1], platform, kind: m[2] === "rate" ? "rate" : "once" });
        return;
      }
      m = l.match(/^\s*schedule\s*=\s*"([^"]+)"/);
      if (m && res.type === "google_cloud_scheduler_job") {
        const tz = block().match(/time_zone\s*=\s*"([^"]+)"/);
        out.push({ line: i + 1, expr: m[1], platform: "Google Cloud Scheduler", dialect: "cron", tz: tz ? tz[1] : "UTC", tzNote: tz ? null : "no time_zone: Cloud Scheduler defaults to UTC" });
      } else if (m && looksCron(m[1]) && !templated(m[1])) out.push({ line: i + 1, expr: m[1], platform: `Terraform (${res.type})`, dialect: guessDialect(m[1]), tz: null, tzNote: "zone depends on the provider" });
    });
    return out;
  },
});

// --- SQL: pg_cron ---
// cron.schedule(schedule, command) or cron.schedule(job_name, schedule, command); strings are '...' or $$...$$ / $tag$...$tag$.
D.push({
  id: "pg_cron",
  match: p => /\.sql$/i.test(p),
  scan(text, path) {
    const out = [], mk = mask(text, path);
    for (const m of mk.code.matchAll(/cron\.schedule(?:_in_database)?\s*\(/gi)) {
      if (mk.inStr[m.index]) continue;
      const args = [], re = /\s*(?:'((?:[^']|'')*)'|\$(\w*)\$([\s\S]*?)\$\2\$|([^,()]+))\s*(,|\))/gy;
      re.lastIndex = m.index + m[0].length;
      for (let k = 0, x; k < 4 && (x = re.exec(text)); k++) { args.push(x[1] ?? x[3] ?? (x[4] || "").trim()); if (x[5] === ")") break; }
      const v = (args.length >= 3 ? args[1] : args[0] || "").replace(/''/g, "'").trim();
      const line = lineAt(text, m.index);
      const sec = v.match(/^(\d+)\s+seconds?$/i);
      if (sec) out.push({ line, expr: v, platform: "pg_cron", kind: "interval", ...(+sec[1] < 1 || +sec[1] > 59 ? { problem: `pg_cron only accepts 1-59 seconds ("${v}")` } : {}) });
      else if (v) out.push({ line, expr: v, platform: "pg_cron", dialect: "pgcron", tz: "UTC", tzNote: "pg_cron uses GMT unless cron.timezone is set" });
    }
    return out;
  },
});

// --- systemd timers: list them, the calendar syntax isn't cron ---
D.push({
  id: "systemd",
  match: p => /\.timer$/i.test(p),
  scan(text) {
    const out = [];
    text.split("\n").forEach((l, i) => { const m = l.match(/^\s*(OnCalendar|OnBootSec|OnUnitActiveSec|OnActiveSec)\s*=\s*(.+)$/); if (m) out.push({ line: i + 1, expr: `${m[1]}=${m[2].trim()}`, platform: "systemd timer", kind: "systemd" }); });
    return out;
  },
});

// --- Code: Spring, Quartz, node-cron / cron / node-schedule / croner, Celery, APScheduler, Airflow, Dagster, Prefect,
// Azure, Netlify, Hangfire, Go ---
const CODE = /\.(java|kt|kts|scala|groovy|js|mjs|cjs|ts|mts|cts|jsx|tsx|py|cs|go|rb|php|rs|ex|exs)$/i;
const JS = /\.(js|mjs|cjs|ts|mts|cts|jsx|tsx)$/i, PY = /\.py$/i, JVM = /\.(java|kt|kts|scala|groovy)$/i;
const STR = `(?:"((?:[^"\\\\\\n]|\\\\.)*)"|'((?:[^'\\\\\\n]|\\\\.)*)'|\`([^\`]*)\`)`; // one quoted string, 3 capture groups
const s3 = (m, i) => m[i] ?? m[i + 1] ?? m[i + 2];
// The argument text of the call whose "(" is at or after `from` (balanced parens, quotes skipped), max 3000 chars.
function callArgs(text, from) {
  const open = text.indexOf("(", from);
  if (open < 0 || open - from > 200) return "";
  let depth = 0, q = null;
  for (let i = open; i < text.length && i < open + 3000; i++) {
    const ch = text[i];
    if (q) { if (ch === "\\") i++; else if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'" || ch === "`") q = ch;
    else if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1, open + 400);
}
// Blank out comments (keeping newlines, so offsets and line numbers stay put) and mark string literals,
// so commented-out code and code-inside-strings don't count as schedules.
function mask(text, path) {
  const py = /\.py$/i.test(path), sql = /\.sql$/i.test(path), hashC = py || /\.(rb|ex|exs)$/i.test(path);
  const js = /\.(js|mjs|cjs|ts|mts|cts|jsx|tsx)$/i.test(path), cs = /\.cs$/i.test(path), kt = /\.(kt|kts|scala)$/i.test(path);
  const out = text.split(""), inStr = new Uint8Array(text.length + 1);
  const blank = (a, b) => { for (let k = a; k < b; k++) if (out[k] !== "\n") out[k] = " "; };
  for (let i = 0; i < text.length;) {
    const c = text[i], two = text.slice(i, i + 2), three = text.slice(i, i + 3);
    if ((!hashC && !sql && two === "//") || (hashC && c === "#") || (sql && two === "--")) { const e = text.indexOf("\n", i); const end = e < 0 ? text.length : e; blank(i, end); i = end; continue; }
    if (!hashC && two === "/*") {
      let end = text.length;
      if (kt) { // Kotlin/Scala block comments nest
        let depth = 0;
        for (let k = i; k < text.length - 1; k++) {
          if (text[k] === "/" && text[k + 1] === "*") { depth++; k++; }
          else if (text[k] === "*" && text[k + 1] === "/") { k++; if (--depth === 0) { end = k + 1; break; } }
        }
      } else { const e = text.indexOf("*/", i + 2); if (e >= 0) end = e + 2; }
      blank(i, end); i = end; continue;
    }
    if (js && c === "/" && /(^|[(,=:[!&|?{};+\-*%<>~^]|\breturn|\btypeof|\bcase)\s*$/.test(text.slice(Math.max(0, i - 12), i).replace(/^.*\n/s, "\n").replace(/^\n/, ""))) {
      // regex literal: skip to its closing slash (escapes and [...] classes respected)
      let j = i + 1, cls = false;
      while (j < text.length && text[j] !== "\n" && (cls || text[j] !== "/")) { if (text[j] === "\\") j++; else if (text[j] === "[") cls = true; else if (text[j] === "]") cls = false; j++; }
      if (text[j] === "/") { inStr.fill(1, i + 1, j); i = j + 1; continue; }
    }
    if (cs && c === '"' && /@\$?$|\$@$/.test(text.slice(Math.max(0, i - 2), i))) { // C# verbatim string: no escapes, "" is a quote
      let j = i + 1;
      while (j < text.length && !(text[j] === '"' && text[j + 1] !== '"')) j += text[j] === '"' ? 2 : 1;
      inStr.fill(1, i + 1, j); i = j + 1; continue;
    }
    if (sql && c === "$") { const t = text.slice(i, i + 40).match(/^\$(\w*)\$/); if (t) { const e = text.indexOf(t[0], i + t[0].length); const end = e < 0 ? text.length : e + t[0].length; inStr.fill(1, i + t[0].length, end - t[0].length); i = end; continue; } }
    if ((py || /\.(java|kt|scala)$/i.test(path)) && (three === '"""' || three === "'''")) { const e = text.indexOf(three, i + 3); const end = e < 0 ? text.length : e + 3; inStr.fill(1, i + 3, end - 3); i = end; continue; }
    if (c === '"' || c === "'" || c === "`") {
      if (c === "'" && /\.(java|kt|cs|go|rs|scala)$/i.test(path) && text[i + 2] === "'") { i += 3; continue; } // char literal
      let j = i + 1;
      while (j < text.length && text[j] !== c && (c === "`" || text[j] !== "\n")) j += text[j] === "\\" ? 2 : 1;
      inStr.fill(1, i + 1, j); i = j + 1; continue;
    }
    i++;
  }
  return { code: out.join(""), inStr };
}
// Split call arguments at top-level commas (outside quotes and brackets).
function topArgs(args) {
  const parts = []; let depth = 0, q = null, start = 0;
  for (let i = 0; i < args.length; i++) {
    const ch = args[i];
    if (q) { if (ch === "\\") i++; else if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'" || ch === "`") q = ch;
    else if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
    else if (ch === "," && depth === 0) { parts.push(args.slice(start, i)); start = i + 1; }
  }
  parts.push(args.slice(start));
  return parts.map(x => x.trim()).filter(Boolean);
}
const isFn = a => /=>|^\s*(async\s+)?function\b|^\s*\w+\s*$/.test(a);
// Zone from an options argument, ignoring callbacks.
const optZone = (args, re) => zoneOf(topArgs(args).slice(1).filter(a => !isFn(a)).join(","), re);
// Nearest enclosing call (one of the openers) whose argument list contains position `at`.
function enclosing(text, at, opener) {
  const from = Math.max(0, at - 2000), before = text.slice(from, at);
  for (const o of [...before.matchAll(opener)].reverse()) {
    const start = from + o.index, open = text.indexOf("(", start);
    const args = callArgs(text, start);
    if (open >= 0 && open < at && open + 1 + args.length >= at) return args;
  }
  return null;
}
const PYZONE = /(?:timezone|tz|execution_timezone)\s*=\s*(?:(?:pendulum\.timezone|ZoneInfo|pytz\.timezone|gettz|tz\.gettz)\s*\(\s*)?["']([^"']+)["']/;
const zoneOf = (s, re) => { const m = s && s.match(re); return m ? m[1] : null; };
const IANA = /["'`]((?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)\/[A-Za-z0-9_+\-\/]+|UTC)["'`]/;
const CODE_RULES = [
  // Spring @Scheduled(cron = "...", zone = "...")
  { lang: JVM, re: new RegExp(`@Scheduled\\s*\\(`, "g"), f: (m, path, text) => {
      const args = callArgs(text, m.index), c = args.match(new RegExp(`\\bcron\\s*=\\s*${STR}`));
      if (!c) return null;
      const z = zoneOf(args, /zone\s*=\s*"([^"]*)"/);
      return { expr: s3(c, 1), platform: "Spring @Scheduled", dialect: "spring", tz: z, tzNote: z ? null : "the JVM's default time zone", strict: true };
    } },
  // Quartz cronSchedule("...").inTimeZone(TimeZone.getTimeZone("..."))
  { lang: JVM, re: new RegExp(`(?:cronSchedule|CronExpression|withCronSchedule|CronTrigger(?:Factory)?)\\s*\\(\\s*${STR}`, "g"), f: (m, path, text) => {
      const z = zoneOf(text.slice(m.index, m.index + 400).split(/;\s*\n/)[0], /inTimeZone\s*\(\s*(?:TimeZone\.getTimeZone|ZoneId\.of|TimeZone\.getTimeZone\(ZoneId\.of)\s*\(\s*"([^"]+)"/);
      return { expr: s3(m, 1), platform: "Quartz", dialect: "quartz", tz: z, tzNote: z ? null : "the JVM's default time zone (no inTimeZone())", strict: true };
    } },
  // NestJS @Cron('...', { timeZone })
  { lang: JS, re: new RegExp(`@Cron\\s*\\(\\s*${STR}`, "g"), f: (m, path, text) => {
      const z = optZone(callArgs(text, m.index), /timeZone\s*:\s*["'`]([^"'`]+)/);
      return { expr: s3(m, 1), platform: "NestJS @Cron", dialect: "node", tz: z, tzNote: z ? null : "the process's local time zone (TZ)", strict: true };
    } },
  // node-cron cron.schedule('...'), node-schedule scheduleJob('...'), new CronJob('...', fn, onComplete, start, 'Zone'), CronJob.from({cronTime}), croner Cron('...')
  { lang: JS, re: new RegExp(`(?:\\bcron\\.schedule|\\bschedule\\.scheduleJob|\\bscheduleJob|new\\s+CronJob|\\bCronJob\\.from\\s*\\(\\s*\\{[^}]*?cronTime\\s*:|\\bnew\\s+Cron|(?<![.@\\w])Cron)\\s*\\(?\\s*${STR}`, "g"), f: (m, path, text) => {
      const args = callArgs(text, m.index);
      const z = optZone(args, /(?:timezone|timeZone|tz)\s*:\s*["'`]([^"'`]+)/) || (/CronJob/.test(m[0]) ? zoneOf(topArgs(args).slice(4).join(","), IANA) : null);
      return { expr: s3(m, 1), platform: "Node.js cron library", dialect: "node", tz: z, tzNote: z ? null : "the process's local time zone (TZ)", strict: true };
    } },
  // Netlify: schedule("...", handler) or export const config = { schedule: "..." }
  { lang: JS, re: new RegExp(`(?:\\bschedule\\s*\\(\\s*|\\bschedule\\s*:\\s*)${STR}`, "g"), f: (m, path) => /netlify/i.test(path) || /@netlify\/functions/.test(m.input) ? { expr: s3(m, 1), platform: "Netlify scheduled function", dialect: "cron", tz: "UTC" } : null },
  // Celery crontab(minute=..., hour=...) / crontab('0', '4', '*')
  { lang: PY, re: /\bcrontab\s*\(/g, f: (m, path, text) => /beat_schedule|BEAT_SCHEDULE|add_periodic_task|periodic_task|celery/i.test(text) ? celery(callArgs(text, m.index), text) : null },
  // Airflow DAG(schedule="..."/schedule_interval="..."), @dag(schedule=...), CronTriggerTimetable("...", timezone=...)
  { lang: PY, re: new RegExp(`\\bschedule(?:_interval)?\\s*=\\s*${STR}`, "g"), f: (m, path, text) => airflow(m, text) },
  { lang: PY, re: new RegExp(`\\bCron(?:Trigger|DataInterval)Timetable\\s*\\(\\s*(?:cron\\s*=\\s*)?${STR}`, "g"), f: (m, path, text) => {
      const z = zoneOf(callArgs(text, m.index), PYZONE);
      return { expr: s3(m, 1), platform: "Airflow timetable", dialect: "cron", tz: z || "UTC", tzNote: z ? null : "no timezone: UTC", strict: true };
    } },
  // Dagster ScheduleDefinition(cron_schedule="..." | [...], execution_timezone=...), @schedule(...)
  { lang: PY, re: /\bcron_schedule\s*=\s*/g, f: (m, path, text) => {
      const rest = text.slice(m.index + m[0].length, m.index + m[0].length + 600);
      const list = rest.startsWith("[") ? rest.slice(1, rest.indexOf("]")) : (rest.match(new RegExp(`^${STR}`)) || [""])[0];
      const z = zoneOf(enclosing(text, m.index, /\b(?:ScheduleDefinition|build_schedule_from_partitioned_job|schedule)\s*\(/g), PYZONE);
      return [...list.matchAll(new RegExp(STR, "g"))].map(x => ({ expr: s3(x, 1), platform: "Dagster schedule", dialect: "cron", tz: z || "UTC", tzNote: z ? null : "no execution_timezone: UTC", strict: true }));
    } },
  // Prefect CronSchedule(cron=..., timezone=...) / Cron(...) / flow.serve(cron=...) / .deploy(cron=...)
  { lang: PY, re: new RegExp(`\\b(?:CronSchedule|Cron)\\s*\\(\\s*(?:cron\\s*=\\s*)?${STR}`, "g"), f: (m, path, text) => {
      if (!/prefect/.test(text)) return null;
      const z = zoneOf(callArgs(text, m.index), PYZONE);
      return { expr: s3(m, 1), platform: "Prefect schedule", dialect: "cron", tz: z || "UTC", tzNote: z ? null : "no timezone: UTC", strict: true };
    } },
  { lang: PY, re: /\.(?:serve|deploy|to_deployment)\s*\(/g, f: (m, path, text) => {
      if (!/prefect/.test(text)) return null;
      const args = callArgs(text, m.index), c = args.match(new RegExp(`\\bcron\\s*=\\s*${STR}`));
      return c ? { expr: s3(c, 1), platform: "Prefect deployment", dialect: "cron", tz: "UTC", tzNote: "Prefect deployments default to UTC", strict: true } : null;
    } },
  // APScheduler: CronTrigger.from_crontab("..."), CronTrigger(hour=...), add_job(f, 'cron', ...), @scheduled_job('cron', ...)
  { lang: PY, re: new RegExp(`CronTrigger\\.from_crontab\\s*\\(\\s*${STR}`, "g"), f: (m, path, text) => {
      const z = zoneOf(callArgs(text, m.index), PYZONE);
      return { expr: s3(m, 1), platform: "APScheduler", dialect: "apscheduler", tz: z, tzNote: z ? null : "the scheduler's timezone (default: local)", strict: true };
    } },
  { lang: PY, re: /(?<![.\w])CronTrigger\s*\(|\b(?:add_job|scheduled_job)\s*\(/g, f: (m, path, text) => {
      const args = callArgs(text, m.index);
      if (!/^CronTrigger/.test(m[0]) && !/^\s*(?:[\w.]+\s*,\s*)?["']cron["']/.test(args) && !/trigger\s*=\s*["']cron["']/.test(args)) return null;
      return apscheduler(args);
    } },
  // Azure Functions: C# [TimerTrigger("...")], Python @app.timer_trigger(schedule="...") / @app.schedule(schedule=...), JS app.timer('x', { schedule: '...' })
  { re: new RegExp(`(?:TimerTrigger\\s*\\(\\s*|(?:timer_trigger|app\\.schedule)\\s*\\([^)]*?schedule\\s*=\\s*|app\\.timer\\s*\\([^{]*\\{[^}]*?schedule\\s*:\\s*)${STR}`, "g"), f: () => null, g: m => ({ expr: s3(m, 1), platform: "Azure Functions timer", dialect: "ncrontab", tz: "UTC", tzNote: "UTC unless WEBSITE_TIME_ZONE / TZ is set on the app", strict: true }) },
  // Hangfire RecurringJob.AddOrUpdate(..., "cron", new RecurringJobOptions { TimeZone = ... })
  { lang: /\.cs$/i, re: /RecurringJob\.AddOrUpdate\b/g, f: (m, path, text) => {
      const args = callArgs(text, m.index);
      const strs = [...args.matchAll(new RegExp(STR, "g"))].map(x => s3(x, 1)).filter(v => looksCron(v) || /^@/.test(v));
      if (!strs.length) return null;
      const win = zoneOf(args + text.slice(m.index, m.index + 600), /FindSystemTimeZoneById\s*\(\s*"([^"]+)"/), local = /TimeZoneInfo\.Local/.test(args);
      const z = win && validTz(win) ? win : null;
      return { expr: strs[strs.length - 1], platform: "Hangfire", dialect: "cron", tz: z || (win || local ? null : "UTC"),
        tzNote: z ? null : win ? `Windows/other zone id "${win}" (not checked)` : local ? "TimeZoneInfo.Local: the server's zone" : "UTC unless a TimeZone option is passed" };
    } },
  // Go robfig/cron: c.AddFunc("...", f); cron.WithSeconds() → 6 fields
  { lang: /\.go$/i, re: new RegExp(`\\.(?:AddFunc|AddJob|Schedule)\\s*\\(\\s*${STR}`, "g"), f: (m, path, text) => {
      let v = s3(m, 1), z = null;
      const pre = v.match(/^(?:CRON_TZ|TZ)=(\S+)\s+(.*)$/);
      if (pre) { z = pre[1]; v = pre[2]; }
      if (/^@every\s/.test(v)) return { expr: v, platform: "Go robfig/cron", kind: "every" };
      if (!looksCron(v)) return null;
      return { expr: v, platform: "Go robfig/cron", dialect: /WithSeconds\s*\(/.test(text) ? "node" : "cron", tz: z, tzNote: z ? null : "the cron's Location (default: local)", strict: true };
    } },
];
// Azure rule matches in any language; give it the same shape as the others.
CODE_RULES.forEach(r => { if (r.g) r.f = r.g; });
function airflow(m, text) {
  // Only inside a DAG(...) / @dag(...) call: the nearest call opener before the match.
  const before = text.slice(Math.max(0, m.index - 1500), m.index);
  const opener = [...before.matchAll(/\bDAG\s*\(|@dag\s*\(|\bdag\s*\(/g)].pop();
  if (!opener) return null;
  const start = m.index - before.length + opener.index;
  const args = callArgs(text, start);
  if (!args.includes(m[0])) return null;
  const v = s3(m, 1);
  if (/^@(once|continuous)$/.test(v)) return { expr: v, platform: "Airflow DAG", kind: v === "@once" ? "airflow_once" : "airflow_continuous" };
  const zone = zoneOf(args, /\btz\s*=\s*["']([^"']+)["']/) || zoneOf(args, /(?:pendulum\.timezone|ZoneInfo|pytz\.timezone)\s*\(\s*["']([^"']+)/);
  return { expr: v, platform: "Airflow DAG", dialect: "cron", tz: zone || "UTC", tzNote: zone ? "from the DAG's start_date zone" : "Airflow's default_timezone (UTC unless configured); a zone-aware start_date overrides it", strict: true };
}
function celeryTz(text) {
  return zoneOf(text, /(?:\bconf\.timezone|\bCELERY_TIMEZONE|^\s*timezone|\bconf\.update\([^)]*?\btimezone)\s*[=:]?\s*=?\s*["']([^"']+)["']/m) || zoneOf(text, /\btimezone\s*=\s*["']([^"']+)["']/);
}
function celery(args, text) {
  args = args.trim();
  const kw = {}, pos = [];
  // split top-level commas
  for (const part of topArgs(args)) {
    const k = part.match(/^(\w+)\s*=\s*(.*)$/s);
    const val = (k ? k[2] : part).trim(), lit = val.match(/^["']([^"']*)["']$|^(\d+)$/);
    if (!lit) return null; // a variable or expression: can't resolve
    const v = String(lit[1] ?? lit[2]).replace(/\s+/g, "");
    if (k) kw[k[1]] = v; else pos.push(v);
  }
  // positional order: minute, hour, day_of_week, day_of_month, month_of_year
  ["minute", "hour", "day_of_week", "day_of_month", "month_of_year"].forEach((k, i) => { if (pos[i] !== undefined && !(k in kw)) kw[k] = pos[i]; });
  const keys = ["minute", "hour", "day_of_month", "month_of_year", "day_of_week"];
  if (Object.keys(kw).some(k => !keys.includes(k) && k !== "nowfun" && k !== "app")) return null;
  const z = celeryTz(text);
  return { expr: keys.map(k => kw[k] ?? "*").join(" "), platform: "Celery beat", dialect: "celery", tz: z || "UTC", tzNote: z ? "from the Celery timezone setting in this file" : "Celery's timezone setting (default UTC)", from: `crontab(${args})`, strict: true };
}
function apscheduler(args) {
  const kw = {};
  for (const x of args.matchAll(/\b(year|month|day|week|day_of_week|hour|minute|second)\s*=\s*(?:["']([^"']*)["']|(\d+))/g)) kw[x[1]] = String(x[2] ?? x[3]).trim();
  const tz = zoneOf(args, PYZONE);
  if (kw.day && /[a-z]/i.test(kw.day)) {
    if (/^last$/i.test(kw.day)) kw.day = "L";
    else return { expr: `day="${kw.day}"`, platform: "APScheduler", kind: "aps_day", tz };
  }
  for (const k in kw) kw[k] = kw[k].replace(/\s+/g, "");
  if (/\b(?:year|month|day|week|day_of_week|hour|minute|second)\s*=\s*[A-Za-z_]/.test(args)) return null;
  // APScheduler: fields more significant than the most significant one given are "*", less significant ones default to their minimum.
  const order = ["year", "month", "day", "week", "day_of_week", "hour", "minute", "second"];
  const given = order.filter(k => k in kw);
  if (!given.length) return null;
  const first = order.indexOf(given[0]);
  const val = (k, min) => kw[k] ?? (order.indexOf(k) > first ? min : "*");
  if ("year" in kw || "week" in kw) return { expr: given.map(k => `${k}=${kw[k]}`).join(", "), platform: "APScheduler", kind: "aps_week" };
  const dow = kw.day_of_week ?? "*";
  const sec = val("second", "0");
  const expr = `${val("minute", "0")} ${val("hour", "0")} ${val("day", "*")} ${val("month", "*")} ${dow}`;
  return { expr, platform: "APScheduler", dialect: "apscheduler", tz: tz || null, tzNote: tz ? null : "the scheduler's timezone (default: local)", from: `CronTrigger(${given.map(k => `${k}=${kw[k]}`).join(", ")})`, seconds: sec !== "0" ? sec : null, strict: true };
}
D.push({
  id: "code",
  match: p => CODE.test(p),
  scan(text, path) {
    if (!/cron|schedul|TimerTrigger|Recurring/i.test(text)) return [];
    const out = [], seen = new Set(), raw = text, mk = mask(text, path);
    text = mk.code;
    for (const r of CODE_RULES) {
      if (r.lang && !r.lang.test(path)) continue;
      for (const m of text.matchAll(r.re)) {
        if (mk.inStr[m.index]) continue;
        let hits = r.f(m, path, text);
        if (!hits) continue;
        if (!Array.isArray(hits)) hits = [hits];
        const line = lineAt(raw, m.index + (m[0].length - m[0].trimStart().length));
        for (const hit of hits) {
          if (hit.expr == null || seen.has(line + "|" + hit.expr)) continue;
          seen.add(line + "|" + hit.expr);
          if (!hit.kind && templated(hit.expr)) { out.push({ line, expr: hit.expr, platform: hit.platform, kind: "dynamic" }); continue; }
          if (!hit.kind && !hit.strict && !looksCron(hit.expr)) continue;
          delete hit.strict;
          out.push({ line, ...hit });
        }
      }
    }
    return out;
  },
});

export const DETECTORS = D;
export function detect(path, text, opts = {}) { // opts.now: ms epoch for next-run times (default: the clock)
  const out = [];
  for (const d of D) if (d.match(path)) for (const f of d.scan(text, path, opts)) out.push({ file: path, ...f });
  out.sort((a, b) => a.line - b.line);
  return out;
}
