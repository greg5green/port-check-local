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
write("shared.jsonl", [
  { Names: "dns-a", Networks: "x", Ports: "10.0.0.1:53->53/tcp" },
  { Names: "dns-b", Networks: "x", Ports: "0.0.0.0:53->5353/udp" },
]);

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

test("--check explains which container uses a port and exits 1", () => {
  assert.deepEqual(run("--check", "3001"), {
    status: 1,
    stdout: "Port 3001 is in use.\n  web is using it for TCP on all addresses (container port 3001).\n",
    stderr: "",
  });
});

test("--check lists every container using a port", () => {
  assert.equal(
    run("--check", "53", "shared.jsonl").stdout,
    "Port 53 is in use.\n" +
      "  dns-a is using it for TCP on 10.0.0.1 only (container port 53).\n" +
      "  dns-b is using it for UDP on all IPv4 addresses (container port 5353).\n",
  );
});

test("--check says a port is free and exits 0", () => {
  assert.deepEqual(run("--check", "8080"), {
    status: 0,
    stdout: "Port 8080 is free.\n  No container in docker-ps.jsonl publishes it.\n",
    stderr: "",
  });
});

test("--check hedges when host-network containers could hold the port", () => {
  assert.deepEqual(run("--check", "32400", "host.jsonl"), {
    status: 0,
    stdout:
      "Port 32400 looks free, but Docker can't say for certain.\n" +
      "  No container in host.jsonl publishes it.\n" +
      "  These containers use the host network, so Docker doesn't list their ports: plex\n",
    stderr: "",
  });
});

test("a missing file error says how to create it", () => {
  const r = run("--check", "80", "missing.jsonl");
  assert.equal(r.status, 2);
  assert.equal(
    r.stderr,
    "port-check: can't find missing.jsonl. Create it with: docker ps --format json > missing.jsonl\n",
  );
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
    assert.match(r.stderr, /is not a valid port\. Use a whole number from 1 to 65535\./);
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
