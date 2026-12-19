import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkStatus,
  checkView,
  isCheckRecord,
  pendingAlert,
  validateCheckInput,
  type CheckRecord,
} from "../src/check.ts";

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

test("a never-pinged check is new before its first expected run", () => {
  const status = checkStatus(record(), local(2026, 1, 5, 2, 0));
  assert.equal(status.state, "new");
  assert.equal(status.expectedAt, iso(local(2026, 1, 5, 3, 0)));
  assert.equal(status.deadlineAt, iso(local(2026, 1, 5, 3, 15)));
});

test("a check becomes late exactly at its expected run", () => {
  assert.equal(checkStatus(record(), local(2026, 1, 5, 3, 0)).state, "late");
});

test("the grace window ends at a hard boundary", () => {
  assert.equal(checkStatus(record(), local(2026, 1, 5, 3, 14, 59)).state, "late");
  assert.equal(checkStatus(record(), local(2026, 1, 5, 3, 15)).state, "missed");
  assert.ok(checkStatus(record(), local(2026, 1, 5, 4, 15)).overdueMs > 0);
});

test("with zero grace a check is missed at the expected run", () => {
  assert.equal(checkStatus(record({ graceSeconds: 0 }), local(2026, 1, 5, 3, 0)).state, "missed");
});

test("a ping returns the check to up and moves the expectation", () => {
  const pinged = record({ lastPingAt: iso(local(2026, 1, 5, 3, 5)) });
  const status = checkStatus(pinged, local(2026, 1, 5, 3, 6));
  assert.equal(status.state, "up");
  assert.equal(status.expectedAt, iso(local(2026, 1, 6, 3, 0)));
});

test("an early ping does not skip the upcoming run", () => {
  const early = record({ lastPingAt: iso(local(2026, 1, 5, 2, 59)) });
  const status = checkStatus(early, local(2026, 1, 5, 2, 59));
  assert.equal(status.state, "up");
  assert.equal(status.expectedAt, iso(local(2026, 1, 5, 3, 0)));
});

test("pendingAlert fires once per state and occurrence", () => {
  const now = local(2026, 1, 5, 3, 5);
  const alert = pendingAlert(record(), now);
  assert.ok(alert);
  assert.equal(alert.state, "late");
  assert.equal(alert.expectedAt, iso(local(2026, 1, 5, 3, 0)));
  assert.equal(pendingAlert({ ...record(), alertKey: alert.key }, now), null);

  const missed = pendingAlert({ ...record(), alertKey: alert.key }, local(2026, 1, 5, 4, 0));
  assert.ok(missed);
  assert.equal(missed.state, "missed");
  assert.notEqual(missed.key, alert.key);
});

test("pendingAlert stays quiet while a check is new or up", () => {
  assert.equal(pendingAlert(record(), local(2026, 1, 5, 2, 0)), null);
  assert.equal(
    pendingAlert(record({ lastPingAt: iso(local(2026, 1, 5, 3, 1)) }), local(2026, 1, 5, 3, 2)),
    null,
  );
});

test("validateCheckInput normalizes API bodies", () => {
  const now = local(2026, 1, 5, 0, 0);
  assert.deepEqual(validateCheckInput({ name: "  backup  ", schedule: "0 3 * * *", grace: "15m" }, now), {
    name: "backup",
    schedule: "0 3 * * *",
    graceSeconds: 900,
  });
  assert.equal(validateCheckInput({ name: "x", schedule: "@daily", graceSeconds: 60 }, now).graceSeconds, 60);
});

test("validateCheckInput rejects bad input with specific messages", () => {
  const now = local(2026, 1, 5, 0, 0);
  assert.throws(() => validateCheckInput({ schedule: "* * * * *" }, now), /"name"/);
  assert.throws(() => validateCheckInput({ name: "x", schedule: "nope" }, now), /invalid cron/);
  assert.throws(() => validateCheckInput({ name: "x", schedule: "0 0 31 2 *" }, now), /never runs/);
  assert.throws(() => validateCheckInput({ name: "x", schedule: "* * * * *", grace: "soon" }, now), /invalid duration/);
  assert.throws(() => validateCheckInput({ name: "x", schedule: "* * * * *", graceSeconds: -1 }, now), /graceSeconds/);
  assert.throws(
    () => validateCheckInput({ name: "x", schedule: "* * * * *", grace: "5m", graceSeconds: 60 }, now),
    /only one of "grace" and "graceSeconds"/,
  );
  assert.throws(() => validateCheckInput(null, now), /JSON object/);
});

test("checkView exposes the record plus its live state", () => {
  const view = checkView(record(), local(2026, 1, 5, 3, 30));
  assert.equal(view.id, record().id);
  assert.equal(view.state, "missed");
  assert.equal(view.expectedAt, iso(local(2026, 1, 5, 3, 0)));
  assert.equal(view.deadlineAt, iso(local(2026, 1, 5, 3, 15)));
});

test("isCheckRecord guards the persisted shape", () => {
  assert.equal(isCheckRecord(record()), true);
  assert.equal(isCheckRecord({ ...record(), graceSeconds: -1 }), false);
  assert.equal(isCheckRecord({ ...record(), lastPingAt: "not a date" }), false);
  assert.equal(isCheckRecord(null), false);
});
