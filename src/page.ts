import type { CheckView } from "./check.ts";
import { formatDuration, formatLocal, formatRelative } from "./time.ts";

export interface StatusPageOptions {
  checks: CheckView[];
  now: Date;
  dataFile: string;
  /** Base URL shown in copy-paste examples, e.g. http://127.0.0.1:4600. */
  origin: string;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case '"': return "&quot;";
      default: return "&#39;";
    }
  });
}

const STYLES = `
:root {
  color-scheme: light dark;
  --bg: #f6f7f9;
  --panel: #ffffff;
  --border: #e3e6ea;
  --fg: #1b1f24;
  --muted: #67707b;
  --accent: #2563eb;
  --code-bg: #f1f3f5;
  --up: #15803d; --up-bg: #dcfce7;
  --late: #b45309; --late-bg: #fef3c7;
  --missed: #b91c1c; --missed-bg: #fee2e2;
  --new: #475569; --new-bg: #e2e8f0;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #0f1216;
    --panel: #161b22;
    --border: #2a313a;
    --fg: #e6edf3;
    --muted: #8b949e;
    --accent: #58a6ff;
    --code-bg: #1f242b;
    --up: #4ade80; --up-bg: #12301f;
    --late: #fbbf24; --late-bg: #3a2a08;
    --missed: #f87171; --missed-bg: #3d1414;
    --new: #94a3b8; --new-bg: #1f2937;
  }
}
:root[data-theme="dark"] {
  --bg: #0f1216;
  --panel: #161b22;
  --border: #2a313a;
  --fg: #e6edf3;
  --muted: #8b949e;
  --accent: #58a6ff;
  --code-bg: #1f242b;
  --up: #4ade80; --up-bg: #12301f;
  --late: #fbbf24; --late-bg: #3a2a08;
  --missed: #f87171; --missed-bg: #3d1414;
  --new: #94a3b8; --new-bg: #1f2937;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 2rem 1.25rem 3rem;
  background: var(--bg);
  color: var(--fg);
  font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
}
main, header, footer { max-width: 1040px; margin: 0 auto; }
header { display: flex; align-items: baseline; gap: 1rem; flex-wrap: wrap; margin-bottom: 1.5rem; }
h1 { font-size: 1.45rem; margin: 0; letter-spacing: -0.02em; }
h1 span { color: var(--muted); font-weight: 400; }
.summary { color: var(--muted); font-size: 0.92rem; }
.summary .badge { margin-right: 0.3rem; }
#theme {
  margin-left: auto;
  background: var(--panel);
  color: var(--fg);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0.35rem 0.7rem;
  font: inherit;
  font-size: 0.85rem;
  cursor: pointer;
}
#theme:hover { border-color: var(--accent); }
.panel {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
}
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 0.7rem 0.9rem; border-bottom: 1px solid var(--border); vertical-align: top; }
th { font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); font-weight: 600; }
tbody tr:last-child td { border-bottom: 0; }
tbody tr:hover { background: color-mix(in srgb, var(--accent) 5%, transparent); }
.name { font-weight: 600; }
.id { font-size: 0.75rem; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
code { background: var(--code-bg); border-radius: 4px; padding: 0.1rem 0.3rem; font-size: 0.86em; }
.detail { display: block; color: var(--muted); font-size: 0.78rem; }
.detail.overdue { color: var(--missed); font-weight: 600; }
.muted { color: var(--muted); }
.badge {
  display: inline-block;
  padding: 0.1rem 0.5rem;
  border-radius: 999px;
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.badge.up { color: var(--up); background: var(--up-bg); }
.badge.late { color: var(--late); background: var(--late-bg); }
.badge.missed { color: var(--missed); background: var(--missed-bg); }
.badge.new { color: var(--new); background: var(--new-bg); }
.empty { padding: 2.5rem 1.5rem; text-align: center; }
.empty h2 { margin: 0 0 0.5rem; font-size: 1.1rem; }
.empty p { color: var(--muted); margin: 0.9rem 0 0.4rem; }
.empty pre {
  text-align: left;
  display: inline-block;
  max-width: 100%;
  overflow-x: auto;
  background: var(--code-bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.8rem 1rem;
  margin: 0.2rem 0;
  font-size: 0.83rem;
}
.empty pre code { background: none; padding: 0; }
footer { margin-top: 1.25rem; color: var(--muted); font-size: 0.8rem; display: flex; flex-wrap: wrap; gap: 0.4rem 1.2rem; }
footer a { color: var(--accent); text-decoration: none; }
footer a:hover { text-decoration: underline; }
@media (max-width: 720px) {
  th:nth-child(4), td:nth-child(4), th:nth-child(5), td:nth-child(5) { display: none; }
  body { padding: 1.25rem 0.75rem 2rem; }
}
`;

