import { UsageError } from "./errors.ts";

/**
 * Five-field cron expressions: minute hour day-of-month month day-of-week.
 * Supports `*`, numbers, ranges, lists, steps, month/day names and @macros.
 * Classic cron semantics apply: when both day-of-month and day-of-week are
 * restricted, a day matches if EITHER matches.
 */

const MACROS: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};

const MONTH_NAMES = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const DOW_NAMES = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

interface FieldSpec {
  label: string;
  min: number;
  max: number;
  names?: Record<string, number>;
  normalize?: (value: number) => number;
}

const MINUTE: FieldSpec = { label: "minute", min: 0, max: 59 };
const HOUR: FieldSpec = { label: "hour", min: 0, max: 23 };
const DAY_OF_MONTH: FieldSpec = { label: "day of month", min: 1, max: 31 };
const MONTH: FieldSpec = {
  label: "month",
  min: 1,
  max: 12,
  names: Object.fromEntries(MONTH_NAMES.map((name, index) => [name, index + 1])),
};
const DAY_OF_WEEK: FieldSpec = {
  label: "day of week",
  min: 0,
  max: 7,
  names: Object.fromEntries(DOW_NAMES.map((name, index) => [name, index])),
  // Classic cron accepts both 0 and 7 for Sunday.
  normalize: (value) => (value === 7 ? 0 : value),
};

export interface CronSchedule {
  minutes: number[];
  hours: number[];
  daysOfMonth: number[];
  months: number[];
  daysOfWeek: number[];
  domRestricted: boolean;
  dowRestricted: boolean;
}

function fieldError(spec: FieldSpec, raw: string, expression: string): UsageError {
  const range = `${spec.min}-${spec.max}`;
  const names = spec.names ? ` or a name (${Object.keys(spec.names).join(", ")})` : "";
  return new UsageError(
    `invalid cron expression "${expression}": "${raw}" is not a valid ${spec.label} (expected ${range}${names})`,
  );
}

function parseValue(raw: string, spec: FieldSpec, expression: string): number {
  let value: number;
  if (/^\d+$/.test(raw)) {
    value = Number(raw);
  } else {
    const named = spec.names?.[raw.toUpperCase()];
    if (named === undefined) throw fieldError(spec, raw, expression);
    value = named;
  }
  if (value < spec.min || value > spec.max) throw fieldError(spec, raw, expression);
  return value;
}

function parseField(text: string, spec: FieldSpec, expression: string): number[] {
  const values = new Set<number>();
  for (const item of text.split(",")) {
    if (item === "") {
      throw new UsageError(`invalid cron expression "${expression}": empty item in the ${spec.label} field "${text}"`);
    }
    const pieces = item.split("/");
    if (pieces.length > 2) {
      throw new UsageError(`invalid cron expression "${expression}": "${item}" has more than one step`);
    }
    const [base, stepText] = pieces as [string, string | undefined];
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) === 0) {
        throw new UsageError(`invalid cron expression "${expression}": step in "${item}" must be a positive integer`);
      }
      step = Number(stepText);
    }
    let start: number;
    let end: number;
    if (base === "*") {
      start = spec.min;
      end = spec.max;
    } else if (base.includes("-")) {
      const range = base.split("-");
      if (range.length !== 2 || range[0] === "" || range[1] === "") {
        throw new UsageError(`invalid cron expression "${expression}": "${base}" is not a valid range`);
      }
      start = parseValue(range[0]!, spec, expression);
      end = parseValue(range[1]!, spec, expression);
      if (start > end) {
        throw new UsageError(`invalid cron expression "${expression}": range "${base}" starts after it ends`);
      }
    } else {
      start = parseValue(base, spec, expression);
      // Classic cron: "5/15" means "from 5 to the maximum, every 15".
      end = stepText === undefined ? start : spec.max;
    }
    for (let value = start; value <= end; value += step) {
      values.add(spec.normalize ? spec.normalize(value) : value);
    }
  }
  return [...values].sort((a, b) => a - b);
}

export function parseCron(expression: string): CronSchedule {
  const trimmed = expression.trim();
  if (!trimmed) throw new UsageError("cron expression is empty");
  const expanded = MACROS[trimmed.toLowerCase()] ?? trimmed;
  const parts = expanded.split(/\s+/);
  if (parts.length !== 5) {
    throw new UsageError(
      `invalid cron expression "${expression}": expected 5 fields (minute hour day-of-month month day-of-week), got ${parts.length}`,
    );
  }
  const [minuteText, hourText, domText, monthText, dowText] = parts as [string, string, string, string, string];
  return {
    minutes: parseField(minuteText, MINUTE, expression),
    hours: parseField(hourText, HOUR, expression),
    daysOfMonth: parseField(domText, DAY_OF_MONTH, expression),
    months: parseField(monthText, MONTH, expression),
    daysOfWeek: parseField(dowText, DAY_OF_WEEK, expression),
    domRestricted: !domText.startsWith("*"),
    dowRestricted: !dowText.startsWith("*"),
  };
}

