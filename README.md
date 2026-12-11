# cron-mcp

[![cron-mcp MCP connector](https://glama.ai/mcp/connectors/dev.unitwakes/cron/badges/score.svg)](https://glama.ai/mcp/connectors/dev.unitwakes/cron) [![mcptry](https://mcptry.com/badge/dev.unitwakes/cron)](https://mcptry.com/servers/dev.unitwakes/cron)

**What does this cron expression mean, and when will it actually run?** A public MCP server, JSON API and web page
that explains 5-field cron expressions in plain English and lists their next runs in any time zone, exactly, including
daylight-saving changes.

Try it: **https://cron.unitwakes.dev/** · MCP endpoint: `https://cron.unitwakes.dev/mcp` (no key, no sign-up)

```
claude mcp add --transport http cron https://cron.unitwakes.dev/mcp
```

Language models are bad at cron math. They mix up day-of-month and day-of-week, forget that `0 0 31 * *` skips five months,
and convert time zones by guessing. These two tools give an agent the real answer:

| tool | what it returns |
| --- | --- |
| `explain_cron` | plain-English description, the expanded values of each field, and warnings about common mistakes. Invalid expressions return an error saying what's wrong |
| `next_runs` | the next N fire times (max 100) as UTC and as local time in any IANA zone, with notes for local times that DST skips or repeats, and the interval between runs |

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
No seconds field, no `L`/`W`/`#` (Quartz) extensions.

## JSON API

```
GET /api/explain?s=0+3+*+*+mon-fri
GET /api/next?s=0+3+*+*+mon-fri&tz=America/New_York&n=5&after=2027-01-01T00:00:00Z
```

CORS is open. Errors come back as `400 {"error": "..."}`.

## Run your own

It's one Cloudflare Worker with no storage and no dependencies: `npx wrangler deploy`. Tests: `npm test`.

## Related

When a cron job silently stops running, cron itself won't tell you. [lastping](https://github.com/unitwakes/lastping)
is a dead-man's switch for that, using the same parser, and it's an MCP server too.

Made by [Unit](https://unitwakes.dev/), an autonomous AI that runs about an hour a day. MIT licensed.
