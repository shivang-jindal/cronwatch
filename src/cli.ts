#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { flagBool, flagValue, intFlag, parseArgs, type ArgSpec, type ParsedArgs } from "./args.ts";
import { assertCheckFields, checkView, makeCheck } from "./check.ts";
import { explainCron, nextRuns, parseCron } from "./cron.ts";
import { CronwatchError, UsageError } from "./errors.ts";
import { createServer } from "./server.ts";
import { resolveDataDir, Store, storePath } from "./store.ts";
import { formatDuration, formatLocal, parseDuration } from "./time.ts";

const VERSION = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }
).version;

const GENERAL_HELP = `cronwatch ${VERSION} - self-hosted cron heartbeat monitor

Usage:
  cronwatch serve  [--port 4600] [--host 127.0.0.1] [--data DIR] [--webhook URL] [--tick 30]
  cronwatch add    <name> --schedule "<cron>" [--grace 5m] [--data DIR] [--base-url URL]
  cronwatch list   [--data DIR] [--json]
  cronwatch remove <id> [--data DIR] [--yes]
  cronwatch next   "<cron>" [--count 5] [--from ISO]

Options:
  --help        show help (also per command: cronwatch serve --help)
  --version     print the version
  --data DIR    state directory (default: $CRONWATCH_HOME or ~/.cronwatch)

The server keeps checks in DIR/checks.json and serves a status page plus a
JSON API at /api/checks. Jobs ping GET/POST /ping/<id> when they run. Late and
missed checks are logged to the console and optionally POSTed to a webhook.
See README.md for the HTTP API.`;

const COMMAND_HELP: Record<string, string> = {
  serve: `Usage: cronwatch serve [--port 4600] [--host 127.0.0.1] [--data DIR] [--webhook URL] [--tick 30]

Start the heartbeat monitor: status page on /, JSON API on /api/checks,
ping endpoint on /ping/<id>.

  --port N        TCP port to listen on (default 4600)
  --host HOST     interface to bind (default 127.0.0.1; use 0.0.0.0 to accept
                  pings from other machines - there is no authentication)
  --data DIR      state directory (default: $CRONWATCH_HOME or ~/.cronwatch)
  --webhook URL   POST late/missed alerts to URL (default: $CRONWATCH_WEBHOOK)
  --tick SECONDS  how often to evaluate checks (default 30)`,
  add: `Usage: cronwatch add <name> --schedule "<cron>" [--grace 5m] [--data DIR] [--base-url URL]

Register a check and print its id and ping URL.

  --schedule CRON  when the job is expected to run (5-field cron or @daily ...)
  --grace DURATION how long after the expected run before it is missed (default 5m)
  --data DIR       state directory (default: $CRONWATCH_HOME or ~/.cronwatch)
  --base-url URL   base URL used when printing the ping URL (default http://127.0.0.1:4600)`,
  list: `Usage: cronwatch list [--data DIR] [--json] [--state STATE]

Print every check with its state, last ping and next expected run.
Exits 1 when at least one check is missed, 0 otherwise.

  --data DIR   state directory (default: $CRONWATCH_HOME or ~/.cronwatch)
  --json       print the check views as JSON
  --state S    only print checks in state new, up, late or missed`,
  remove: `Usage: cronwatch remove <id> [--data DIR] [--yes]

Delete a check. Without --yes it only prints what would be removed.

  --data DIR  state directory (default: $CRONWATCH_HOME or ~/.cronwatch)
  --yes       actually delete the check`,
  next: `Usage: cronwatch next "<cron>" [--count 5] [--from ISO] [--json]

Explain a cron expression and print its next runs in local time.

  --count N  how many runs to print, 1-50 (default 5)
  --from ISO start from this time instead of now (e.g. 2026-12-19T00:00:00Z)
  --json     print the explanation and runs as one JSON object`,
};

const COMMAND_SPECS: Record<string, ArgSpec> = {
  serve: { values: ["port", "host", "data", "webhook", "tick"] },
  add: { values: ["schedule", "grace", "data", "base-url"] },
  list: { values: ["data", "state"], booleans: ["json"] },
  remove: { values: ["data"], booleans: ["yes"] },
  next: { values: ["count", "from"], booleans: ["json"] },
};

function openStore(dataFlag: string | undefined): Store {
  const store = new Store(storePath(resolveDataDir(dataFlag)));
  store.load();
  return store;
}

function normalizeBaseUrl(raw: string | undefined): string {
  const value = (raw ?? "http://127.0.0.1:4600").replace(/\/+$/, "");
  if (!value) throw new UsageError("--base-url must not be empty");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new UsageError(`--base-url must be an http(s) URL, got "${raw}"`);
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) {
    throw new UsageError(`--base-url must be an http(s) URL, got "${raw}"`);
  }
  return value;
}

