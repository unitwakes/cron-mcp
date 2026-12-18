// Find scheduled jobs in source files. Each detector looks at a path (and maybe the text) and returns raw finds:
//   { line, expr, platform, dialect?, tz?, tzNote?, kind?: "cron" | "rate" | "systemd" | "dynamic", seconds?: true, gha? }
// No YAML/TOML/HCL parsers: line-based scanning, tuned to how each platform documents its config.
import { checkGithubSchedule } from "./gha.js";

const unq = s => { s = String(s).trim(); const m = s.match(/^(["'`])(.*)\1$/s); return m ? m[2] : s; };
const lineAt = (text, idx) => text.slice(0, idx).split("\n").length;
const base = p => p.split("/").pop();
const ext = p => (base(p).match(/\.([^.]+)$/) || [, ""])[1].toLowerCase();
const CRONISH = /^(@(yearly|annually|monthly|weekly|daily|midnight|hourly)|(\S+\s+){4,6}\S+)$/i;
const looksCron = s => CRONISH.test(s.trim()) && /^[\d*@?LW#,\-\/\sA-Za-z]+$/.test(s.trim()) && (/[\d*]/.test(s) || /^@/.test(s.trim()));
const templated = s => /\{\{|\$\{|<%|%\{/.test(s);
// Strip a trailing YAML/TOML comment that isn't inside quotes.
const stripComment = v => { const m = v.match(/^\s*(["'])(.*?)\1/); return m ? m[0] : v.replace(/\s+#.*$/, ""); };

const D = [];

// --- GitHub Actions ---
D.push({
  id: "github-actions",
  match: p => /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i.test(p),
  scan(text) {
    if (!/^\s*schedule\s*:/m.test(text) && !/schedule\s*:\s*\[/.test(text)) return [];
    let r;
    try { r = checkGithubSchedule({ workflow: text, count: 1 }); } catch { return []; }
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
          if (s.value) out.push({ line: at(s.line), expr: s.value, platform: "Argo CronWorkflow", dialect: "cron", tz: tz ? tz.value : null, tzNote: tz ? null : "no timezone: the controller's local zone" });
          else t.split("\n").slice(s.line).every((l, j) => { const m = l.match(/^\s*-\s+["']?(.+?)["']?\s*$/); if (!m) return /^\s*$/.test(l); out.push({ line: at(s.line + j + 1), expr: m[1], platform: "Argo CronWorkflow", dialect: "cron", tz: tz ? tz.value : null }); return true; });
        }
        continue;
      }
      // AWS: CloudFormation / SAM / serverless. cron(...) and rate(...) values under any key.
      for (const m of t.matchAll(/^(\s*)(-\s+)?([\w]+)\s*:\s*["']?((cron|rate)\(([^)\n]*)\))/gim)) {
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
D.push({
  id: "pg_cron",
  match: p => /\.sql$/i.test(p),
  scan(text) {
    const out = [];
    for (const m of text.matchAll(/cron\.schedule(?:_in_database)?\s*\(\s*(?:(?:'[^']*'|\$\$[^$]*\$\$)\s*,\s*)?'([^']+)'/gi)) {
      const v = m[1];
      if (/^\d+\s+seconds?$/i.test(v)) out.push({ line: lineAt(text, m.index), expr: v, platform: "pg_cron", kind: "interval" });
      else if (looksCron(v)) out.push({ line: lineAt(text, m.index), expr: v, platform: "pg_cron", dialect: "cron", tz: "UTC", tzNote: "pg_cron uses GMT unless cron.timezone is set" });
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

// --- Code: Spring, Quartz, node-cron / cron / node-schedule / croner, Celery, APScheduler, Azure, Netlify, Hangfire ---
const CODE = /\.(java|kt|kts|scala|groovy|js|mjs|cjs|ts|mts|cts|jsx|tsx|py|cs|go|rb|php|rs|ex|exs)$/i;
const STR = `(?:"((?:[^"\\\\\\n]|\\\\.)*)"|'((?:[^'\\\\\\n]|\\\\.)*)'|\`([^\`]*)\`)`; // one quoted string, 3 capture groups
const s3 = (m, i) => m[i] ?? m[i + 1] ?? m[i + 2];
const CODE_RULES = [
  // Spring @Scheduled(cron = "...", zone = "...")
  { re: new RegExp(`@Scheduled\\s*\\(([^)]*?)\\bcron\\s*=\\s*${STR}([^)]*)\\)`, "g"), f: m => {
      const rest = m[1] + m[5], z = rest.match(/zone\s*=\s*"([^"]*)"/);
      return { expr: s3(m, 2), platform: "Spring @Scheduled", dialect: "spring", tz: z ? z[1] : null, tzNote: z ? null : "the JVM's default time zone" };
    } },
  // Quartz
  { re: new RegExp(`(?:cronSchedule|CronExpression|withCronSchedule|CronTrigger(?:Factory)?)\\s*\\(\\s*${STR}`, "g"), f: m => ({ expr: s3(m, 1), platform: "Quartz", dialect: "quartz", tz: null, tzNote: "the JVM's default time zone unless inTimeZone() is set" }) },
  // node-cron cron.schedule('...'), node-schedule scheduleJob('...'), new CronJob('...'), CronJob.from({cronTime}), croner Cron('...')
  { re: new RegExp(`(?:\\bcron\\.schedule|\\bschedule\\.scheduleJob|\\bscheduleJob|new\\s+CronJob|\\bCronJob\\.from\\s*\\(\\s*\\{[^}]*?cronTime\\s*:|\\bnew\\s+Cron|\\bCron)\\s*\\(?\\s*${STR}([^\\n]*)`, "g"), f: m => {
      const z = m[4] && m[4].match(/(?:timezone|timeZone|tz)\s*:\s*["'`]([^"'`]+)/);
      return { expr: s3(m, 1), platform: "Node.js cron library", dialect: "node", tz: z ? z[1] : null, tzNote: z ? null : "the process's local time zone (TZ)" };
    } },
  // NestJS @Cron('...', { timeZone })
  { re: new RegExp(`@Cron\\s*\\(\\s*${STR}([^)]*)\\)`, "g"), f: m => {
      const z = m[4] && m[4].match(/timeZone\s*:\s*["'`]([^"'`]+)/);
      return { expr: s3(m, 1), platform: "NestJS @Cron", dialect: "node", tz: z ? z[1] : null, tzNote: z ? null : "the process's local time zone (TZ)" };
    } },
  // Netlify: schedule("...", handler) or export const config = { schedule: "..." }
  { re: new RegExp(`(?:\\bschedule\\s*\\(\\s*|\\bschedule\\s*:\\s*)${STR}`, "g"), f: (m, path) => /netlify/i.test(path) || /@netlify\/functions/.test(m.input) ? { expr: s3(m, 1), platform: "Netlify scheduled function", dialect: "cron", tz: "UTC" } : null },
  // Vercel / generic JS objects with a cron-looking `schedule:` / `cron:` property are left to configs; too noisy in code.
  // Celery crontab(minute=..., hour=...)
  { re: /\bcrontab\s*\(([^)]*)\)/g, f: m => /beat_schedule|CELERYBEAT_SCHEDULE|add_periodic_task|periodic_task/.test(m.input) ? celery(m[1]) : null },
  // Airflow DAG(schedule="..."/schedule_interval="..."), @dag(schedule=...)
  { re: new RegExp(`\\bschedule(?:_interval)?\\s*=\\s*${STR}`, "g"), f: (m, path) => /\.py$/.test(path) && /\bDAG\b|@dag\b|from airflow/.test(m.input) ? airflow(m) : null },
  // Dagster ScheduleDefinition(cron_schedule=..., execution_timezone=...)
  { re: new RegExp(`\\bcron_schedule\\s*=\\s*${STR}([^)]*)`, "g"), f: m => {
      const z = (m[4] || "").match(/execution_timezone\s*=\s*["']([^"']+)/);
      return { expr: s3(m, 1), platform: "Dagster schedule", dialect: "cron", tz: z ? z[1] : "UTC", tzNote: z ? null : "no execution_timezone: UTC" };
    } },
  // Prefect CronSchedule(cron=..., timezone=...) / Cron(...)
  { re: new RegExp(`\\b(?:CronSchedule|Cron)\\s*\\(\\s*(?:cron\\s*=\\s*)?${STR}([^)]*)`, "g"), f: m => {
      if (!/prefect/.test(m.input)) return null;
      const z = (m[4] || "").match(/timezone\s*=\s*["']([^"']+)/);
      return { expr: s3(m, 1), platform: "Prefect schedule", dialect: "cron", tz: z ? z[1] : "UTC", tzNote: z ? null : "no timezone: UTC" };
    } },
  // APScheduler
  { re: new RegExp(`CronTrigger\\.from_crontab\\s*\\(\\s*${STR}([^)]*)\\)`, "g"), f: m => {
      const z = m[4] && m[4].match(/timezone\s*=\s*["']([^"']+)/);
      return { expr: s3(m, 1), platform: "APScheduler", dialect: "apscheduler", tz: z ? z[1] : null, tzNote: z ? null : "the scheduler's timezone (default: local)" };
    } },
  // Azure Functions: C# [TimerTrigger("...")], Python @app.timer_trigger(schedule="..."), JS app.timer('x', { schedule: '...' })
  { re: new RegExp(`(?:TimerTrigger\\s*\\(\\s*|timer_trigger\\s*\\([^)]*?schedule\\s*=\\s*|app\\.timer\\s*\\([^{]*\\{[^}]*?schedule\\s*:\\s*)${STR}`, "g"), f: m => ({ expr: s3(m, 1), platform: "Azure Functions timer", dialect: "ncrontab", tz: "UTC", tzNote: "UTC unless WEBSITE_TIME_ZONE / TZ is set on the app" }) },
  // Hangfire RecurringJob.AddOrUpdate(..., "cron" | Cron.Daily())
  { re: new RegExp(`RecurringJob\\.AddOrUpdate[^;]*?,\\s*${STR}`, "g"), f: m => looksCron(s3(m, 1)) ? { expr: s3(m, 1), platform: "Hangfire", dialect: "cron", tz: "UTC", tzNote: "UTC unless a TimeZone option is passed" } : null },
  // Go robfig/cron: c.AddFunc("...", f)
  { re: new RegExp(`\\.(?:AddFunc|AddJob|Schedule)\\s*\\(\\s*${STR}`, "g"), f: (m, path) => /\.go$/.test(path) && looksCron(s3(m, 1)) ? { expr: s3(m, 1), platform: "Go robfig/cron", dialect: "cron", tz: null, tzNote: "the cron's Location (default: local); CRON_TZ= prefix overrides" } : null },
];
function airflow(m) {
  const v = s3(m, 1);
  if (/^@(once|continuous)$/.test(v)) return { expr: v, platform: "Airflow DAG", kind: v === "@once" ? "airflow_once" : "airflow_continuous" };
  const z = m.input.match(/\btz\s*=\s*["']([^"']+)["']|pendulum\.timezone\(\s*["']([^"']+)/);
  const zone = z ? z[1] || z[2] : null;
  return { expr: v, platform: "Airflow DAG", dialect: "cron", tz: zone || "UTC", tzNote: zone ? "from the DAG's start_date zone (first one in the file)" : "Airflow's default_timezone (UTC unless configured); a zone-aware start_date overrides it" };
}
function celery(args) {
  const kw = {}; for (const m of args.matchAll(/(\w+)\s*=\s*(?:["']([^"']*)["']|(\d+))/g)) kw[m[1]] = String(m[2] ?? m[3]).replace(/\s+/g, "");
  if (/\w+\s*=\s*[A-Za-z_]/.test(args.replace(/=\s*["'][^"']*["']/g, "=''"))) return null; // variables: can't resolve
  const keys = ["minute", "hour", "day_of_month", "month_of_year", "day_of_week"];
  if (!keys.some(k => k in kw)) return Object.keys(kw).length ? null : { expr: "* * * * *", platform: "Celery beat", dialect: "cron", tz: "UTC", tzNote: "Celery's timezone setting (default UTC)", from: "crontab()" };
  return { expr: keys.map(k => kw[k] ?? "*").join(" "), platform: "Celery beat", dialect: "cron", tz: "UTC", tzNote: "Celery's timezone setting (default UTC)", from: `crontab(${args.trim()})` };
}
D.push({
  id: "code",
  match: p => CODE.test(p),
  scan(text, path) {
    if (!/cron|schedul|TimerTrigger|Recurring/i.test(text)) return [];
    const out = [], seen = new Set();
    for (const r of CODE_RULES) for (const m of text.matchAll(r.re)) {
      const hit = r.f(m, path);
      if (!hit || hit.expr == null) continue;
      const line = lineAt(text, m.index + (m[0].length - m[0].trimStart().length));
      if (seen.has(line + hit.expr)) continue;
      seen.add(line + hit.expr);
      if (!hit.kind && (templated(hit.expr) || (!looksCron(hit.expr) && hit.platform !== "Celery beat"))) { if (templated(hit.expr)) out.push({ line, expr: hit.expr, platform: hit.platform, kind: "dynamic" }); continue; }
      out.push({ line, ...hit });
    }
    return out;
  },
});

export const DETECTORS = D;
export function detect(path, text) {
  const out = [];
  for (const d of D) if (d.match(path)) for (const f of d.scan(text, path)) out.push({ file: path, ...f });
  return out;
}
