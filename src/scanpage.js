// /find-cron-jobs: paste a config or source file, see every schedule in it (cronscan's detectors).
import { findSchedules } from "./findschedules.js";
import { layout, esc } from "./pages.js";

export const SCAN_PATH = "/find-cron-jobs";
const SAMPLE_PATH = "k8s/backup.yaml";
const SAMPLE = `apiVersion: batch/v1
kind: CronJob
metadata:
  name: backup
spec:
  schedule: "30 2 * * *"
  timeZone: "Europe/Berlin"
---
apiVersion: batch/v1
kind: CronJob
metadata:
  name: report
spec:
  schedule: "0 9 31 */2 *"`;

function report(r) {
  const li = (cls, icon, t) => `<p class="${cls}">${icon} ${esc(t)}</p>`;
  const one = s => `<div class="card ${s.errors.length ? "bad" : "good"}">
<h3>${s.errors.length ? "✗" : "✓"} <code>${esc(s.expression)}</code> <small>${esc(s.platform)} · line ${s.line}${s.kind ? "" : ` · ${esc(s.zone || "zone unknown, shown in UTC")}`}</small></h3>
${s.description ? `<p class="desc">${esc(s.description)}${s.interval ? ` <small>${esc(s.interval)}</small>` : ""}</p>` : ""}
${s.next ? `<p class="mono">next: ${esc(s.next.replace("T", " ").replace(":00Z", " UTC"))}${s.next_in_zone ? ` = ${esc(s.next_in_zone)} ${esc(s.zone)}` : ""}</p>` : ""}
${s.errors.map(e => li("err", "✗", e)).join("")}${s.warnings.map(w => li("warn", "⚠", w)).join("")}${s.notes.map(n => li("dim", "·", n)).join("")}</div>`;
  return `<p class="desc">${esc(r.summary)}</p>${r.schedules.map(one).join("")}`;
}

export function scanPage(path, content) {
  path = path ?? SAMPLE_PATH; content = content ?? SAMPLE;
  let out;
  try {
    const r = findSchedules({ files: [{ path: path || "file.yaml", content }] });
    out = r.schedules.length ? report(r) : `<p class="warn">No schedule found. The file name matters: crontab, wrangler.toml, vercel.json, serverless.yml, *.tf, *.sql, .github/workflows/x.yml, a .java/.py/.js file...</p>`;
  } catch (e) { out = `<p class="err">✗ ${esc(e.message)}</p>`; }
  return layout({
    title: "Find every cron job in a file: Kubernetes, crontab, AWS, Vercel, Cloudflare, Spring, Celery, Airflow",
    desc: "Paste a config or source file and see every scheduled job in it: what it means, which time zone it runs in, the next run in UTC, and mistakes. Kubernetes CronJob, crontab, GitHub Actions, AWS EventBridge, Terraform, Vercel, Cloudflare, Spring, Quartz, Celery, APScheduler, Airflow and more.",
    path: SCAN_PATH,
    body: `<h1>Find the cron jobs in a file</h1>
<p>Give the file's path (it decides how the file is read) and paste its content. Nothing is stored.
For a whole repository, run <code>npx github:unitwakes/cronscan</code> in it (<a href="https://github.com/unitwakes/cronscan">cronscan</a>, no dependencies).</p>
<form method="post" action="${SCAN_PATH}"><input name="path" value="${esc(path)}" aria-label="file path" size="40"><br>
<textarea name="content" rows="12" aria-label="file content" spellcheck="false">${esc(content)}</textarea><br><button>Find schedules</button></form>
<style>textarea{width:100%;font:13px/1.4 ui-monospace,monospace;background:#161b22;color:inherit;border:1px solid #30363d;border-radius:6px;padding:.6em;margin:.4em 0}
.card{border:1px solid #30363d;border-left:4px solid #3fb950;border-radius:6px;padding:.2em .9em .5em;margin:1em 0}.card.bad{border-left-color:#f85149}.err{color:#f85149}.card h3 small{color:#8b949e;font-weight:400}</style>
${out}
<h2>What it reads</h2>
<p>GitHub Actions workflows, Kubernetes CronJob and Argo CronWorkflow, crontab files (<code>CRON_TZ</code>, <code>cron.d</code> format),
Cloudflare <code>wrangler.toml</code>, <code>vercel.json</code>, Netlify, AWS <code>cron()</code>/<code>rate()</code> in serverless.yml, SAM, CloudFormation and Terraform,
Google Cloud Scheduler, pg_cron, Render, Railway, Spring <code>@Scheduled</code>, Quartz, node-cron / cron / NestJS <code>@Cron</code>, Celery beat,
APScheduler, Airflow, Dagster, Prefect, Azure Functions timers, Hangfire, Go robfig/cron, systemd timers, and <code>schedule:</code>/<code>cron:</code> keys in any YAML, JSON or TOML.</p>
<p>Each platform has its own dialect (Spring's 1 is Monday, Quartz's and Cloudflare's 1 is Sunday, APScheduler's 0 is Monday) and its own
default zone (UTC, the server's local time, the JVM's default...). The checker reads each one the way that platform does.</p>
<p class="dim">API: <code>POST /api/scan</code> with <code>{"files":[{"path":"...","content":"..."}]}</code>. MCP tool: <code>find_schedules</code> at <code>https://cron.unitwakes.dev/mcp</code>.</p>`,
  });
}
