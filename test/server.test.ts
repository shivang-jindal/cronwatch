import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { makeCheck, assertCheckFields, type CheckRecord } from "../src/check.ts";
import { createServer, type CronwatchServer, type ServerOptions } from "../src/server.ts";
import { Store } from "../src/store.ts";

const local = (year: number, month: number, day: number, hour = 0, minute = 0): Date =>
  new Date(year, month - 1, day, hour, minute, 0, 0);

interface TestApp {
  base: string;
  app: CronwatchServer;
  store: Store;
  logs: string[];
}

async function startApp(t: TestContext, options: Omit<Partial<ServerOptions>, "store"> = {}): Promise<TestApp> {
  const dir = mkdtempSync(join(tmpdir(), "cronwatch-server-"));
  const store = new Store(join(dir, "checks.json"));
  store.load();
  const logs: string[] = [];
  const app = createServer({ store, tickMs: 0, log: (line) => logs.push(line), ...options });
  await new Promise<void>((resolve, reject) => {
    app.server.once("error", reject);
    app.server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = app.server.address() as AddressInfo;
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { base: `http://127.0.0.1:${address.port}`, app, store, logs };
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function rawGet(base: string, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const { port } = new URL(base);
    const socket = connect(Number(port), "127.0.0.1", () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`);
    });
    let response = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => (response += chunk));
    socket.on("end", () => resolve(response));
    socket.on("error", reject);
  });
}

async function createCheck(base: string, body: unknown = { name: "nightly backup", schedule: "0 3 * * *", grace: "15m" }): Promise<Response> {
  return fetch(`${base}/api/checks`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("GET /api/health reports the service and check count", async (t) => {
  const { base } = await startApp(t);
  const response = await fetch(`${base}/api/health`);
  assert.equal(response.status, 200);
  const body = await json<{ status: string; service: string; checks: number; now: string }>(response);
  assert.equal(body.status, "ok");
  assert.equal(body.service, "cronwatch");
  assert.equal(body.checks, 0);
  assert.ok(!Number.isNaN(Date.parse(body.now)));
});

test("POST /api/checks creates a check that GET /api/checks lists", async (t) => {
  const { base, store } = await startApp(t);
  const response = await createCheck(base);
  assert.equal(response.status, 201);
  assert.match(response.headers.get("location") ?? "", /^\/api\/checks\//);
  const created = await json<{ id: string; name: string; graceSeconds: number; state: string }>(response);
  assert.match(created.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(created.name, "nightly backup");
  assert.equal(created.graceSeconds, 900);
  assert.equal(created.state, "new");
  assert.ok(store.get(created.id));

  const list = await json<Array<{ id: string }>>(await fetch(`${base}/api/checks`));
  assert.equal(list.length, 1);
  assert.equal(list[0]!.id, created.id);
});

test("POST /api/checks rejects invalid JSON, schedules and names", async (t) => {
  const { base } = await startApp(t);
  const badJson = await fetch(`${base}/api/checks`, { method: "POST", body: "{nope" });
  assert.equal(badJson.status, 400);
  assert.match((await json<{ error: string }>(badJson)).error, /not valid JSON/);

  const badSchedule = await createCheck(base, { name: "x", schedule: "every day" });
  assert.equal(badSchedule.status, 400);
  assert.match((await json<{ error: string }>(badSchedule)).error, /invalid cron/);

  const badName = await createCheck(base, { name: "   ", schedule: "* * * * *" });
  assert.equal(badName.status, 400);
  assert.match((await json<{ error: string }>(badName)).error, /name/);
});

test("GET and DELETE /api/checks/:id handle known and unknown ids", async (t) => {
  const { base, store } = await startApp(t);
  const created = await json<{ id: string }>(await createCheck(base));

  const found = await fetch(`${base}/api/checks/${created.id}`);
  assert.equal(found.status, 200);
  assert.equal((await json<{ id: string }>(found)).id, created.id);

  assert.equal((await fetch(`${base}/api/checks/does-not-exist`)).status, 404);

  const deleted = await fetch(`${base}/api/checks/${created.id}`, { method: "DELETE" });
  assert.equal(deleted.status, 204);
  assert.equal((await fetch(`${base}/api/checks/${created.id}`)).status, 404);
  assert.equal(store.list().length, 0);
});

test("pinging an unknown check is a 404", async (t) => {
  const { base } = await startApp(t);
  const response = await fetch(`${base}/ping/does-not-exist`);
  assert.equal(response.status, 404);
  assert.match(await response.text(), /no check with id/);
});

test("GET /ping/:id records the ping and returns OK", async (t) => {
  const { base } = await startApp(t);
  const created = await json<{ id: string }>(await createCheck(base));
  const response = await fetch(`${base}/ping/${created.id}`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "OK\n");

  const view = await json<{ lastPingAt: string | null; state: string }>(
    await fetch(`${base}/api/checks/${created.id}`),
  );
  assert.ok(view.lastPingAt);
  assert.equal(view.state, "up");
});

test("POST /ping/:id works too", async (t) => {
  const { base } = await startApp(t);
  const created = await json<{ id: string }>(await createCheck(base));
  const response = await fetch(`${base}/ping/${created.id}`, { method: "POST", body: "done" });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "OK\n");
});

test("the status page is honest when empty and escapes check names", async (t) => {
  const now = local(2026, 1, 5, 4, 0);
  const { base, store } = await startApp(t, { now: () => now });
  const empty = await (await fetch(`${base}/`)).text();
  assert.match(empty, /No checks yet/);
  assert.match(empty, /cronwatch add/);

  const input = assertCheckFields(
    { name: "<script>alert(1)</script>", schedule: "* * * * *", graceSeconds: 0 },
    local(2026, 1, 5, 0, 0),
  );
  store.add(makeCheck(input, local(2026, 1, 5, 0, 0)));

  const html = await (await fetch(`${base}/`)).text();
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.match(html, /badge missed/);
});

test("wrong methods get a 405 with an Allow header", async (t) => {
  const { base } = await startApp(t);
  const response = await fetch(`${base}/api/checks`, { method: "PUT" });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET, POST");
});

test("unknown API routes answer with JSON 404", async (t) => {
  const { base } = await startApp(t);
  const response = await fetch(`${base}/api/nope`);
  assert.equal(response.status, 404);
  assert.match((await json<{ error: string }>(response)).error, /no route/);
});

test("a malformed request target answers 400 instead of 500", async (t) => {
  const { base } = await startApp(t);
  const response = await rawGet(base, "//[");
  assert.match(response, /^HTTP\/1\.1 400/);
});

test("evaluate alerts once per occurrence, then again after a ping and a new miss", async (t) => {
  let current = local(2026, 1, 5, 4, 0);
  const { base, app, store, logs } = await startApp(t, { now: () => current });
  const check: CheckRecord = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "backup",
    schedule: "* * * * *",
    graceSeconds: 0,
    createdAt: local(2026, 1, 5, 0, 0).toISOString(),
    lastPingAt: null,
    alertKey: null,
  };
  store.add(check);

  await app.evaluate();
  assert.equal(logs.filter((line) => line.includes("MISSED")).length, 1);
  await app.evaluate();
  assert.equal(logs.filter((line) => line.includes("MISSED")).length, 1);

  await fetch(`${base}/ping/${check.id}`);
  current = new Date(current.getTime() + 3 * 60_000);
  await app.evaluate();
  assert.equal(logs.filter((line) => line.includes("MISSED")).length, 2);
});

test("evaluate posts alert payloads to the webhook", async (t) => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const { app, store } = await startApp(t, {
    now: () => local(2026, 1, 5, 4, 0),
    webhookUrl: "http://hook.test/alert",
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response("ok", { status: 200 });
    }) as typeof fetch,
  });
  store.add({
    id: "11111111-1111-4111-8111-111111111111",
    name: "backup",
    schedule: "* * * * *",
    graceSeconds: 0,
    createdAt: local(2026, 1, 5, 0, 0).toISOString(),
    lastPingAt: null,
    alertKey: null,
  });
  await app.evaluate();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "http://hook.test/alert");
  const payload = JSON.parse(String(calls[0]!.init?.body)) as {
    event: string;
    check: { name: string };
    expectedAt: string;
  };
  assert.equal(payload.event, "missed");
  assert.equal(payload.check.name, "backup");
  assert.ok(payload.expectedAt);
});
