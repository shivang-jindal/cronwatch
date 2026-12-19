/** Alert delivery: always log to the console, optionally POST a webhook with retries. */

export interface AlertEvent {
  state: "late" | "missed";
  checkId: string;
  checkName: string;
  schedule: string;
  expectedAt: string;
  at: string;
}

export interface AlerterOptions {
  webhookUrl?: string;
  log?: (line: string) => void;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Total delivery attempts for one alert (default 3). */
  attempts?: number;
  /** First retry delay; doubles after every failure (default 500ms). */
  baseDelayMs?: number;
  /** Per-attempt webhook timeout (default 5000ms). */
  timeoutMs?: number;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class Alerter {
  readonly webhookUrl: string | undefined;
  readonly log: (line: string) => void;
  readonly fetchImpl: typeof fetch;
  readonly sleep: (ms: number) => Promise<void>;
  readonly attempts: number;
  readonly baseDelayMs: number;
  readonly timeoutMs: number;

  constructor(options: AlerterOptions = {}) {
    this.webhookUrl = options.webhookUrl;
    this.log = options.log ?? ((line) => console.error(line));
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleep = options.sleep ?? defaultSleep;
    this.attempts = options.attempts ?? 3;
    this.baseDelayMs = options.baseDelayMs ?? 500;
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  /** Log the alert and, when configured, deliver it to the webhook. Never throws. */
  async notify(event: AlertEvent): Promise<void> {
    this.log(
      `${event.at} ${event.state.toUpperCase()} ${event.checkName} (${event.checkId}) - expected ${event.expectedAt}`,
    );
    if (!this.webhookUrl) return;
    await this.deliver(event);
  }

  private async deliver(event: AlertEvent): Promise<void> {
    const payload = JSON.stringify({
      event: event.state,
      check: { id: event.checkId, name: event.checkName, schedule: event.schedule },
      expectedAt: event.expectedAt,
      sentAt: event.at,
    });
    let lastError = "unknown error";
    for (let attempt = 1; attempt <= this.attempts; attempt++) {
      try {
        const response = await this.fetchImpl(this.webhookUrl!, {
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": "cronwatch/0.1.0" },
          body: payload,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (response.ok) return;
        lastError = `HTTP ${response.status}`;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
      if (attempt < this.attempts) {
        const delay = this.baseDelayMs * 2 ** (attempt - 1);
        this.log(`webhook attempt ${attempt}/${this.attempts} failed (${lastError}); retrying in ${delay}ms`);
        await this.sleep(delay);
      }
    }
    this.log(`webhook delivery failed after ${this.attempts} attempts: ${lastError}`);
  }
}
