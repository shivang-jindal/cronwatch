import { UsageError } from "./errors.ts";

const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };

/** Parse "30s", "15m", "2h", "1d" or a bare number of seconds into seconds. */
export function parseDuration(text: string): number {
  const match = /^(\d+)([smhd])?$/.exec(text.trim());
  if (!match) {
    throw new UsageError(`invalid duration "${text}" - use 30s, 15m, 2h, 1d or a plain number of seconds`);
  }
  return Number(match[1]) * UNIT_SECONDS[match[2] ?? "s"]!;
}

/** Render seconds compactly: 5400 -> "1h 30m", 0 -> "0s". */
export function formatDuration(seconds: number): string {
  let rest = Math.max(0, Math.floor(seconds));
  if (rest === 0) return "0s";
  const parts: string[] = [];
  for (const [suffix, size] of [["d", 86400], ["h", 3600], ["m", 60], ["s", 1]] as const) {
    const amount = Math.floor(rest / size);
    if (amount > 0) {
      parts.push(`${amount}${suffix}`);
      rest -= amount * size;
    }
  }
  return parts.join(" ");
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const pad2 = (value: number): string => String(value).padStart(2, "0");

/** Local wall-clock time, e.g. "Sat 2026-12-19 03:00:00". */
export function formatLocal(date: Date): string {
  return `${DAY_NAMES[date.getDay()]} ${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/** "in 2h 5m" / "3m ago" relative to `from`. */
export function formatRelative(from: Date, to: Date): string {
  const diffSeconds = Math.round((to.getTime() - from.getTime()) / 1000);
  const text = formatDuration(Math.abs(diffSeconds));
  return diffSeconds >= 0 ? `in ${text}` : `${text} ago`;
}
