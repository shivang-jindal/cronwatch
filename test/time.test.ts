import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDuration, formatLocal, formatRelative, parseDuration } from "../src/time.ts";

test("parses durations with units and bare seconds", () => {
  assert.equal(parseDuration("30s"), 30);
  assert.equal(parseDuration("15m"), 900);
  assert.equal(parseDuration("2h"), 7200);
  assert.equal(parseDuration("1d"), 86400);
  assert.equal(parseDuration("90"), 90);
  assert.equal(parseDuration(" 5m "), 300);
});

test("rejects malformed durations", () => {
  for (const bad of ["", "15x", "-5m", "1.5h", "m15"]) {
    assert.throws(() => parseDuration(bad), /invalid duration/, `expected "${bad}" to be rejected`);
  }
});

test("formats durations compactly", () => {
  assert.equal(formatDuration(0), "0s");
  assert.equal(formatDuration(45), "45s");
  assert.equal(formatDuration(5400), "1h 30m");
  assert.equal(formatDuration(90000), "1d 1h");
});

test("formats relative times in both directions", () => {
  const from = new Date(2026, 0, 5, 12, 0, 0);
  assert.equal(formatRelative(from, new Date(2026, 0, 5, 12, 5, 0)), "in 5m");
  assert.equal(formatRelative(from, new Date(2026, 0, 5, 11, 57, 0)), "3m ago");
});

test("formats local wall-clock time", () => {
  const date = new Date(2026, 0, 5, 3, 4, 5);
  assert.equal(formatLocal(date), "Mon 2026-01-05 03:04:05");
});