function summaryText(counts: Record<string, number>, total: number): string {
  if (total === 0) return "no checks";
  const parts: string[] = [];
  for (const state of ["up", "late", "missed", "new"] as const) {
    if (counts[state]) parts.push(`${counts[state]} ${state}`);
  }
  return `${total} check${total === 1 ? "" : "s"} - ${parts.join(" - ")}`;
}

function expectedCell(check: CheckView, now: Date): string {
  if (!check.expectedAt) return `<span class="muted">-</span>`;
  const expected = new Date(check.expectedAt);
  let detail: string;
  if (check.state === "missed" && check.deadlineAt) {
    const overdueSeconds = Math.max(0, Math.floor((now.getTime() - new Date(check.deadlineAt).getTime()) / 1000));
    detail = `<span class="detail overdue">overdue by ${escapeHtml(formatDuration(overdueSeconds))}</span>`;
  } else if (check.state === "late" && check.deadlineAt) {
    detail = `<span class="detail">grace ends ${escapeHtml(formatRelative(now, new Date(check.deadlineAt)))}</span>`;
  } else {
    detail = `<span class="detail">${escapeHtml(formatRelative(now, expected))}</span>`;
  }
  return `<div>${escapeHtml(formatLocal(expected))}</div>${detail}`;
}

function renderRows(checks: CheckView[], now: Date): string {
  return checks
    .map((check) => {
      const lastPing = check.lastPingAt
        ? `<span title="${escapeHtml(check.lastPingAt)}">${escapeHtml(formatRelative(new Date(check.lastPingAt), now))}</span>`
        : `<span class="muted">never</span>`;
      return `<tr>
      <td><span class="badge ${check.state}">${check.state}</span></td>
      <td><div class="name">${escapeHtml(check.name)}</div><div class="id">${escapeHtml(check.id)}</div></td>
      <td><code>${escapeHtml(check.schedule)}</code></td>
      <td>${escapeHtml(formatDuration(check.graceSeconds))}</td>
      <td>${lastPing}</td>
      <td>${expectedCell(check, now)}</td>
    </tr>`;
    })
    .join("\n");
}

function renderEmpty(origin: string): string {
  return `<section class="empty panel">
    <h2>No checks yet</h2>
    <p>Register one from a terminal:</p>
    <pre><code>cronwatch add "nightly backup" --schedule "0 3 * * *" --grace 15m</code></pre>
    <p>or over the API:</p>
    <pre><code>curl -X POST ${escapeHtml(origin)}/api/checks \\
  -H "content-type: application/json" \\
  -d '{"name": "nightly backup", "schedule": "0 3 * * *", "grace": "15m"}'</code></pre>
  </section>`;
}

export function renderStatusPage(options: StatusPageOptions): string {
  const { checks, now, dataFile, origin } = options;
  const counts = { new: 0, up: 0, late: 0, missed: 0 };
  for (const check of checks) counts[check.state]++;

  const summary = summaryText(counts, checks.length);
  const table = checks.length
    ? `<div class="panel"><table>
  <thead><tr><th>State</th><th>Check</th><th>Schedule</th><th>Grace</th><th>Last ping</th><th>Expected</th></tr></thead>
  <tbody>
${renderRows(checks, now)}
  </tbody>
</table></div>`
    : renderEmpty(origin);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="60">
<title>cronwatch status</title>
<style>${STYLES}</style>
</head>
<body>
<header>
  <h1>cronwatch <span>heartbeat monitor</span></h1>
  <div class="summary">${escapeHtml(summary)}</div>
  <button id="theme" type="button">theme</button>
</header>
<main>
${table}
</main>
<footer>
  <span>server time: ${escapeHtml(formatLocal(now))}</span>
  <span>data: ${escapeHtml(dataFile)}</span>
  <a href="/api/checks">/api/checks</a>
  <a href="/api/health">/api/health</a>
</footer>
<script>
(() => {
  const root = document.documentElement;
  const saved = localStorage.getItem("cronwatch-theme");
  if (saved) root.dataset.theme = saved;
  document.getElementById("theme").addEventListener("click", () => {
    const current = root.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const next = current === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    localStorage.setItem("cronwatch-theme", next);
  });
})();
</script>
</body>
</html>
`;
}
