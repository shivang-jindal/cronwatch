/** Base error for expected cronwatch failures. Exit code 1 by default. */
export class CronwatchError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 1) {
    super(message);
    this.name = "CronwatchError";
    this.exitCode = exitCode;
  }
}

/** Bad command line usage. Exit code 2. */
export class UsageError extends CronwatchError {
  constructor(message: string) {
    super(message, 2);
    this.name = "UsageError";
  }
}
