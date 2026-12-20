# cronwatch

Self-hosted **cron heartbeat monitoring** - a zero-dependency replacement for the hosted
[Healthchecks.io](https://healthchecks.io) service.

Cron jobs fail silently: a backup stops running, a mailer hangs, a scrape never happens, and
nobody notices until it matters. cronwatch gives every job a ping URL. The job pings when it
runs; cronwatch knows the job's cron schedule and grace period, and shouts (console + optional
webhook) when pings stop arriving.

Requires **Node 24** - it runs the TypeScript sources directly via native type stripping.
There is no build step and no runtime dependency.

## Install

From a checkout:

```bash
npm link          # makes the `cronwatch` command available
# or without linking:
node src/cli.ts --help
```

## Quick start

```bash
# 1. start the monitor (port 4600, data in ~/.cronwatch)
cronwatch serve

# 2. register a check - it prints the ping URL
cronwatch add "nightly backup" --schedule "0 3 * * *" --grace 15m
# created check "nightly backup"
#   id:    ...
#   ping:  http://127.0.0.1:4600/ping/<uuid>
#   next:  Sat 2026-12-20 03:00:00 (grace 15m)

# 3. make the job ping after a successful run
0 3 * * * /usr/local/bin/backup.sh && curl -fsS http://127.0.0.1:4600/ping/<uuid>
```

Open <http://127.0.0.1:4600> for the status page (dark/light, auto-refresh) and
<http://127.0.0.1:4600/api/checks> for the JSON API.

## How state is computed

Each check has a **cron schedule** and a **grace period**:

| State | Meaning |
| --- | --- |
| `new` | never pinged, and the first expected run is still in the future |
| `up` | the next expected run is in the future |
| `late` | the expected run has passed, but the grace window has not |
| `missed` | expected run + grace has passed |

The expected run is the first cron occurrence **strictly after the last ping** (or after
creation when the check has never pinged). A ping sets `lastPingAt` to now, so the next
expected run moves forward; an early ping does not skip the upcoming run.

Late/missed transitions are alerted **once per occurrence**: console always, plus a webhook
when one is configured, retried 3 times with exponential backoff (500 ms, 1 s).

## CLI

```
cronwatch serve  [--port 4600] [--host 127.0.0.1] [--data DIR] [--webhook URL] [--tick 30]
cronwatch add    <name> --schedule "<cron>" [--grace 5m] [--data DIR] [--base-url URL]
cronwatch list   [--data DIR] [--json] [--state STATE]
cronwatch remove <id> [--data DIR] [--yes]
cronwatch next   "<cron>" [--count 5] [--from ISO] [--json]
```

- `serve` starts the HTTP server. `--host 0.0.0.0` accepts pings from other machines (there is
  no authentication - see limits). `--tick` is how often checks are evaluated.
- `add` validates the expression, refuses schedules that can never run, and prints the id and
  ping URL.
- `list` prints a table (or JSON with `--json`) and **exits 1 when a check is missed**, so it
  works in scripts. `--state new|up|late|missed` filters the printed rows without changing that
  exit status. `remove` is a dry run unless `--yes` is passed.
- `next` explains an expression and prints upcoming runs in local time. `--json` returns the
  same explanation plus machine-readable `runs` (`local` and `iso`) for other tools.

```console
$ cronwatch next "*/15 9-17 * * MON-FRI" --count 3
*/15 9-17 * * MON-FRI
At minutes 0, 15, 30, 45 of hours 9, 10, 11, 12, 13, 14, 15, 16, 17, on MON, TUE, WED, THU, FRI.

  minute        every 15 minutes
  hour          9, 10, 11, 12, 13, 14, 15, 16, 17
  day of month  every day
  month         every month
  day of week   MON, TUE, WED, THU, FRI

next 3 runs after Sat 2026-12-19 16:02:28 (Asia/Calcutta):
   1. Mon 2026-12-21 09:00:00  (2026-12-21T03:30:00.000Z)
   ...
```

Supported cron syntax: 5 fields, `*`, numbers, ranges, lists, steps (`*/15`, `10-20/5`,
`5/15`), month/day names, and `@hourly`/`@daily`/`@weekly`/`@monthly`/`@yearly`. Classic
semantics apply: when both day-of-month and day-of-week are restricted, a day matches if
**either** matches. Sunday is `0` or `7`.

## HTTP API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/` | HTML status page |
| `GET` | `/api/health` | `{ "status": "ok", "service": "cronwatch", "checks": 1, ... }` |
| `GET` | `/api/checks` | list checks with live state |
| `POST` | `/api/checks` | create a check |
| `GET` | `/api/checks/:id` | one check |
| `DELETE` | `/api/checks/:id` | delete a check (`204`) |
| `GET`/`POST` | `/ping/:id` | record a ping, answers `OK` |
| `GET` | `/metrics` | Prometheus text exposition of every check |

`/metrics` is made for a scrape config, not a browser:

