import assert from "node:assert/strict";
import { test } from "node:test";
import { explainCron, nextRuns, parseCron } from "../src/cron.ts";

/** Local wall-clock date - keeps assertions independent of the machine timezone. */
const local = (year: number, month: number, day: number, hour = 0, minute = 0): Date =>
  new Date(year, month - 1, day, hour, minute, 0, 0);

test("parses a plain expression into field sets", () => {
  const schedule = parseCron("0 3 * * *");
  assert.deepEqual(schedule.minutes, [0]);
  assert.deepEqual(schedule.hours, [3]);
  assert.equal(schedule.daysOfMonth.length, 31);
  assert.equal(schedule.months.length, 12);
  assert.equal(schedule.daysOfWeek.length, 7);
  assert.equal(schedule.domRestricted, false);
  assert.equal(schedule.dowRestricted, false);
});

test("asterisks expand to every value", () => {
  const schedule = parseCron("* * * * *");
  assert.equal(schedule.minutes.length, 60);
  assert.equal(schedule.hours.length, 24);
});

test("supports steps, ranges and lists", () => {
  assert.deepEqual(parseCron("*/15 * * * *").minutes, [0, 15, 30, 45]);
  assert.deepEqual(parseCron("10-20/5 * * * *").minutes, [10, 15, 20]);
  assert.deepEqual(parseCron("1,5,9-11 * * * *").minutes, [1, 5, 9, 10, 11]);
});

test("a single value with a step runs from that value to the maximum", () => {
  assert.deepEqual(parseCron("5/15 * * * *").minutes, [5, 20, 35, 50]);
});

test("Sunday is accepted as both 0 and 7", () => {
  assert.deepEqual(parseCron("0 0 * * 7").daysOfWeek, [0]);
  assert.deepEqual(parseCron("0 0 * * 0").daysOfWeek, [0]);
});

test("month and weekday names work, including in ranges", () => {
  const schedule = parseCron("0 0 * jan-mar mon-fri");
  assert.deepEqual(schedule.months, [1, 2, 3]);
  assert.deepEqual(schedule.daysOfWeek, [1, 2, 3, 4, 5]);
});

test("@macros expand like their 5-field form", () => {
  assert.deepEqual(parseCron("@daily"), parseCron("0 0 * * *"));
  assert.deepEqual(parseCron("@hourly").minutes, [0]);
});

test("rejects malformed expressions with actionable messages", () => {
  const bad = [
    "",
    "* * * *",
    "60 * * * *",
    "* 24 * * *",
    "* * 0 * *",
    "* * * 13 *",
    "* * * * 8",
    "5-1 * * * *",
    "*/0 * * * *",
    "1/2/3 * * * *",
    "abc * * * *",
    "1- * * * *",
    ",1 * * * *",
  ];
  for (const expression of bad) {
    assert.throws(() => parseCron(expression), /invalid cron|empty/, `expected "${expression}" to be rejected`);
  }
});

test("day-of-month and day-of-week are OR-ed when both are restricted", () => {
  const runs = nextRuns(parseCron("0 0 13 * FRI"), local(2026, 1, 1), 3);
  // Jan 2026: the 2nd and 9th are Fridays, the 13th is a Tuesday.
  assert.deepEqual(runs.map((run) => run.getDate()), [2, 9, 13]);
  assert.deepEqual(nextRuns(parseCron("0 0 13 * *"), local(2026, 1, 1), 1).map((run) => run.getDate()), [13]);
  assert.deepEqual(nextRuns(parseCron("0 0 * * FRI"), local(2026, 1, 1), 1).map((run) => run.getDate()), [2]);
});

test("next runs are strictly after the starting instant", () => {
  const runs = nextRuns(parseCron("0 3 * * *"), local(2026, 1, 5, 3, 0), 1);
  assert.equal(runs[0]!.getDate(), 6);
});

test("handles leap days and reports impossible expressions honestly", () => {
  const leap = nextRuns(parseCron("0 0 29 2 *"), local(2026, 1, 1), 1);
  assert.equal(leap[0]!.getFullYear(), 2028);
  assert.equal(leap[0]!.getMonth(), 1);
  assert.equal(leap[0]!.getDate(), 29);
  const afterLeap = nextRuns(parseCron("0 0 29 2 *"), local(2029, 1, 1), 1);
  assert.equal(afterLeap[0]!.getFullYear(), 2032);
  assert.deepEqual(nextRuns(parseCron("0 0 31 2 *"), local(2026, 1, 1), 3), []);
});

test("rolls over month and year boundaries", () => {
  const runs = nextRuns(parseCron("0 0 1 * *"), local(2026, 1, 31, 12), 2);
  assert.equal(runs[0]!.getMonth(), 1);
  assert.equal(runs[0]!.getDate(), 1);
  assert.equal(runs[1]!.getMonth(), 2);
});

test("returns the requested number of runs, in order", () => {
  const runs = nextRuns(parseCron("*/10 * * * *"), local(2026, 3, 1, 10, 3), 5);
  assert.equal(runs.length, 5);
  for (let i = 1; i < runs.length; i++) assert.ok(runs[i]!.getTime() > runs[i - 1]!.getTime());
  assert.equal(runs[0]!.getMinutes(), 10);
});

test("rejects a non-positive count", () => {
  assert.throws(() => nextRuns(parseCron("* * * * *"), local(2026, 1, 1), 0), /count/);
});

test("explains an expression in plain words", () => {
  const explanation = explainCron(parseCron("0 3 * * *"));
  assert.equal(explanation.summary, "At 03:00, every day.");
  assert.equal(explanation.fields.length, 5);
  assert.equal(explanation.fields[0]!.text, "0");
  const every15 = explainCron(parseCron("*/15 * * * *"));
  assert.equal(every15.summary, "Every 15 minutes, every day.");
});
