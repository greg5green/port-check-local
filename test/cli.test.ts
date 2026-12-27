import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/cli.ts';

/** Fixture mirroring the quirks of real `docker ps --format json` output:
 *  IPv4+IPv6 pairs, published ranges, exposed-only ports, empty Ports. */
const FIXTURE = [
  // published on IPv4 + IPv6 (must be listed once), plus exposed-only 9000
  { Names: 'tautulli', Ports: '0.0.0.0:8181->8181/tcp, [::]:8181->8181/tcp, 9000/tcp' },
  // published range 3000-3001, plus exposed-only 8080
  { Names: 'openspeedtest', Ports: '0.0.0.0:3000-3001->3000-3001/tcp, [::]:3000-3001->3000-3001/tcp, 8080/tcp' },
  // exposes 3000 (must be ignored) and publishes 5000 on both stacks
  { Names: 'trek', Ports: '3000/tcp, 0.0.0.0:5000->5000/tcp, [::]:5000->5000/tcp' },
  // published range on a specific IP
  { Names: 'npm', Ports: '10.0.0.20:80-81->80-81/tcp, 10.0.0.20:443->443/tcp' },
  // exposes 80 without publishing it, while npm publishes 80
  { Names: 'whack-web', Ports: '80/tcp' },
  // host-network container: nothing published
  { Names: 'plex', Ports: '' },
]
  .map((r) => JSON.stringify(r))
  .join('\n');

interface CapturedIo {
  out(line: string): void;
  err(line: string): void;
  outLines: string[];
  errLines: string[];
}

function makeIo(): CapturedIo {
  const outLines: string[] = [];
  const errLines: string[] = [];
  return {
    // The CLI may emit multi-line chunks (the whole table at once); capture
    // them as one array element per line so assertions can index rows.
    out: (l) => outLines.push(...l.split('\n')),
    err: (l) => errLines.push(...l.split('\n')),
    outLines,
    errLines,
  };
}

