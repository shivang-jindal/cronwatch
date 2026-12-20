import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Alerter, type AlertEvent } from "./alerts.ts";
import { checkView, makeCheck, pendingAlert, validateCheckInput } from "./check.ts";
import { CronwatchError, UsageError } from "./errors.ts";
import { renderMetrics } from "./metrics.ts";
import { renderStatusPage } from "./page.ts";
import type { Store } from "./store.ts";

const MAX_BODY_BYTES = 64 * 1024;

class HttpError extends CronwatchError {
  readonly status: number;
  readonly allow: string[] | undefined;

  constructor(status: number, message: string, allow?: string[]) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.allow = allow;
  }
}

export interface ServerOptions {
  store: Store;
  webhookUrl?: string;
  /** Milliseconds between automatic check evaluations; 0 disables the timer. */
  tickMs?: number;
  now?: () => Date;
  log?: (line: string) => void;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  alertAttempts?: number;
  alertBaseDelayMs?: number;
  version?: string;
}

export interface CronwatchServer {
  server: Server;
  /** Evaluate every check once and deliver any owed alerts. */
  evaluate(): Promise<void>;
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = `${JSON.stringify(body, null, 2)}\n`;
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "x-content-type-options": "nosniff",
    ...headers,
  });
  res.end(payload);
}

function sendText(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(html),
    "x-content-type-options": "nosniff",
  });
  res.end(html);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, `request body is larger than ${MAX_BODY_BYTES} bytes`);
    chunks.push(buffer);
  }
  if (size === 0) throw new HttpError(400, "request body is empty - send a JSON object");
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "request body is not valid JSON");
  }
}

function decodeId(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, `malformed check id in URL: "${raw}"`);
  }
}

export function createServer(options: ServerOptions): CronwatchServer {
  const store = options.store;
  const clock = options.now ?? (() => new Date());
  const log = options.log ?? ((line: string) => console.log(line));
  const alerter = new Alerter({
    webhookUrl: options.webhookUrl,
    log,
    fetchImpl: options.fetchImpl,
    sleep: options.sleep,
    attempts: options.alertAttempts,
    baseDelayMs: options.alertBaseDelayMs,
  });

  /** Mark owed alerts as sent first, then deliver them, so a slow webhook cannot duplicate. */
  async function evaluate(): Promise<void> {
    store.load();
    const at = clock();
    const events: AlertEvent[] = [];
    for (const check of store.list()) {
      const alert = pendingAlert(check, at);
      if (!alert) continue;
      store.update(check.id, (record) => {
        record.alertKey = alert.key;
      });
      events.push({
        state: alert.state,
        checkId: check.id,
        checkName: check.name,
        schedule: check.schedule,
        expectedAt: alert.expectedAt,
        at: at.toISOString(),
      });
    }
    for (const event of events) await alerter.notify(event);
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      throw new HttpError(400, `malformed request URL: "${req.url ?? ""}"`);
    }
    const path = url.pathname;
    const now = clock();

    if (path === "/") {
      if (method !== "GET") throw new HttpError(405, `method ${method} is not allowed here (use GET)`, ["GET"]);
      // Reload so CLI changes show up without restarting the server.
      store.load();
      const origin = `http://${req.headers.host ?? "127.0.0.1:4600"}`;
      const html = renderStatusPage({
        checks: store.list().map((check) => checkView(check, now)),
        now,
        dataFile: store.file,
        origin,
      });
      return sendHtml(res, 200, html);
    }

    if (path === "/metrics") {
      if (method !== "GET") throw new HttpError(405, `method ${method} is not allowed here (use GET)`, ["GET"]);
      store.load();
      const body = renderMetrics(store.list(), now);
      res.writeHead(200, {
        "content-type": "text/plain; version=0.0.4; charset=utf-8",
        "content-length": Buffer.byteLength(body),
        "x-content-type-options": "nosniff",
      });
      res.end(body);
      return;
    }

    if (path === "/api/health") {
      if (method !== "GET") throw new HttpError(405, `method ${method} is not allowed here (use GET)`, ["GET"]);
      store.load();
      return sendJson(res, 200, {
        status: "ok",
        service: "cronwatch",
        checks: store.list().length,
        now: now.toISOString(),
        ...(options.version ? { version: options.version } : {}),
      });
    }

    if (path === "/api/checks") {
      if (method === "GET") {
        store.load();
        return sendJson(res, 200, store.list().map((check) => checkView(check, now)));
      }
      if (method === "POST") {
        const body = await readJsonBody(req);
        store.load();
        const input = validateCheckInput(body, clock());
        const check = makeCheck(input, clock());
        store.add(check);
        return sendJson(res, 201, checkView(check, clock()), { location: `/api/checks/${check.id}` });
      }
      throw new HttpError(405, `method ${method} is not allowed here (use GET or POST)`, ["GET", "POST"]);
    }

    const single = /^\/api\/checks\/([^/]+)$/.exec(path);
    if (single) {
      const id = decodeId(single[1]!);
      if (method === "GET") {
        store.load();
        const check = store.get(id);
        if (!check) throw new HttpError(404, `no check with id "${id}"`);
        return sendJson(res, 200, checkView(check, now));
      }
      if (method === "DELETE") {
        store.load();
        if (!store.remove(id)) throw new HttpError(404, `no check with id "${id}"`);
        res.writeHead(204, { "x-content-type-options": "nosniff" });
        res.end();
        return;
      }
      throw new HttpError(405, `method ${method} is not allowed here (use GET or DELETE)`, ["GET", "DELETE"]);
    }

    const ping = /^\/ping\/([^/]+)$/.exec(path);
    if (ping) {
      if (method !== "GET" && method !== "POST") {
        throw new HttpError(405, `method ${method} is not allowed here (use GET or POST)`, ["GET", "POST"]);
      }
      const id = decodeId(ping[1]!);
      store.load();
      const check = store.get(id);
      if (!check) return sendText(res, 404, `no check with id "${id}"\n`);
      const at = clock().toISOString();
      store.update(id, (record) => {
        record.lastPingAt = at;
        record.alertKey = null;
      });
      return sendText(res, 200, "OK\n");
    }

    if (path.startsWith("/api/")) return sendJson(res, 404, { error: `no route for ${method} ${path}` });
    return sendText(res, 404, `not found: ${path}\n`);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      await route(req, res);
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof HttpError) {
        if (error.allow) res.setHeader("allow", error.allow.join(", "));
        sendJson(res, error.status, { error: error.message });
        return;
      }
      if (error instanceof UsageError) {
        sendJson(res, 400, { error: error.message });
        return;
      }
      log(`request error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      sendJson(res, 500, { error: `internal error: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  const server = createHttpServer((req, res) => {
    void handle(req, res);
  });

  let timer: NodeJS.Timeout | undefined;
  let evaluating = false;
  const tickMs = options.tickMs ?? 0;
  if (tickMs > 0) {
    timer = setInterval(() => {
      if (evaluating) return;
      evaluating = true;
      evaluate()
        .catch((error) => log(`check evaluation failed: ${error instanceof Error ? error.message : String(error)}`))
        .finally(() => {
          evaluating = false;
        });
    }, tickMs);
    timer.unref();
  }

  return {
    server,
    evaluate,
    close: () =>
      new Promise<void>((resolve, reject) => {
        if (timer) clearInterval(timer);
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeIdleConnections();
      }),
  };
}
