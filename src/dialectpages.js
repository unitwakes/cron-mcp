// One page per cron dialect: field layout, how it differs from crontab, and examples explained live by the engine.
import { explain } from "./explain.js";
import { layout, esc } from "./pages.js";

export const DIALECT_PAGES = {
  "/aws-eventbridge-cron": {
    dialect: "aws", name: "AWS EventBridge",
    title: "AWS EventBridge cron expressions, explained (with a checker)",
    desc: "How AWS EventBridge cron() works: six fields with a year, ? in one day field, weekdays 1-7 from Sunday, L, W and #. Paste an expression to see what it means and when it runs.",
    lede: "EventBridge rules and EventBridge Scheduler use <code>cron(minutes hours day-of-month month day-of-week year)</code>. It looks like crontab with an extra field, but three differences catch people out.",
    fields: [["minutes", "0-59", ", - * /"], ["hours", "0-23", ", - * /"], ["day-of-month", "1-31", ", - * ? / L W"], ["month", "1-12 or JAN-DEC", ", - * /"], ["day-of-week", "1-7 or SUN-SAT (1 = Sunday)", ", - * ? L #"], ["year", "1970-2199", ", - * /"]],
    diffs: [
      "<strong>One day field must be <code>?</code>.</strong> <code>cron(0 9 * * MON *)</code> is rejected; write <code>cron(0 9 ? * MON *)</code>. You can't say \"the 1st or any Monday\" in one rule.",
      "<strong>Weekdays count from 1 = Sunday.</strong> <code>2-6</code> is Monday to Friday, not Tuesday to Saturday. Names (<code>MON-FRI</code>) avoid the problem.",
      "<strong>Rules run in UTC.</strong> EventBridge Scheduler schedules take a time zone; classic rules don't (see <a href=\"/utc\">local time → UTC</a>).",
      "<code>L</code> = last day of the month (or <code>6L</code> = last Friday), <code>15W</code> = weekday nearest the 15th, <code>2#1</code> = first Monday. For a fixed interval, <code>rate(5 minutes)</code> is simpler.",
    ],
    examples: ["cron(0 9 ? * MON-FRI *)", "cron(0/15 * * * ? *)", "cron(0 18 L * ? *)", "cron(0 10 ? * 6L *)", "cron(0 8 ? * 2#1 *)", "cron(30 2 1 1,7 ? 2027)"],
  },
  "/quartz-cron": {
    dialect: "quartz", name: "Quartz",
    title: "Quartz cron expressions, explained (with a checker)",
    desc: "How Quartz CronTrigger expressions work: seconds first, optional year, ? in one day field, weekdays 1-7 from Sunday, L, W, #. Paste one to see what it means and when it runs.",
    lede: "Quartz (Java, and schedulers built on it) uses six or seven fields: <code>seconds minutes hours day-of-month month day-of-week [year]</code>.",
    fields: [["seconds", "0-59", ", - * /"], ["minutes", "0-59", ", - * /"], ["hours", "0-23", ", - * /"], ["day-of-month", "1-31", ", - * ? / L W"], ["month", "1-12 or JAN-DEC", ", - * /"], ["day-of-week", "1-7 or SUN-SAT (1 = Sunday)", ", - * ? / L #"], ["year (optional)", "1970-2099", ", - * /"]],
    diffs: [
      "<strong>Seconds come first.</strong> A crontab line pasted into Quartz is shifted by one field: <code>0 9 * * 1</code> becomes \"second 0, minute 9, every hour…\" and Quartz rejects it anyway (it needs a <code>?</code>).",
      "<strong>One day field must be <code>?</code>.</strong> <code>0 0 12 * * MON</code> throws \"Support for specifying both a day-of-week AND a day-of-month parameter is not implemented\".",
      "<strong>Weekdays count from 1 = Sunday</strong>, unlike crontab (0 = Sunday) and Spring (1 = Monday).",
      "<code>L</code>, <code>L-3</code>, <code>LW</code>, <code>15W</code>, <code>6L</code> (last Friday) and <code>6#3</code> (third Friday) are all supported.",
    ],
    examples: ["0 0 12 * * ?", "0 15 10 ? * MON-FRI", "0 0/5 14 * * ?", "0 15 10 L * ?", "0 15 10 ? * 6#3", "0 0 12 1/5 * ?", "0 30 9 ? * 2 2027"],
  },
  "/spring-cron": {
    dialect: "spring", name: "Spring @Scheduled",
    title: "Spring @Scheduled cron expressions, explained (with a checker)",
    desc: "How Spring's @Scheduled(cron = ...) works: six fields with seconds first, weekdays 0-7 (1 = Monday), both day fields must match, L, W and #. Paste one to see what it means and when it runs.",
    lede: "Spring's <code>@Scheduled(cron = \"…\")</code> takes six fields: <code>second minute hour day-of-month month day-of-week</code>. It's not Quartz, even though it borrows some of its syntax.",
    fields: [["second", "0-59", ", - * /"], ["minute", "0-59", ", - * /"], ["hour", "0-23", ", - * /"], ["day-of-month", "1-31", ", - * ? / L W"], ["month", "1-12 or JAN-DEC", ", - * /"], ["day-of-week", "0-7 or SUN-SAT (0 and 7 = Sunday, 1 = Monday)", ", - * ? / L #"]],
    diffs: [
      "<strong>Seconds come first</strong>, and there's no year field.",
      "<strong>Weekday 1 is Monday</strong> (like crontab, unlike Quartz). A Quartz expression with <code>2-6</code> moves one day later in Spring.",
      "<strong>Both day fields must match.</strong> Spring checks each field in turn, so <code>0 0 9 13 * FRI</code> means Friday the 13th. Crontab would run on every 13th <em>and</em> every Friday.",
      "<code>?</code> is accepted and means <code>*</code>. Spring 5.3+ supports <code>L</code>, <code>W</code>, <code>#</code> and macros like <code>@daily</code>.",
    ],
    examples: ["0 0 * * * *", "*/10 * * * * *", "0 0 9-17 * * MON-FRI", "0 0 9 13 * FRI", "0 0 0 L * *", "0 0 18 * * 5L", "0 0 9 ? * 1"],
  },
  "/cloudflare-cron-triggers": {
    dialect: "cloudflare", name: "Cloudflare Workers",
    title: "Cloudflare Workers cron triggers, explained (weekdays start at 1 = Sunday)",
    desc: "How Cloudflare Workers cron trigger expressions work: five fields in UTC, weekdays 1-7 from Sunday, L, W and #. Paste one to see what it means and when it runs.",
    lede: "Cloudflare cron triggers (<code>crons = [\"…\"]</code> in wrangler.toml) use five fields like crontab, run in UTC, and accept Quartz-style extensions.",
    fields: [["minute", "0-59", ", - * /"], ["hour", "0-23", ", - * /"], ["day-of-month", "1-31", ", - * / L W"], ["month", "1-12 or JAN-DEC", ", - * /"], ["day-of-week", "1-7 or SUN-SAT (1 = Sunday)", ", - * / L #"]],
    diffs: [
      "<strong>Weekdays count from 1 = Sunday.</strong> <code>0 9 * * 1-5</code>, copied from crontab, runs Sunday to Thursday. Use <code>MON-FRI</code>.",
      "<strong>Always UTC.</strong> There is no time zone setting: <a href=\"/cloudflare-workers-cron-timezone\">how to run at 9 AM local time</a>.",
      "<code>L</code> (last day), <code>W</code> (nearest weekday), <code>FRIL</code> (last Friday) and <code>MON#1</code> (first Monday) work.",
      "Changes to triggers can take up to 15 minutes to reach all of Cloudflare's network.",
    ],
    examples: ["*/30 * * * *", "0 9 * * MON-FRI", "0 9 * * 2-6", "0 0 L * *", "0 17 * * FRIL", "0 9 * * MON#1"],
  },
};