```
# HELP cronwatch_check_up 1 when the check is up, 0 when it is new, late or missed
# TYPE cronwatch_check_up gauge
cronwatch_check_up{id="62e0...",name="nightly backup",state="up"} 1
# HELP cronwatch_check_last_ping_timestamp_seconds Unix time of the last ping (no line when never pinged)
# TYPE cronwatch_check_last_ping_timestamp_seconds gauge
cronwatch_check_last_ping_timestamp_seconds{id="62e0..."} 1766158372.3
# HELP cronwatch_check_overdue_seconds Seconds past the deadline for missed checks, 0 otherwise
# TYPE cronwatch_check_overdue_seconds gauge
cronwatch_check_overdue_seconds{id="62e0..."} 0
# HELP cronwatch_checks Number of checks by state
# TYPE cronwatch_checks gauge
cronwatch_checks{state="new"} 0
cronwatch_checks{state="up"} 1
cronwatch_checks{state="late"} 0
cronwatch_checks{state="missed"} 0
```

A `new` check (never pinged, first run still ahead) counts as `0` for
`cronwatch_check_up`; its `state` label says why.

```bash
# create - "grace" (duration string) or "graceSeconds" (number) is optional, default 5m
curl -X POST http://127.0.0.1:4600/api/checks \
  -H "content-type: application/json" \
  -d '{"name": "nightly backup", "schedule": "0 3 * * *", "grace": "15m"}'

# a check looks like this
{
  "id": "62e0e9b9-39ed-4659-8039-28b516c5c707",
  "name": "nightly backup",
  "schedule": "0 3 * * *",
  "graceSeconds": 900,
  "createdAt": "2026-12-19T10:32:47.899Z",
  "lastPingAt": "2026-12-19T10:32:52.300Z",
  "state": "up",
  "expectedAt": "2026-12-20T03:00:00.000Z",
  "deadlineAt": "2026-12-20T03:15:00.000Z"
}

curl http://127.0.0.1:4600/ping/<id>
curl -X POST http://127.0.0.1:4600/ping/<id>
curl -X DELETE http://127.0.0.1:4600/api/checks/<id>
```

Errors are JSON: `{ "error": "..." }` with `400` for bad input, `404` for unknown ids and
`405` for wrong methods.

## Alerts

Console alerts are always on. To add a webhook:

```bash
cronwatch serve --webhook https://example.com/hooks/cronwatch
# or
CRONWATCH_WEBHOOK=https://example.com/hooks/cronwatch cronwatch serve
```

The webhook receives a `POST` with:

```json
{
  "event": "missed",
  "check": { "id": "...", "name": "nightly backup", "schedule": "0 3 * * *" },
  "expectedAt": "2026-12-20T03:00:00.000Z",
  "sentAt": "2026-12-20T03:16:00.000Z"
}
```

Delivery is retried on network errors and non-2xx responses: 3 attempts with 500 ms and 1 s
backoff, 5 s timeout per attempt. Failed deliveries are logged, never thrown.

## Data

State lives in `$CRONWATCH_HOME` (default `~/.cronwatch`) as `checks.json`, or in the directory
given with `--data`:

```json
{ "schemaVersion": 1, "checks": [ ... ] }
```

Writes are atomic (temp file, fsync, rename). A corrupt, malformed or newer-schema file is
reported and **never overwritten** - fix it or move it away and retry. The server reloads the
file per request, so checks added from the CLI show up without a restart.

## Honest limits

- **No authentication.** Anyone who can reach the port can create, ping or delete checks. The
  server binds `127.0.0.1` by default; if you expose it, put it behind a proxy that adds auth.
- One server per data directory. CLI and server can both write; every write is atomic, but
  concurrent writers mean last-writer-wins.
- One generic webhook - no email, Slack or Discord integrations, no alert escalation.
- No ping history, charts, pause/resume, multi-user accounts or HTTPS.
- Alerts can be up to one `--tick` late (30 s by default).
- Cron is evaluated in the server's local timezone, 5-field only - no seconds, `@reboot`,
  `?`, `L` or `W`. Daylight-saving transitions follow local-time behavior.
- The status page is read-only; manage checks via the CLI or the API.

## Layout

```
src/cli.ts      argument parsing, commands, help
src/cron.ts     cron parser, next-run computation, explainer
src/check.ts    check record, validation, late/missed state machine
src/store.ts    atomic JSON persistence
src/alerts.ts   console + webhook delivery with retries
src/server.ts   HTTP API, ping endpoint, status page routing
src/page.ts     server-rendered HTML status page
src/time.ts     durations and local-time formatting
src/args.ts     strict argv parser
src/errors.ts   error types and exit codes
test/           node:test suites
```

## Tests

```bash
npm test          # or: node --test test/*.test.ts
```

70 `node:test` cases: cron parser edge cases (leap days, impossible dates, day-of-month OR
day-of-week, name ranges), the late/missed state machine with injected clocks, ping and CRUD
endpoints against a real ephemeral HTTP server, JSON persistence and corruption handling, and
webhook retries with injected fetch/sleep.

Exit codes: `0` success, `1` findings or soft failure (a missed check in `list`, runtime
errors), `2` usage error.

## License

MIT
