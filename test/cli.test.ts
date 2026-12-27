import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dirname, "../src/cli.ts");
const dir = mkdtempSync(join(tmpdir(), "port-check-"));
after(() => rmSync(dir, { recursive: true }));

const web = { Names: "web", Networks: "web_default", Ports: "0.0.0.0:3000-3001->3000-3001/tcp, [::]:3000-3001->3000-3001/tcp, 8080/tcp" };
const plex = { Names: "plex", Networks: "host", Ports: "" };
const write = (name: string, records: object[]) =>
  writeFileSync(join(dir, name), records.map((r) => JSON.stringify(r)).join("\n"));
write("docker-ps.jsonl", [web]);
write("host.jsonl", [web, plex]);
write("empty.jsonl", []);

function run(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: "utf8" });
  return { status, stdout, stderr };
}

test("prints the table from ./docker-ps.jsonl by default", () => {
  const r = run();
  assert.equal(r.status, 0);
  assert.equal(r.stderr, "");
  assert.deepEqual(r.stdout.trim().split("\n").map((l) => l.split(/\s+/)[0]), ["PORT", "3000/tcp", "3001/tcp"]);
});

test("--check names the container using a port and exits 1", () => {
  assert.deepEqual(run("--check", "3001"), {
    status: 1, stdout: "Port 3001/tcp is used by web (0.0.0.0, [::])\n", stderr: "",
  });
});

test("--check reports a free port and exits 0", () => {
  assert.deepEqual(run("--check", "8080"), { status: 0, stdout: "Port 8080 is free\n", stderr: "" });
});

test("--check on a free port warns about host-network containers", () => {
  const r = run("--check", "32400", "host.jsonl");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "Port 32400 is free\n");
  assert.match(r.stderr, /host network.*plex/);
});

test("the table warns about host-network containers", () => {
  assert.match(run("host.jsonl").stderr, /host network.*plex/);
});

test("says so when nothing is published", () => {
  assert.equal(run("empty.jsonl").stdout, "No published ports.\n");
});

test("rejects invalid ports with exit 2", () => {
  for (const port of ["0", "65536", "abc", "80.5", "1e3", ""]) {
    const r = run(`--check=${port}`);
    assert.equal(r.status, 2, port);
    assert.match(r.stderr, /invalid port/i);
  }
});

test("reports usage and file errors with exit 2 and no stack trace", () => {
  for (const args of [["--check"], ["--nope"], ["missing.jsonl"], ["a", "b"]]) {
    const r = run(...args);
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, /^port-check: /);
    assert.doesNotMatch(r.stderr, /\n\s+at /);
  }
});

test("--help prints usage", () => {
  const r = run("--help");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Usage:/);
});