/** Whether a calendar day matches the schedule (date part only). */
export function dayMatches(schedule: CronSchedule, date: Date): boolean {
  if (!schedule.months.includes(date.getMonth() + 1)) return false;
  const dom = schedule.daysOfMonth.includes(date.getDate());
  const dow = schedule.daysOfWeek.includes(date.getDay());
  if (schedule.domRestricted && schedule.dowRestricted) return dom || dow;
  return dom && dow;
}

/**
 * The next `count` runs strictly after `from`, in local time. Scans at most
 * eight years ahead, so impossible expressions (31 February) return fewer
 * entries than requested - possibly none.
 */
export function nextRuns(schedule: CronSchedule, from: Date, count = 1): Date[] {
  if (!Number.isInteger(count) || count < 1) {
    throw new UsageError(`count must be a positive integer, got ${count}`);
  }
  const results: Date[] = [];
  const seen = new Set<number>();
  const fromMs = from.getTime();
  const startDay = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const maxDays = 366 * 8 + 2;

  for (let offset = 0; offset < maxDays && results.length < count; offset++) {
    const day = new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate() + offset);
    if (!dayMatches(schedule, day)) continue;
    for (const hour of schedule.hours) {
      for (const minute of schedule.minutes) {
        const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute, 0, 0);
        const ms = candidate.getTime();
        if (ms <= fromMs || seen.has(ms)) continue;
        seen.add(ms);
        results.push(candidate);
        if (results.length >= count) return results.sort((a, b) => a.getTime() - b.getTime());
      }
    }
  }
  return results.sort((a, b) => a.getTime() - b.getTime());
}

export interface CronExplanation {
  summary: string;
  fields: { label: string; text: string }[];
}

function describeValues(
  values: number[],
  min: number,
  max: number,
  unit: string,
  names?: string[],
  nameOffset = 0,
): string {
  if (values.length === max - min + 1) return `every ${unit}`;
  const label = (value: number): string => (names ? names[value - nameOffset] ?? String(value) : String(value));
  const step = values.length > 1 ? values[1]! - values[0]! : 0;
  if (step > 1 && values.every((value, index) => value === values[0]! + index * step)) {
    return values[0] === min
      ? `every ${step} ${unit}s`
      : `every ${step} ${unit}s starting at ${label(values[0]!)}`;
  }
  const shown = values.slice(0, 12).map(label).join(", ");
  return values.length > 12 ? `${shown}, ... (${values.length} values)` : shown;
}

const pad2 = (value: number): string => String(value).padStart(2, "0");

export function explainCron(schedule: CronSchedule): CronExplanation {
  const fields = [
    { label: "minute", text: describeValues(schedule.minutes, 0, 59, "minute") },
    { label: "hour", text: describeValues(schedule.hours, 0, 23, "hour") },
    { label: "day of month", text: describeValues(schedule.daysOfMonth, 1, 31, "day") },
    { label: "month", text: describeValues(schedule.months, 1, 12, "month", MONTH_NAMES, 1) },
    { label: "day of week", text: describeValues(schedule.daysOfWeek, 0, 6, "day", DOW_NAMES, 0) },
  ];

  const everyMinute = schedule.minutes.length === 60;
  const everyHour = schedule.hours.length === 24;
  const minuteStep = schedule.minutes.length > 1 ? schedule.minutes[1]! - schedule.minutes[0]! : 0;
  const evenMinutes =
    minuteStep > 1 && schedule.minutes[0] === 0 && schedule.minutes.every((value, index) => value === index * minuteStep);
  let time: string;
  if (everyMinute && everyHour) {
    time = "Every minute";
  } else if (schedule.minutes.length === 1 && everyHour) {
    time = `At minute ${pad2(schedule.minutes[0]!)} of every hour`;
  } else if (evenMinutes && everyHour) {
    time = `Every ${minuteStep} minutes`;
  } else if (schedule.hours.length === 1 && everyMinute) {
    time = `Every minute from ${pad2(schedule.hours[0]!)}:00 to ${pad2(schedule.hours[0]!)}:59`;
  } else {
    const combos = schedule.hours.flatMap((hour) => schedule.minutes.map((minute) => `${pad2(hour)}:${pad2(minute)}`));
    time = combos.length <= 12
      ? `At ${combos.join(", ")}`
      : `At minutes ${schedule.minutes.join(", ")} of hours ${schedule.hours.join(", ")}`;
  }

  const dom = schedule.domRestricted ? `day-of-month ${schedule.daysOfMonth.join(", ")}` : null;
  const dow = schedule.dowRestricted ? schedule.daysOfWeek.map((day) => DOW_NAMES[day]).join(", ") : null;
  let day: string;
  if (dom && dow) day = `on ${dom} or ${dow} (cron matches either)`;
  else if (dom) day = `on ${dom}`;
  else if (dow) day = `on ${dow}`;
  else day = "every day";
  if (schedule.months.length !== 12) {
    day += ` in ${schedule.months.map((month) => MONTH_NAMES[month - 1]).join(", ")}`;
  }

  return { summary: `${time}, ${day}.`, fields };
}
