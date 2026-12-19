import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { CheckRecord } from "../src/check.ts";
import { SCHEMA_VERSION, Store } from "../src/store.ts";

function tempStore(t: TestContext): Store {
  const dir = mkdtempSync(join(tmpdir(), "cronwatch-store-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return new Store(join(dir, "checks.json"));
}

function sample(overrides: Partial<CheckRecord> = {}): CheckRecord {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "nightly backup",
    schedule: "0 3 * * *",
    graceSeconds: 900,
    createdAt: "2026-01-05T00:00:00.000Z",
    lastPingAt: null,
    alertKey: null,
    ...overrides,
  };
}

test("a missing file loads as an empty store", (t) => {
  const store = tempStore(t);
  store.load();
  assert.deepEqual(store.list(), []);
});

test("add writes through and a fresh Store reads it back", (t) => {
  const store = tempStore(t);
  store.load();
  store.add(sample());
  const reloaded = new Store(store.file);
  reloaded.load();
  assert.deepEqual(reloaded.list(), [sample()]);
});

test("saves are atomic and leave no temp files behind", (t) => {
  const store = tempStore(t);
  store.load();
  store.add(sample());
  store.update(sample().id, (check) => {
    check.lastPingAt = "2026-01-05T03:00:05.000Z";
  });
  assert.deepEqual(readdirSync(join(store.file, "..")), ["checks.json"]);
});

test("the file is versioned JSON", (t) => {
  const store = tempStore(t);
  store.load();
  store.add(sample());
  const parsed = JSON.parse(readFileSync(store.file, "utf8")) as { schemaVersion: number; checks: CheckRecord[] };
  assert.equal(parsed.schemaVersion, SCHEMA_VERSION);
  assert.equal(parsed.checks.length, 1);
});

test("corrupt JSON is reported and never overwritten", (t) => {
  const store = tempStore(t);
  writeFileSync(store.file, "{broken");
  assert.throws(() => store.load(), /not valid JSON/);
  assert.equal(readFileSync(store.file, "utf8"), "{broken");
});

test("an unknown schema version is refused", (t) => {
  const store = tempStore(t);
  writeFileSync(store.file, JSON.stringify({ schemaVersion: 99, checks: [] }));
  assert.throws(() => store.load(), /schema version 99/);
});

test("a malformed check entry is refused with its index", (t) => {
  const store = tempStore(t);
  writeFileSync(store.file, JSON.stringify({ schemaVersion: 1, checks: [{ id: "x" }] }));
  assert.throws(() => store.load(), /check #1 is malformed/);
});

test("an invalid stored schedule is refused", (t) => {
  const store = tempStore(t);
  writeFileSync(store.file, JSON.stringify({ schemaVersion: 1, checks: [sample({ schedule: "nope" })] }));
  assert.throws(() => store.load(), /invalid schedule/);
});

test("duplicate ids are refused", (t) => {
  const store = tempStore(t);
  store.load();
  store.add(sample());
  assert.throws(() => store.add(sample()), /already exists/);
});

test("remove reports whether it deleted and persists", (t) => {
  const store = tempStore(t);
  store.load();
  store.add(sample());
  assert.equal(store.remove("nope"), false);
  assert.equal(store.remove(sample().id), true);
  const reloaded = new Store(store.file);
  reloaded.load();
  assert.deepEqual(reloaded.list(), []);
});

test("update mutates a copy and persists", (t) => {
  const store = tempStore(t);
  store.load();
  store.add(sample());
  const updated = store.update(sample().id, (check) => {
    check.lastPingAt = "2026-01-05T03:00:05.000Z";
    check.alertKey = null;
  });
  assert.equal(updated?.lastPingAt, "2026-01-05T03:00:05.000Z");
  assert.equal(store.update("nope", () => {}), undefined);
  const reloaded = new Store(store.file);
  reloaded.load();
  assert.equal(reloaded.get(sample().id)?.lastPingAt, "2026-01-05T03:00:05.000Z");
});