export function dialectPage(path) {
  const p = DIALECT_PAGES[path];
  if (!p) return null;
  const rows = p.examples.map(e => {
    let d;
    try { d = explain(e, { dialect: p.dialect }).description; } catch (err) { d = "✗ " + err.message; }
    return `<tr><td><a href="/?s=${encodeURIComponent(e)}&amp;dialect=${p.dialect}"><code>${esc(e)}</code></a></td><td>${esc(d)}</td></tr>`;
  }).join("");
  const others = Object.entries(DIALECT_PAGES).filter(([k]) => k !== path).map(([k, o]) => `<a href="${k}">${esc(o.name)}</a>`).join(" · ");
  return layout({
    title: p.title, desc: p.desc, path,
    body: `<h1>${esc(p.name)} cron expressions</h1>
<p class="desc">${p.lede}</p>
<form action="/"><input type="hidden" name="dialect" value="${p.dialect}"><input name="s" value="${esc(p.examples[0])}" aria-label="cron expression" size="30"> <button>Explain</button></form>
<h2>Fields</h2>
<table><tr><th>field</th><th>values</th><th>special characters</th></tr>${p.fields.map(f => `<tr><td>${esc(f[0])}</td><td>${esc(f[1])}</td><td><code>${esc(f[2])}</code></td></tr>`).join("")}</table>
<h2>How it differs from crontab</h2>
<ul>${p.diffs.map(d => `<li>${d}</li>`).join("")}</ul>
<h2>Examples</h2>
<p class="dim">Each description is computed by the same code that powers the checker. Click one for its next run times.</p>
<table>${rows}</table>
<p class="dim">Other formats: ${others} · <a href="/">standard crontab</a></p>`,
  });
}
