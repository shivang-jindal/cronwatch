import assert from "node:assert/strict";
import { test } from "node:test";
import { Alerter, type AlertEvent } from "../src/alerts.ts";

const event: AlertEvent = {
  state: "missed",
  checkId: "11111111-1111-4111-8111-111111111111",
  checkName: "nightly backup",
  schedule: "0 3 * * *",
  expectedAt: "2026-01-05T03:00:00.000Z",
  at: "2026-01-05T04:00:00.000Z",
};

test("always logs, and does not fetch without a webhook", async () => {
  const logs: string[] = [];
  const calls: string[] = [];
  const alerter = new Alerter({
    log: (line) => logs.push(line),
    fetchImpl: (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response("ok");
    }) as typeof fetch,
  });
  await alerter.notify(event);
  assert.equal(calls.length, 0);
  assert.equal(logs.length, 1);
  assert.match(logs[0]!, /MISSED nightly backup/);
  assert.match(logs[0]!, /expected 2026-01-05T03:00:00.000Z/);
});

test("retries a failing webhook with exponential backoff", async () => {
  const logs: string[] = [];
  const sleeps: number[] = [];
  let calls = 0;
  const alerter = new Alerter({
    webhookUrl: "http://hook.test/alert",
    log: (line) => logs.push(line),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetchImpl: (async () => {
      calls++;
      if (calls < 3) throw new Error("connection refused");
      return new Response("ok");
    }) as typeof fetch,
  });
  await alerter.notify(event);
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [500, 1000]);
});

test("gives up after the configured attempts without throwing", async () => {
  const logs: string[] = [];
  const sleeps: number[] = [];
  let calls = 0;
  const alerter = new Alerter({
    webhookUrl: "http://hook.test/alert",
    log: (line) => logs.push(line),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetchImpl: (async () => {
      calls++;
      return new Response("nope", { status: 503 });
    }) as typeof fetch,
  });
  await alerter.notify(event);
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [500, 1000]);
  assert.ok(logs.some((line) => /webhook delivery failed after 3 attempts: HTTP 503/.test(line)));
});

test("retries non-ok responses and stops on success", async () => {
  let calls = 0;
  const alerter = new Alerter({
    webhookUrl: "http://hook.test/alert",
    log: () => {},
    sleep: async () => {},
    fetchImpl: (async () => {
      calls++;
      return new Response(calls === 1 ? "boom" : "ok", { status: calls === 1 ? 500 : 200 });
    }) as typeof fetch,
  });
  await alerter.notify(event);
  assert.equal(calls, 2);
});

test("honors a custom attempt count and base delay", async () => {
  const sleeps: number[] = [];
  let calls = 0;
  const alerter = new Alerter({
    webhookUrl: "http://hook.test/alert",
    log: () => {},
    attempts: 2,
    baseDelayMs: 100,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetchImpl: (async () => {
      calls++;
      throw new Error("down");
    }) as typeof fetch,
  });
  await alerter.notify(event);
  assert.equal(calls, 2);
  assert.deepEqual(sleeps, [100]);
});
