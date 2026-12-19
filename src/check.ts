import { randomUUID } from "node:crypto";
import { nextRuns, parseCron } from "./cron.ts";
import { UsageError } from "./errors.ts";
import { parseDuration } from "./time.ts";

/** One monitored job, as persisted in checks.json. */
export interface CheckRecord {
  id: string;
  name: string;
  schedule: string;
  graceSeconds: number;
  createdAt: string;
  lastPingAt: string | null;
  /** `<state>:<expectedAt>` already alerted for, so one occurrence alerts once. */
  alertKey: string | null;
}

export interface CheckInput {
  name: string;
  schedule: string;
  graceSeconds: number;
}

export type CheckState = "new" | "up" | "late" | "missed";

export interface CheckStatus {
  state: CheckState;
  /** Next scheduled run after the last ping (or after creation). */
  expectedAt: string | null;
  /** expectedAt + grace - after this the check is missed. */
  deadlineAt: string | null;
  /** Milliseconds past the deadline when missed, 0 otherwise. */
  overdueMs: number;
}

export interface CheckView {
  id: string;
  name: string;
  schedule: string;
  graceSeconds: number;
  createdAt: string;
  lastPingAt: string | null;
  state: CheckState;
  expectedAt: string | null;
  deadlineAt: string | null;
}

const MAX_NAME_LENGTH = 200;
const MAX_GRACE_SECONDS = 366 * 86400;

/**
 * Validate already-typed fields (used by the CLI). Throws UsageError with an
 * actionable message; returns the normalized input.
 */
export function assertCheckFields(input: CheckInput, now: Date): CheckInput {
  const name = input.name.trim();
  if (!name) throw new UsageError("check name must not be empty");
  if (name.length > MAX_NAME_LENGTH) {
    throw new UsageError(`check name is too long (${name.length} chars, max ${MAX_NAME_LENGTH})`);
  }
  if (!Number.isInteger(input.graceSeconds) || input.graceSeconds < 0 || input.graceSeconds > MAX_GRACE_SECONDS) {
    throw new UsageError(`grace must be between 0s and 366d, got ${input.graceSeconds}s`);
  }
  const schedule = parseCron(input.schedule);
  if (nextRuns(schedule, now, 1).length === 0) {
    throw new UsageError(
      `schedule "${input.schedule}" never runs within the next 8 years - check the day-of-month and month fields`,
    );
  }
  return { name, schedule: input.schedule.trim().replace(/\s+/g, " "), graceSeconds: input.graceSeconds };
}

/** Validate a JSON API body: `{ name, schedule, grace? | graceSeconds? }`. */
export function validateCheckInput(input: unknown, now: Date): CheckInput {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new UsageError("request body must be a JSON object like {\"name\": \"nightly backup\", \"schedule\": \"0 3 * * *\"}");
  }
  const record = input as Record<string, unknown>;
  if (typeof record.name !== "string") throw new UsageError(`"name" is required and must be a string`);
  if (typeof record.schedule !== "string") throw new UsageError(`"schedule" is required and must be a cron string`);
  let graceSeconds = 300;
  if (record.grace !== undefined && record.graceSeconds !== undefined) {
    throw new UsageError(`provide only one of "grace" and "graceSeconds"`);
  }
  if (record.grace !== undefined) {
    if (typeof record.grace !== "string") throw new UsageError(`"grace" must be a duration string like "15m"`);
    graceSeconds = parseDuration(record.grace);
  } else if (record.graceSeconds !== undefined) {
    if (typeof record.graceSeconds !== "number" || !Number.isInteger(record.graceSeconds) || record.graceSeconds < 0) {
      throw new UsageError(`"graceSeconds" must be a non-negative integer`);
    }
    graceSeconds = record.graceSeconds;
  }
  return assertCheckFields({ name: record.name, schedule: record.schedule, graceSeconds }, now);
}

export function makeCheck(input: CheckInput, now: Date): CheckRecord {
  return {
    id: randomUUID(),
    name: input.name,
    schedule: input.schedule,
    graceSeconds: input.graceSeconds,
    createdAt: now.toISOString(),
    lastPingAt: null,
    alertKey: null,
  };
}

/**
 * State machine: `new` until the first expected run, `up` while the next run
 * is in the future, `late` between the expected run and expected+grace,
 * `missed` after that.
 */
export function checkStatus(check: CheckRecord, now: Date): CheckStatus {
  const schedule = parseCron(check.schedule);
  const anchor = new Date(check.lastPingAt ?? check.createdAt);
  const [expected] = nextRuns(schedule, anchor, 1);
  if (!expected) {
    return { state: "missed", expectedAt: null, deadlineAt: null, overdueMs: 0 };
  }
  const deadline = new Date(expected.getTime() + check.graceSeconds * 1000);
  const expectedAt = expected.toISOString();
  const deadlineAt = deadline.toISOString();
  if (now.getTime() < expected.getTime()) {
    return { state: check.lastPingAt ? "up" : "new", expectedAt, deadlineAt, overdueMs: 0 };
  }
  if (now.getTime() < deadline.getTime()) {
    return { state: "late", expectedAt, deadlineAt, overdueMs: 0 };
  }
  return { state: "missed", expectedAt, deadlineAt, overdueMs: now.getTime() - deadline.getTime() };
}

export function checkView(check: CheckRecord, now: Date): CheckView {
  const status = checkStatus(check, now);
  return {
    id: check.id,
    name: check.name,
    schedule: check.schedule,
    graceSeconds: check.graceSeconds,
    createdAt: check.createdAt,
    lastPingAt: check.lastPingAt,
    state: status.state,
    expectedAt: status.expectedAt,
    deadlineAt: status.deadlineAt,
  };
}

export interface PendingAlert {
  key: string;
  state: "late" | "missed";
  expectedAt: string;
}

/** The alert this check still owes for its current occurrence, if any. */
export function pendingAlert(check: CheckRecord, now: Date): PendingAlert | null {
  const status = checkStatus(check, now);
  if ((status.state !== "late" && status.state !== "missed") || !status.expectedAt) return null;
  const key = `${status.state}:${status.expectedAt}`;
  if (check.alertKey === key) return null;
  return { key, state: status.state, expectedAt: status.expectedAt };
}

export function isCheckRecord(value: unknown): value is CheckRecord {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    record.id.length > 0 &&
    typeof record.name === "string" &&
    typeof record.schedule === "string" &&
    typeof record.graceSeconds === "number" &&
    Number.isInteger(record.graceSeconds) &&
    record.graceSeconds >= 0 &&
    typeof record.createdAt === "string" &&
    !Number.isNaN(Date.parse(record.createdAt)) &&
    (record.lastPingAt === null ||
      (typeof record.lastPingAt === "string" && !Number.isNaN(Date.parse(record.lastPingAt)))) &&
    (record.alertKey === null || typeof record.alertKey === "string")
  );
}
