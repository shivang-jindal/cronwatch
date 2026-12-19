import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(projectRoot, "src", "cli.ts");

function run(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    cwd: projectRoot,
    env: { ...process.env, ...env },
  });
}

test("--help exits 0 and documents the commands", () => {
  const result = run(["--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /cronwatch serve/);
  assert.match(result.stdout, /cronwatch next/);
});

test("no arguments is a usage error", () => {
  const result = run([]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage:/);
});

test("--version prints the package version", () => {
  const result = run(["--version"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^cronwatch \d+\.\d+\.\d+/);
});

test("next explains an expression and prints runs", () => {
  const result = run(["next", "0 3 * * *"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /At 03:00, every day\./);
  assert.match(result.stdout, /next 5 runs/);
});

test("next rejects a malformed expression with exit 2", () => {
  const result = run(["next", "not a cron"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /invalid cron/);
});

test("add validates --base-url before writing a check", () => {
  const dir = mkdtempSync(join(tmpdir(), "cronwatch-cli-"));
  try {
    const env = { CRONWATCH_HOME: dir };
    const add = run(["add", "bad url", "--schedule", "* * * * *", "--base-url", "not a url"], env);
    assert.equal(add.status, 2);
    assert.match(add.stderr, /base-url/);
    const list = run(["list", "--json"], env);
    assert.deepEqual(JSON.parse(list.stdout), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("next --json prints structured runs", () => {
  const result = run(["next", "0 3 * * *", "--count", "3", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(result.stdout) as {
    expression: string;
    summary: string;
    fields: Array<{ label: string }>;
    timeZone: string;
    runs: Array<{ local: string; iso: string }>;
  };
  assert.equal(body.expression, "0 3 * * *");
  assert.match(body.summary, /03:00/);
  assert.equal(body.fields.length, 5);
  assert.equal(typeof body.timeZone, "string");
  assert.equal(body.runs.length, 3);
  assert.ok(body.runs.every((entry) => !Number.isNaN(Date.parse(entry.iso))));
});

test("list --state filters the output and rejects unknown states", () => {
  const dir = mkdtempSync(join(tmpdir(), "cronwatch-cli-"));
  try {
    const env = { CRONWATCH_HOME: dir };
    assert.equal(run(["add", "backup", "--schedule", "* * * * *"], env).status, 0);

    const matching = run(["list", "--state", "new", "--json"], env);
    assert.equal(matching.status, 0, matching.stderr);
    assert.equal((JSON.parse(matching.stdout) as unknown[]).length, 1);

    const none = run(["list", "--state", "missed", "--json"], env);
    assert.equal(none.status, 0, none.stderr);
    assert.deepEqual(JSON.parse(none.stdout), []);

    const bad = run(["list", "--state", "sleeping"], env);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /state/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("add, list --json and remove work together on a temp data dir", () => {
  const dir = mkdtempSync(join(tmpdir(), "cronwatch-cli-"));
  try {
    const env = { CRONWATCH_HOME: dir };
    const add = run(["add", "nightly backup", "--schedule", "0 3 * * *", "--grace", "15m"], env);
    assert.equal(add.status, 0, add.stderr);
    assert.match(add.stdout, /created check "nightly backup"/);
    assert.match(add.stdout, /\/ping\//);

    const list = run(["list", "--json"], env);
    assert.equal(list.status, 0, list.stderr);
    const checks = JSON.parse(list.stdout) as Array<{ id: string; graceSeconds: number; state: string }>;
    assert.equal(checks.length, 1);
    assert.equal(checks[0]!.graceSeconds, 900);
    assert.equal(checks[0]!.state, "new");

    const dryRun = run(["remove", checks[0]!.id], env);
    assert.equal(dryRun.status, 0);
    assert.match(dryRun.stdout, /would remove/);

    const removed = run(["remove", checks[0]!.id, "--yes"], env);
    assert.equal(removed.status, 0);
    assert.match(removed.stdout, /removed check/);

    const empty = run(["list", "--json"], env);
    assert.deepEqual(JSON.parse(empty.stdout), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
