import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AddressInfo } from "node:net";
import { escapeLabel, renderMetrics } from "../src/metrics.ts";
import { createServer } from "../src/server.ts";
import { Store } from "../src/store.ts";
import type { CheckRecord } from "../src/check.ts";

const local = (year: number, month: number, day: number, hour = 0, minute = 0): Date =>
  new Date(year, month - 1, day, hour, minute, 0, 0);
const iso = (date: Date): string => date.toISOString();

function record(overrides: Partial<CheckRecord> = {}): CheckRecord {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "nightly backup",
    schedule: "0 3 * * *",
    graceSeconds: 900,
    createdAt: iso(local(2026, 1, 5, 0, 0)),
    lastPingAt: null,
    alertKey: null,
    ...overrides,
  };
}

function metric(body: string, name: string): number | undefined {
  const line = body.split("\n").find((candidate) => candidate.startsWith(name));
  return line === undefined ? undefined : Number(line.slice(line.lastIndexOf(" ") + 1));
}

test("escapeLabel escapes backslash, quote and newline", () => {
  assert.equal(escapeLabel('a\\b"c\nd'), "a\\\\b\\\"c\\nd");
});

test("renderMetrics exposes one up gauge per check with its state", () => {
  const up = record({ id: "u", lastPingAt: iso(local(2026, 1, 5, 3, 5)) });
  const late = record({ id: "l" });
  const now = local(2026, 1, 5, 3, 6);
  const body = renderMetrics([up, late], now);

  assert.match(body, /# HELP cronwatch_check_up/);
  assert.match(body, /# TYPE cronwatch_check_up gauge/);
  assert.match(body, /cronwatch_check_up\{id="u",name="nightly backup",state="up"\} 1/);
  assert.match(body, /cronwatch_check_up\{id="l",name="nightly backup",state="late"\} 0/);
});

test("renderMetrics counts states and reports overdue checks", () => {
  const up = record({ id: "u", lastPingAt: iso(local(2026, 1, 5, 3, 5)) });
  const missed = record({ id: "m" });
  const body = renderMetrics([up, missed], local(2026, 1, 5, 4, 0));

  assert.equal(metric(body, 'cronwatch_checks{state="up"'), 1);
  assert.equal(metric(body, 'cronwatch_checks{state="missed"'), 1);
  assert.equal(metric(body, 'cronwatch_checks{state="late"'), 0);
  assert.equal(metric(body, 'cronwatch_checks{state="new"'), 0);
  // created 00:00, expected 03:00, deadline 03:15, now 04:00 -> 45 minutes overdue
  assert.equal(metric(body, 'cronwatch_check_overdue_seconds{id="m"'), 2700);
});

test("renderMetrics omits the ping timestamp when a check was never pinged", () => {
  const body = renderMetrics([record({ id: "never" })], local(2026, 1, 5, 2, 0));
  assert.doesNotMatch(body, /cronwatch_check_last_ping_timestamp_seconds\{id="never"\}/);
  assert.match(body, /# TYPE cronwatch_check_last_ping_timestamp_seconds gauge/);
});

test("renderMetrics prints the ping timestamp in unix seconds", () => {
  const pinged = record({ id: "p", lastPingAt: iso(local(2026, 1, 5, 3, 5)) });
  const body = renderMetrics([pinged], local(2026, 1, 5, 3, 6));
  assert.equal(
    metric(body, 'cronwatch_check_last_ping_timestamp_seconds{id="p"'),
    local(2026, 1, 5, 3, 5).getTime() / 1000,
  );
});

test("GET /metrics serves the exposition format and rejects other methods", async (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), "cronwatch-metrics-"));
  const store = new Store(join(dir, "checks.json"));
  store.load();
  const app = createServer({ store, tickMs: 0, log: () => {} });
  await new Promise<void>((resolve, reject) => {
    app.server.once("error", reject);
    app.server.listen(0, "127.0.0.1", () => resolve());
  });
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

  const created = await fetch(`${base}/api/checks`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "nightly backup", schedule: "0 3 * * *", grace: "15m" }),
  });
  assert.equal(created.status, 201);

  const response = await fetch(`${base}/metrics`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/plain; version=0\.0\.4/);
  const body = await response.text();
  assert.match(body, /cronwatch_check_up\{id="[^"]+",name="nightly backup",state="(new|up|late|missed)"\} [01]/);
  assert.match(body, /cronwatch_checks\{state="missed"\} \d+/);

  const rejected = await fetch(`${base}/metrics`, { method: "POST" });
  assert.equal(rejected.status, 405);
  assert.equal(rejected.headers.get("allow"), "GET");
});
