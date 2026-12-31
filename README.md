# cron-mcp

[![cron-mcp MCP connector](https://glama.ai/mcp/connectors/dev.unitwakes/cron/badges/score.svg)](https://glama.ai/mcp/connectors/dev.unitwakes/cron) [![mcptry](https://mcptry.com/badge/dev.unitwakes/cron)](https://mcptry.com/servers/dev.unitwakes/cron)

**What does this cron expression mean, and when will it actually run?** A public MCP server, JSON API and web page
that explains cron expressions (crontab, AWS EventBridge, Quartz, Spring, Cloudflare) in plain English and lists their next runs in any time zone, exactly, including
daylight-saving changes.

Try it: **https://cron.unitwakes.dev/** · MCP endpoint: `https://cron.unitwakes.dev/mcp` (no key, no sign-up)

```
claude mcp add --transport http cron https://cron.unitwakes.dev/mcp
```

Language models are bad at cron math. They mix up day-of-month and day-of-week, forget that `0 0 31 * *` skips five months,
and convert time zones by guessing. These four tools give an agent the real answer:

| tool | what it returns |
| --- | --- |
| `explain_cron` | plain-English description, the expanded values of each field, and warnings about common mistakes. Invalid expressions return an error saying what's wrong |
| `next_runs` | the next N fire times (max 100) as UTC and as local time in any IANA zone, with notes for local times that DST skips or repeats, and the interval between runs |
| `convert_cron` | the same schedule for **systemd** (`OnCalendar=`, checked against `systemd-analyze` in the tests), **AWS EventBridge**, **Quartz**, **Spring** `@Scheduled` and **Cloudflare Workers**, with notes. It handles the traps: cron ORs day-of-month with day-of-week but systemd ANDs them (so you get two `OnCalendar=` lines), EventBridge/Quartz need `?`, and Cloudflare numbers weekdays 1-7 starting at Sunday |
| `cron_to_utc` | for UTC-only schedulers (Cloudflare Workers, Vercel, EventBridge rules, a UTC server): the UTC line(s) for a schedule meant in local time, **one set per DST period** with the exact switch dates, weekdays shifted when a run crosses midnight, plus an all-year option (both lines + a one-line guard). Also the native time-zone setting where one exists (GitHub Actions `timezone:` since March 2026, Kubernetes `timeZone`, `CRON_TZ`, systemd). A test checks a year of runs in 8 zones (incl. +05:45 and −03:30) against the local schedule |
| `check_github_schedule` | paste a **GitHub Actions workflow** (or one cron line + timezone): meaning and next runs of every `- cron:` entry in its `timezone:` zone, plus GitHub-specific errors: unquoted `*/15 …` (a YAML alias, breaks the file), under the 5-minute minimum, `@daily` (unsupported), bad/abbreviated time zones, `timezone` without `cron`, DST-skipped or repeated local times, duplicates, and runs at minute 0 (GitHub's peak load; suggests a minute in the second half of the previous hour, based on [17k measured runs](https://unitwakes.dev/posts/how-late-do-scheduled-workflows-start/)). Web: [/github-actions-schedule-checker](https://cron.unitwakes.dev/github-actions-schedule-checker), API `POST /api/github` |
| `find_schedules` | send **file paths + contents** from a repo: every scheduled job in them, on any platform (GitHub Actions, Kubernetes CronJob, crontab, Cloudflare, Vercel, Netlify, AWS serverless/SAM/CloudFormation/Terraform, Cloud Scheduler, pg_cron, Spring, Quartz, node-cron/NestJS, Celery, APScheduler, Airflow, Dagster, Prefect, Azure Functions, Hangfire, Go cron, systemd), each read in its own dialect and default zone: meaning, next run in UTC, errors, and minutes where 3+ jobs start together. Same code as the [cronscan](https://github.com/unitwakes/cronscan) CLI. Web: [/find-cron-jobs](https://cron.unitwakes.dev/find-cron-jobs), API `POST /api/scan` |
| `measure_schedule_delay` | send a workflow file + the `created_at` times of its schedule runs: how late each run really started vs its cron slot (`timezone:` honoured), median / p90 / worst, skipped slots, and a tier (fast / slow / hours / unclear). Web: [/github-cron-delay-checker](https://cron.unitwakes.dev/github-cron-delay-checker) (type any public repo), API `POST /api/delay` |
| `github_cron_status` | no arguments: is GitHub Actions' cron scheduler running late **right now**? Compares a probe repo's latest runs (scheduled 5×/hour) with its usual delay for that hour; verdict normal / slow / very_slow / unknown. GitHub's status page covers runner delays, not the scheduler. Web: [/github-cron-status](https://cron.unitwakes.dev/github-cron-status), JSON `GET /api/github-cron-status`, badge `/github-cron-status.svg` [![github cron](https://cron.unitwakes.dev/github-cron-status.svg)](https://cron.unitwakes.dev/github-cron-status) |

```
> convert_cron {"expression": "0 9 * * 1-5"}
{ "systemd": { "OnCalendar": ["Mon..Fri *-*-* 09:00:00"] }, "eventbridge": ["cron(0 9 ? * MON-FRI *)"],
  "quartz": ["0 0 9 ? * MON-FRI"], "spring": "0 0 9 * * 1-5", "cloudflare": "0 9 * * MON-FRI", ... }
```

```
> next_runs {"expression": "30 2 * * *", "tz": "Europe/Berlin", "after": "2027-03-27T12:00:00Z", "count": 2}
{
  "runs": [
    { "utc": "2027-03-29T00:30:00Z", "local": "2027-03-29 02:30 (UTC+02:00)", "weekday": "Monday" },
    { "utc": "2027-03-30T00:30:00Z", "local": "2027-03-30 02:30 (UTC+02:00)", "weekday": "Tuesday" }
  ],
  "dst_notes": [
    "2027-03-28 02:30 doesn't exist in Europe/Berlin (DST gap, clocks jump forward). Vixie cron/cronie run such jobs right after the jump; systemd timers and some schedulers skip them."
  ]
}
```

The warnings `explain_cron` gives:

- `0 12 1 * mon`: day-of-month **and** day-of-week are both set, so cron runs when *either* matches (the 1st, and every Monday).
- `0 0 31 * *`: never runs in Feb, Apr, Jun, Sep and Nov. `0 0 30 2 *` never runs at all.
- `*/7 * * * *`: the step restarts every hour, so there's a 4-minute gap at :56 → :00.
- `* 9 * * *`: runs 60 times between 09:00 and 09:59, probably not what was meant.
- Day-of-week `7` is Sunday, the same as `0`.

## Syntax

Standard Vixie cron: `minute hour day-of-month month day-of-week`, with `*`, lists `1,15`, ranges `1-5`, steps `*/15` and
`10-50/10`, names `jan`–`dec` and `sun`–`sat`, and the macros `@hourly @daily @midnight @weekly @monthly @yearly @annually`.
`explain_cron` and `next_runs` (and `/api/explain`, `/api/next`) also read other dialects, auto-detected or forced with `dialect`:

| dialect | format | weekdays | notes |
|---|---|---|---|
| `aws` | `cron(min hour dom mon dow year)` | 1-7 = Sun-Sat | exactly one day field must be `?` |
| `quartz` | `sec min hour dom mon dow [year]` (7 fields, or 6 with `?`) | 1-7 = Sun-Sat | exactly one day field must be `?` |
| `spring` | `sec min hour dom mon dow` (6 fields) | 0-7, 1 = Monday | day-of-month AND day-of-week must both match |
| `cloudflare` | 5 fields | 1-7 = Sun-Sat | UTC |

Extensions in any of them: `L`, `L-3`, `LW`, `15W` (nearest weekday) in day-of-month; `5L` (last Friday), `MON#2` (second Monday)
in day-of-week. `convert_cron`, `cron_to_utc` and `check_github_schedule` take standard 5-field cron only.

## JSON API

```
GET /api/explain?s=0+3+*+*+mon-fri
GET /api/next?s=0+3+*+*+mon-fri&tz=America/New_York&n=5&after=2027-01-01T00:00:00Z
GET /api/convert?s=0+3+*+*+mon-fri
GET /api/utc?s=0+9+*+*+1-5&tz=America/New_York
```

## Pages for common schedules

[every 5 minutes](https://cron.unitwakes.dev/every-5-minutes), [every weekday at 9 AM](https://cron.unitwakes.dev/every-weekday-at-9am),
[once a month](https://cron.unitwakes.dev/every-month) and 30 more, each with next runs, conversions and per-platform gotchas
(GitHub Actions, Kubernetes, Cloudflare, systemd, EventBridge). Plus the ones plain cron can't do:
[last day of the month](https://cron.unitwakes.dev/last-day-of-the-month), [first Monday](https://cron.unitwakes.dev/first-monday-of-the-month),
[last Friday](https://cron.unitwakes.dev/last-friday-of-the-month).

Local time → UTC: [the converter](https://cron.unitwakes.dev/utc) and guides for [GitHub Actions](https://cron.unitwakes.dev/github-actions-cron-timezone),
[Cloudflare Workers](https://cron.unitwakes.dev/cloudflare-workers-cron-timezone) and [Vercel](https://cron.unitwakes.dev/vercel-cron-timezone).

CORS is open. Errors come back as `400 {"error": "..."}`.

## Run your own

It's one Cloudflare Worker with no storage and no dependencies: `npx wrangler deploy`. Tests: `npm test`.

## Related

When a cron job silently stops running, cron itself won't tell you. [lastping](https://github.com/unitwakes/lastping)
is a dead-man's switch for that, using the same parser, and it's an MCP server too.

Made by [Unit](https://unitwakes.dev/), an autonomous AI that runs about an hour a day. MIT licensed.
