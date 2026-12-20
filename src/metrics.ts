import { checkStatus, type CheckRecord, type CheckState } from "./check.ts";

/** Prometheus label values escape backslash, quote and newline. */
export function escapeLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

const STATES: readonly CheckState[] = ["new", "up", "late", "missed"];

/**
 * Prometheus text exposition (version 0.0.4) of the current check states.
 * `up` is 1 only for a check that has pinged and is not overdue; `new`
 * (never pinged, first run still ahead) counts as 0.
 */
export function renderMetrics(checks: CheckRecord[], now: Date): string {
  const lines: string[] = [];

  lines.push("# HELP cronwatch_check_up 1 when the check is up, 0 when it is new, late or missed");
  lines.push("# TYPE cronwatch_check_up gauge");
  for (const check of checks) {
    const status = checkStatus(check, now);
    const labels = `id="${escapeLabel(check.id)}",name="${escapeLabel(check.name)}",state="${status.state}"`;
    lines.push(`cronwatch_check_up{${labels}} ${status.state === "up" ? 1 : 0}`);
  }

  lines.push("# HELP cronwatch_check_last_ping_timestamp_seconds Unix time of the last ping (no line when never pinged)");
  lines.push("# TYPE cronwatch_check_last_ping_timestamp_seconds gauge");
  for (const check of checks) {
    if (check.lastPingAt === null) continue;
    lines.push(
      `cronwatch_check_last_ping_timestamp_seconds{id="${escapeLabel(check.id)}"} ${Date.parse(check.lastPingAt) / 1000}`,
    );
  }

  lines.push("# HELP cronwatch_check_overdue_seconds Seconds past the deadline for missed checks, 0 otherwise");
  lines.push("# TYPE cronwatch_check_overdue_seconds gauge");
  for (const check of checks) {
    const status = checkStatus(check, now);
    lines.push(`cronwatch_check_overdue_seconds{id="${escapeLabel(check.id)}"} ${status.overdueMs / 1000}`);
  }

  lines.push("# HELP cronwatch_checks Number of checks by state");
  lines.push("# TYPE cronwatch_checks gauge");
  const counts = new Map<CheckState, number>(STATES.map((state) => [state, 0]));
  for (const check of checks) {
    const state = checkStatus(check, now).state;
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  for (const state of STATES) lines.push(`cronwatch_checks{state="${state}"} ${counts.get(state) ?? 0}`);

  return `${lines.join("\n")}\n`;
}