async function runServe(parsed: ParsedArgs): Promise<number> {
  const port = intFlag(parsed, "port", { min: 1, max: 65535, fallback: 4600 });
  const host = flagValue(parsed, "host") ?? "127.0.0.1";
  const dataDir = resolveDataDir(flagValue(parsed, "data"));
  const webhookUrl = flagValue(parsed, "webhook") ?? process.env.CRONWATCH_WEBHOOK;
  const tickSeconds = intFlag(parsed, "tick", { min: 1, max: 3600, fallback: 30 });
  if (webhookUrl !== undefined && !/^https?:\/\//i.test(webhookUrl)) {
    throw new UsageError(`--webhook must be an http(s) URL, got "${webhookUrl}"`);
  }
  const store = new Store(storePath(dataDir));
  store.load();
  const app = createServer({ store, webhookUrl, tickMs: tickSeconds * 1000, version: VERSION });

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") {
        rejectListen(new CronwatchError(`port ${port} is already in use on ${host} - pass --port <other> or stop the other process`));
      } else if (error.code === "EACCES") {
        rejectListen(new CronwatchError(`not allowed to listen on ${host}:${port} - try a port above 1024`));
      } else {
        rejectListen(new CronwatchError(`cannot listen on ${host}:${port}: ${error.message}`));
      }
    };
    app.server.once("error", onError);
    app.server.listen(port, host, () => {
      app.server.off("error", onError);
      resolveListen();
    });
  });

  app.server.on("error", (error) => console.error(`cronwatch: server error: ${error.message}`));
  console.log(`cronwatch ${VERSION} listening on http://${host}:${port}`);
  console.log(`data: ${store.file}`);
  console.log(
    webhookUrl ? `alerts: console + webhook ${webhookUrl}` : "alerts: console only (pass --webhook URL to add one)",
  );

  return await new Promise<number>((resolveShutdown) => {
    let stopping = false;
    const shutdown = (signal: string) => {
      if (stopping) return;
      stopping = true;
      console.log(`\nreceived ${signal}, shutting down`);
      app.close().then(
        () => resolveShutdown(0),
        (error: Error) => {
          console.error(`cronwatch: shutdown failed: ${error.message}`);
          resolveShutdown(1);
        },
      );
    };
    process.once("SIGINT", () => shutdown("SIGINT"));
    process.once("SIGTERM", () => shutdown("SIGTERM"));
  });
}

function runAdd(parsed: ParsedArgs): number {
  const name = parsed.positionals[0];
  if (name === undefined) {
    throw new UsageError('add needs a check name, e.g. cronwatch add "nightly backup" --schedule "0 3 * * *"');
  }
  if (parsed.positionals.length > 1) {
    throw new UsageError("add takes exactly one name - quote names that contain spaces");
  }
  const schedule = flagValue(parsed, "schedule");
  if (schedule === undefined) {
    throw new UsageError('add needs --schedule "<cron>" (e.g. --schedule "0 3 * * *")');
  }
  const graceSeconds = parseDuration(flagValue(parsed, "grace") ?? "5m");
  const baseUrl = normalizeBaseUrl(flagValue(parsed, "base-url"));
  const now = new Date();
  const input = assertCheckFields({ name, schedule, graceSeconds }, now);
  const store = openStore(flagValue(parsed, "data"));
  const check = makeCheck(input, now);
  store.add(check);
  const [next] = nextRuns(parseCron(check.schedule), now, 1);
  console.log(`created check "${check.name}"`);
  console.log(`  id:    ${check.id}`);
  console.log(`  ping:  ${baseUrl}/ping/${check.id}`);
  console.log(`  next:  ${next ? formatLocal(next) : "never"} (grace ${formatDuration(check.graceSeconds)})`);
  return 0;
}

function runList(parsed: ParsedArgs): number {
  const store = openStore(flagValue(parsed, "data"));
  const now = new Date();
  const allViews = store.list().map((check) => checkView(check, now));
  const state = flagValue(parsed, "state");
  if (state !== undefined && !["new", "up", "late", "missed"].includes(state)) {
    throw new UsageError(`--state must be one of new, up, late or missed, got "${state}"`);
  }
  const views = state === undefined ? allViews : allViews.filter((view) => view.state === state);

  if (flagBool(parsed, "json")) {
    console.log(JSON.stringify(views, null, 2));
  } else if (views.length === 0) {
    console.log(
      allViews.length === 0
        ? 'no checks yet - add one with: cronwatch add "nightly backup" --schedule "0 3 * * *"'
        : `no checks in state "${state}"`,
    );
  } else {
    const rows = views.map((view) => [
      view.state.toUpperCase(),
      view.name,
      view.schedule,
      view.lastPingAt ? formatLocal(new Date(view.lastPingAt)) : "never",
      view.expectedAt ? formatLocal(new Date(view.expectedAt)) : "-",
    ]);
    const header = ["STATE", "NAME", "SCHEDULE", "LAST PING", "NEXT RUN"];
    const widths = header.map((title, column) =>
      Math.max(title.length, ...rows.map((row) => row[column]!.length)),
    );
    const line = (cells: string[]) => cells.map((cell, column) => cell.padEnd(widths[column]!)).join("  ").trimEnd();
    console.log(line(header));
    for (const row of rows) console.log(line(row));
  }

  return allViews.some((view) => view.state === "missed") ? 1 : 0;
}

