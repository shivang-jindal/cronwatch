import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isCheckRecord, type CheckRecord } from "./check.ts";
import { parseCron } from "./cron.ts";
import { CronwatchError } from "./errors.ts";

export const SCHEMA_VERSION = 1;

export interface StoreData {
  schemaVersion: number;
  checks: CheckRecord[];
}

export function resolveDataDir(flagValue: string | undefined): string {
  return flagValue ?? process.env.CRONWATCH_HOME ?? join(homedir(), ".cronwatch");
}

export function storePath(dataDir: string): string {
  return join(dataDir, "checks.json");
}

/**
 * Tiny JSON store. Every mutation is written atomically (temp file, fsync,
 * rename). Corrupt files are reported and never overwritten.
 */
export class Store {
  readonly file: string;
  data: StoreData;

  constructor(file: string) {
    this.file = file;
    this.data = { schemaVersion: SCHEMA_VERSION, checks: [] };
  }

  load(): void {
    let raw: string;
    try {
      raw = readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.data = { schemaVersion: SCHEMA_VERSION, checks: [] };
        return;
      }
      throw new CronwatchError(`cannot read ${this.file}: ${(error as Error).message}`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new CronwatchError(
        `${this.file} is not valid JSON (${(error as Error).message}). It was left untouched - fix it or move it away and retry.`,
      );
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new CronwatchError(`${this.file} does not contain a cronwatch store object. It was left untouched - fix it or move it away.`);
    }
    const record = parsed as Record<string, unknown>;
    if (record.schemaVersion !== SCHEMA_VERSION) {
      throw new CronwatchError(
        `${this.file} has schema version ${String(record.schemaVersion)}, but this build understands version ${SCHEMA_VERSION}. It was left untouched - use a matching cronwatch version or migrate the file by hand.`,
      );
    }
    if (!Array.isArray(record.checks)) {
      throw new CronwatchError(`${this.file} has no "checks" array. It was left untouched - fix it by hand or move it away.`);
    }
    const ids = new Set<string>();
    record.checks.forEach((entry, index) => {
      if (!isCheckRecord(entry)) {
        throw new CronwatchError(
          `${this.file}: check #${index + 1} is malformed (needs id, name, schedule, graceSeconds, createdAt, lastPingAt and alertKey). It was left untouched - fix or remove that entry.`,
        );
      }
      try {
        parseCron(entry.schedule);
      } catch (error) {
        throw new CronwatchError(
          `${this.file}: check "${entry.name}" (${entry.id}) has an invalid schedule: ${(error as Error).message}. It was left untouched - fix or remove that entry.`,
        );
      }
      if (ids.has(entry.id)) {
        throw new CronwatchError(`${this.file}: duplicate check id ${entry.id} - remove one of the entries. It was left untouched.`);
      }
      ids.add(entry.id);
    });
    this.data = { schemaVersion: SCHEMA_VERSION, checks: record.checks as CheckRecord[] };
  }

  save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      const fd = openSync(tmp, "w");
      try {
        writeSync(fd, `${JSON.stringify(this.data, null, 2)}\n`);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, this.file);
    } catch (error) {
      try {
        unlinkSync(tmp);
      } catch {
        // temp file never created or already renamed
      }
      throw new CronwatchError(`cannot save ${this.file}: ${(error as Error).message}`);
    }
  }

  list(): CheckRecord[] {
    return this.data.checks.map((check) => ({ ...check }));
  }

  get(id: string): CheckRecord | undefined {
    const found = this.data.checks.find((check) => check.id === id);
    return found ? { ...found } : undefined;
  }

  add(check: CheckRecord): void {
    if (this.data.checks.some((existing) => existing.id === check.id)) {
      throw new CronwatchError(`check ${check.id} already exists in ${this.file}`);
    }
    this.data.checks.push({ ...check });
    try {
      this.save();
    } catch (error) {
      this.data.checks.pop();
      throw error;
    }
  }

  remove(id: string): boolean {
    const index = this.data.checks.findIndex((check) => check.id === id);
    if (index === -1) return false;
    const [removed] = this.data.checks.splice(index, 1);
    try {
      this.save();
    } catch (error) {
      this.data.checks.splice(index, 0, removed!);
      throw error;
    }
    return true;
  }

  update(id: string, mutate: (check: CheckRecord) => void): CheckRecord | undefined {
    const index = this.data.checks.findIndex((check) => check.id === id);
    if (index === -1) return undefined;
    const previous = this.data.checks[index]!;
    const next = { ...previous };
    mutate(next);
    this.data.checks[index] = next;
    try {
      this.save();
    } catch (error) {
      this.data.checks[index] = previous;
      throw error;
    }
    return { ...next };
  }
}