async function withFixture(content: string, fn: (file: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'port-check-test-'));
  const file = join(dir, 'docker-ps.jsonl');
  await writeFile(file, content);
  try {
    await fn(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('table mode: header, sorted rows, one row per host port', async () => {
  await withFixture(FIXTURE, async (file) => {
    const io = makeIo();
    const code = await run([file], io);
    assert.equal(code, 0);
    assert.equal(io.outLines[0], 'PORT  CONTAINER');

    const rows = io.outLines.slice(1);
    const portCells = rows.map((r) => Number(r.trim().split(/\s+/)[0]));
    // Numeric sort: 80, 81, 443, 3000, 3001, 5000, 8181 — not lexicographic.
    assert.deepEqual(portCells, [80, 81, 443, 3000, 3001, 5000, 8181]);
    assert.deepEqual(portCells, [...portCells].sort((a, b) => a - b));
  });
});

test('table mode: IPv4/IPv6 duplicates are listed once', async () => {
  await withFixture(FIXTURE, async (file) => {
    const io = makeIo();
    await run([file], io);
    const rows8181 = io.outLines.filter((l) => /^\s*8181\b/.test(l));
    assert.equal(rows8181.length, 1);
    assert.ok(rows8181[0].includes('tautulli'));
  });
});

test('table mode: exposed-only ports never appear', async () => {
  await withFixture(FIXTURE, async (file) => {
    const io = makeIo();
    await run([file], io);
    const table = io.outLines.join('\n');
    // 9000 is exposed by tautulli only; 8080 only by openspeedtest (exposed);
    // 3000 is exposed by trek but published by openspeedtest, so 3000 may
    // appear — attribute it correctly instead.
    assert.ok(!table.includes('9000'));
    assert.ok(!table.includes('8080'));
    const row3000 = io.outLines.find((l) => /^\s*3000\b/.test(l));
    assert.ok(row3000?.includes('openspeedtest'));
    assert.ok(!row3000?.includes('trek'));
  });
});

test('table mode: ranges are expanded', async () => {
  await withFixture(FIXTURE, async (file) => {
    const io = makeIo();
    await run([file], io);
    const table = io.outLines.join('\n');
    assert.ok(/^\s*3000\b/m.test(table));
    assert.ok(/^\s*3001\b/m.test(table));
    assert.ok(/^\s*81\b/m.test(table)); // from npm's 80-81 range
  });
});

test('table mode: no published ports anywhere', async () => {
  await withFixture([JSON.stringify({ Names: 'plex', Ports: '' })].join('\n'), async (file) => {
    const io = makeIo();
    const code = await run([file], io);
    assert.equal(code, 0);
    assert.deepEqual(io.outLines, ['no containers publish host ports']);
  });
});

test('--check: free port exits 0', async () => {
  await withFixture(FIXTURE, async (file) => {
    const io = makeIo();
    const code = await run([file, '--check', '9999'], io);
    assert.equal(code, 0);
    assert.deepEqual(io.outLines, ['port 9999 is free']);
  });
});

test('--check: exposed-only port counts as free', async () => {
  // tautulli exposes 9000/tcp but does not publish it to the host.
  await withFixture(FIXTURE, async (file) => {
    const io = makeIo();
    const code = await run([file, '--check', '9000'], io);
    assert.equal(code, 0);
    assert.deepEqual(io.outLines, ['port 9000 is free']);
  });
});

test('--check: in-use port names the container and exits 1', async () => {
  await withFixture(FIXTURE, async (file) => {
    const io = makeIo();
    const code = await run([file, '--check', '8181'], io);
    assert.equal(code, 1);
    assert.equal(io.outLines[0], 'port 8181 is used by tautulli');
    assert.equal(io.outLines.length, 2); // header + one deduplicated binding
    assert.ok(io.outLines[1].includes('tautulli: 0.0.0.0:8181->8181/tcp'));
  });
});

test('--check: range-expanded ports resolve to the publishing container', async () => {
  await withFixture(FIXTURE, async (file) => {
    for (const port of ['3000', '3001']) {
      const io = makeIo();
      const code = await run([file, '--check', port], io);
      assert.equal(code, 1, `port ${port}`);
      assert.equal(io.outLines[0], `port ${port} is used by openspeedtest`);
    }
  });
});

test('--check: a port published by one container and exposed by another', async () => {
  // npm publishes 80-81 on 10.0.0.20; whack-web only exposes 80/tcp.
  await withFixture(FIXTURE, async (file) => {
    const io = makeIo();
    const code = await run([file, '--check', '80'], io);
    assert.equal(code, 1);
    assert.equal(io.outLines[0], 'port 80 is used by npm');
  });
});

test('--check: --check may come before the file argument', async () => {
  await withFixture(FIXTURE, async (file) => {
    const io = makeIo();
    const code = await run(['--check', '443', file], io);
    assert.equal(code, 1);
    assert.equal(io.outLines[0], 'port 443 is used by npm');
  });
});

test('--check: invalid port values exit 2', async () => {
  await withFixture(FIXTURE, async (file) => {
    for (const bad of ['abc', '0', '65536', '-1', '80.5', '']) {
      const io = makeIo();
      const code = await run([file, '--check', bad], io);
      assert.equal(code, 2, `--check ${JSON.stringify(bad)}`);
      assert.ok(io.errLines.some((l) => l.includes('invalid port')), `no error for ${bad}`);
    }
  });
});

test('--check without a value exits 2', async () => {
  await withFixture(FIXTURE, async (file) => {
    const io = makeIo();
    const code = await run([file, '--check'], io);
    assert.equal(code, 2);
    assert.ok(io.errLines.some((l) => l.includes('--check requires a port')));
  });
});

test('--help exits 0 and prints usage', async () => {
  const io = makeIo();
  const code = await run(['--help'], io);
  assert.equal(code, 0);
  assert.ok(io.outLines.join('\n').includes('Usage: port-check'));
});

test('missing file exits 2 with a clear error', async () => {
  const io = makeIo();
  const code = await run(['/nonexistent/docker-ps.jsonl'], io);
  assert.equal(code, 2);
  assert.ok(io.errLines.some((l) => l.includes('cannot read /nonexistent/docker-ps.jsonl')));
});

test('malformed JSON line exits 2 and reports the line number', async () => {
  await withFixture('{"Names":"a","Ports":""}\n{oops\n', async (file) => {
    const io = makeIo();
    const code = await run([file], io);
    assert.equal(code, 2);
    assert.ok(io.errLines.some((l) => l.includes('line 2')));
  });
});

test('unknown option and extra arguments exit 2', async () => {
  await withFixture(FIXTURE, async (file) => {
    const io1 = makeIo();
    assert.equal(await run(['--bogus', file], io1), 2);
    assert.ok(io1.errLines.some((l) => l.includes('unknown option')));

    const io2 = makeIo();
    assert.equal(await run([file, 'extra.jsonl'], io2), 2);
    assert.ok(io2.errLines.some((l) => l.includes('unexpected argument')));
  });
});

test('defaults to docker-ps.jsonl in the current directory', async () => {
  const prev = process.cwd();
  const dir = await mkdtemp(join(tmpdir(), 'port-check-cwd-'));
  await writeFile(join(dir, 'docker-ps.jsonl'), FIXTURE);
  try {
    process.chdir(dir);
    const io = makeIo();
    const code = await run([], io);
    assert.equal(code, 0);
    assert.ok(io.outLines.some((l) => /^\s*8181\b/.test(l)));
  } finally {
    process.chdir(prev);
    await rm(dir, { recursive: true, force: true });
  }
});