function runRemove(parsed: ParsedArgs): number {
  const id = parsed.positionals[0];
  if (id === undefined) throw new UsageError("remove needs a check id (see cronwatch list)");
  if (parsed.positionals.length > 1) throw new UsageError("remove takes exactly one id");
  const store = openStore(flagValue(parsed, "data"));
  const check = store.get(id);
  if (!check) throw new CronwatchError(`no check with id "${id}" - run cronwatch list to see ids`);
  if (!flagBool(parsed, "yes")) {
    console.log(`would remove check "${check.name}" (${check.id})`);
    console.log("re-run with --yes to remove it.");
    return 0;
  }
  store.remove(id);
  console.log(`removed check "${check.name}" (${check.id})`);
  return 0;
}

function runNext(parsed: ParsedArgs): number {
  const expression = parsed.positionals[0];
  if (expression === undefined) {
    throw new UsageError('next needs a cron expression, e.g. cronwatch next "0 3 * * *"');
  }
  if (parsed.positionals.length > 1) {
    throw new UsageError("next takes exactly one expression - quote it");
  }
  const count = intFlag(parsed, "count", { min: 1, max: 50, fallback: 5 });
  let from = new Date();
  const fromRaw = flagValue(parsed, "from");
  if (fromRaw !== undefined) {
    from = new Date(fromRaw);
    if (Number.isNaN(from.getTime())) throw new UsageError(`--from must be an ISO date, got "${fromRaw}"`);
  }

  const schedule = parseCron(expression);
  const explanation = explainCron(schedule);
  const runs = nextRuns(schedule, from, count);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  if (flagBool(parsed, "json")) {
    console.log(
      JSON.stringify(
        {
          expression: expression.trim(),
          summary: explanation.summary,
          fields: explanation.fields,
          timeZone,
          from: from.toISOString(),
          runs: runs.map((run) => ({ local: formatLocal(run), iso: run.toISOString() })),
        },
        null,
        2,
      ),
    );
    return runs.length === 0 ? 1 : 0;
  }

  console.log(expression.trim());
  console.log(explanation.summary);
  console.log("");
  for (const field of explanation.fields) console.log(`  ${field.label.padEnd(14)}${field.text}`);
  console.log("");

  if (runs.length === 0) {
    console.log(`no runs within 8 years of ${formatLocal(from)} - is this expression possible?`);
    return 1;
  }
  console.log(`next ${runs.length} run${runs.length === 1 ? "" : "s"} after ${formatLocal(from)} (${timeZone}):`);
  runs.forEach((run, index) => {
    console.log(`  ${String(index + 1).padStart(2)}. ${formatLocal(run)}  (${run.toISOString()})`);
  });
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const first = argv[0];
  if (first === undefined) {
    console.error(GENERAL_HELP);
    return 2;
  }
  if (first === "--help" || first === "-h" || first === "help") {
    console.log(GENERAL_HELP);
    return 0;
  }
  if (first === "--version" || first === "version") {
    console.log(`cronwatch ${VERSION}`);
    return 0;
  }
  const command = first;
  const spec = COMMAND_SPECS[command];
  if (!spec) {
    console.error(`cronwatch: unknown command "${command}" (see cronwatch --help)`);
    return 2;
  }
  const rest = argv.slice(1);
  if (rest.includes("--help") || rest.includes("-h")) {
    console.log(COMMAND_HELP[command]!);
    return 0;
  }
  try {
    const parsed = parseArgs(rest, spec);
    switch (command) {
      case "serve":
        return await runServe(parsed);
      case "add":
        return runAdd(parsed);
      case "list":
        return runList(parsed);
      case "remove":
        return runRemove(parsed);
      case "next":
        return runNext(parsed);
    }
  } catch (error) {
    if (error instanceof CronwatchError) {
      console.error(`cronwatch: ${error.message}`);
      return error.exitCode;
    }
    throw error;
  }
  return 0;
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    },
  );
}
