import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPortIndex,
  containerName,
  formatBinding,
  formatTable,
  parseJsonl,
  parsePortEntry,
  parsePortsField,
  sortedUsages,
  usagesForPort,
} from '../src/ports.ts';

test('parsePortEntry: published IPv4 mapping', () => {
  assert.deepEqual(parsePortEntry('0.0.0.0:8181->8181/tcp', 'tautulli'), [
    { container: 'tautulli', hostIP: '0.0.0.0', hostPort: 8181, containerPort: 8181, protocol: 'tcp' },
  ]);
});

test('parsePortEntry: published IPv6 mapping', () => {
  assert.deepEqual(parsePortEntry('[::]:8181->8181/tcp', 'tautulli'), [
    { container: 'tautulli', hostIP: '::', hostPort: 8181, containerPort: 8181, protocol: 'tcp' },
  ]);
});

test('parsePortEntry: legacy ::: IPv6 wildcard form', () => {
  assert.deepEqual(parsePortEntry(':::8080->80/tcp', 'web'), [
    { container: 'web', hostIP: '::', hostPort: 8080, containerPort: 80, protocol: 'tcp' },
  ]);
});

test('parsePortEntry: published without an IP prefix', () => {
  assert.deepEqual(parsePortEntry('8080->80/tcp', 'web'), [
    { container: 'web', hostIP: '', hostPort: 8080, containerPort: 80, protocol: 'tcp' },
  ]);
});

test('parsePortEntry: expands host port ranges', () => {
  const bindings = parsePortEntry('0.0.0.0:3000-3001->3000-3001/tcp', 'openspeedtest');
  assert.deepEqual(bindings.map((b) => b.hostPort), [3000, 3001]);
  assert.deepEqual(bindings.map((b) => b.containerPort), [3000, 3001]);
});

test('parsePortEntry: expands a range bound to a specific IP', () => {
  const bindings = parsePortEntry('10.0.0.20:80-81->80-81/tcp', 'npm');
  assert.deepEqual(bindings.map((b) => b.hostPort), [80, 81]);
  assert.ok(bindings.every((b) => b.hostIP === '10.0.0.20'));
});

test('parsePortEntry: single container port applies across a host range', () => {
  const bindings = parsePortEntry('0.0.0.0:3000-3002->3000/tcp', 'app');
  assert.deepEqual(bindings.map((b) => b.hostPort), [3000, 3001, 3002]);
  assert.deepEqual(bindings.map((b) => b.containerPort), [3000, 3000, 3000]);
});

test('parsePortEntry: udp mapping', () => {
  assert.deepEqual(parsePortEntry('0.0.0.0:53->53/udp', 'dns'), [
    { container: 'dns', hostIP: '0.0.0.0', hostPort: 53, containerPort: 53, protocol: 'udp' },
  ]);
});

test('parsePortEntry: exposed-but-not-published entries are ignored', () => {
  assert.deepEqual(parsePortEntry('9000/tcp', 'httpconfig'), []);
  assert.deepEqual(parsePortEntry('80/tcp', 'web'), []);
  assert.deepEqual(parsePortEntry('3000-3001/tcp', 'app'), []);
});

test('parsePortEntry: malformed entries are ignored, not thrown', () => {
  assert.deepEqual(parsePortEntry('', 'c'), []);
  assert.deepEqual(parsePortEntry('   ', 'c'), []);
  assert.deepEqual(parsePortEntry('not-a-port->nope', 'c'), []);
  assert.deepEqual(parsePortEntry('0.0.0.0:->/tcp', 'c'), []);
  assert.deepEqual(parsePortEntry('0.0.0.0:99999->80/tcp', 'c'), []);
});

test('parsePortsField: mixed published and exposed entries', () => {
  // Mirrors the trek container: exposed 3000 (ignored) + published 5000 on
  // IPv4 and IPv6.
  const bindings = parsePortsField(
    '3000/tcp, 0.0.0.0:5000->5000/tcp, [::]:5000->5000/tcp, 8080/tcp',
    'trek',
  );
  assert.deepEqual(
    bindings.map((b) => [b.hostPort, b.containerPort]),
    [
      [5000, 5000],
      [5000, 5000],
    ],
  );
});

test('buildPortIndex: collapses IPv4/IPv6 duplicates of the same mapping', () => {
  const records = parseJsonl(
    JSON.stringify({
      Names: 'tautulli',
      Ports: '0.0.0.0:8181->8181/tcp, [::]:8181->8181/tcp',
    }),
  );
  const usages = sortedUsages(buildPortIndex(records));
  assert.equal(usages.length, 1);
  assert.equal(usages[0].port, 8181);
  assert.equal(usages[0].protocol, 'tcp');
  assert.equal(usages[0].bindings.length, 1);
  assert.equal(usages[0].bindings[0].container, 'tautulli');
});

test('buildPortIndex: ignores containers with no published ports', () => {
  const records = parseJsonl(
    [
      JSON.stringify({ Names: 'httpconfig', Ports: '9000/tcp' }),
      JSON.stringify({ Names: 'plex', Ports: '' }),
      JSON.stringify({ Names: 'cloudflared' }), // Ports field absent
    ].join('\n'),
  );
  assert.equal(buildPortIndex(records).size, 0);
});

test('buildPortIndex: expands ranges into separate port usages', () => {
  const records = parseJsonl(
    JSON.stringify({
      Names: 'openspeedtest',
      Ports: '0.0.0.0:3000-3001->3000-3001/tcp, [::]:3000-3001->3000-3001/tcp, 8080/tcp',
    }),
  );
  const ports = sortedUsages(buildPortIndex(records)).map((u) => u.port);
  assert.deepEqual(ports, [3000, 3001]);
});

test('buildPortIndex: two containers on the same host port both appear', () => {
  const records = parseJsonl(
    [
      JSON.stringify({ Names: 'a', Ports: '127.0.0.1:8080->80/tcp' }),
      JSON.stringify({ Names: 'b', Ports: '0.0.0.0:8080->8080/tcp, [::]:8080->8080/tcp' }),
    ].join('\n'),
  );
  const usages = sortedUsages(buildPortIndex(records));
  assert.equal(usages.length, 1);
  assert.deepEqual(usages[0].bindings.map((b) => b.container), ['a', 'b']);
});

test('buildPortIndex: tcp and udp on the same port are distinct usages', () => {
  const records = parseJsonl(
    [
      JSON.stringify({ Names: 'dns', Ports: '0.0.0.0:53->53/udp, 0.0.0.0:53->53/tcp' }),
    ].join('\n'),
  );
  const usages = sortedUsages(buildPortIndex(records));
  assert.deepEqual(usages.map((u) => u.protocol), ['tcp', 'udp']);
  assert.deepEqual(usagesForPort(buildPortIndex(records), 53).length, 2);
});

test('sortedUsages: sorts port numbers numerically, not lexicographically', () => {
  const records = parseJsonl(
    [2, 10, 100, 9].map((p) => JSON.stringify({ Names: `c${p}`, Ports: `0.0.0.0:${p}->${p}/tcp` })).join('\n'),
  );
  assert.deepEqual(sortedUsages(buildPortIndex(records)).map((u) => u.port), [2, 9, 10, 100]);
});

test('usagesForPort: empty for a port nobody publishes', () => {
  const records = parseJsonl(JSON.stringify({ Names: 'a', Ports: '0.0.0.0:8080->8080/tcp' }));
  assert.deepEqual(usagesForPort(buildPortIndex(records), 9999), []);
});

test('parseJsonl: skips blank lines', () => {
  const records = parseJsonl('\n{"Names":"a","Ports":""}\n\n{"Names":"b","Ports":""}\n');
  assert.equal(records.length, 2);
});

test('parseJsonl: throws with the 1-based line number on bad JSON', () => {
  assert.throws(() => parseJsonl('{"Names":"a"}\nnot json\n'), /line 2: invalid JSON/);
});

test('parseJsonl: throws on a JSON line that is not an object', () => {
  assert.throws(() => parseJsonl('{"Names":"a"}\n[1,2]\n'), /line 2: expected a JSON object/);
});

test('containerName: first of comma-separated names', () => {
  assert.equal(containerName({ Names: 'web,web-alias', ID: 'deadbeef' }), 'web');
});

test('containerName: falls back to the short ID, then "unknown"', () => {
  assert.equal(containerName({ Names: '', ID: 'deadbeefcafe1234' }), 'deadbeefcafe');
  assert.equal(containerName({}), 'unknown');
});

test('formatTable: header and aligned, sorted rows', () => {
  const records = parseJsonl(
    [
      JSON.stringify({ Names: 'sabnzbd', Ports: '0.0.0.0:8080->8080/tcp, [::]:8080->8080/tcp' }),
      JSON.stringify({ Names: 'npm', Ports: '10.0.0.20:80-81->80-81/tcp' }),
    ].join('\n'),
  );
  const table = formatTable(sortedUsages(buildPortIndex(records)));
  const lines = table.split('\n');
  assert.equal(lines[0], 'PORT  CONTAINER');
  assert.deepEqual(lines.slice(1).map((l) => l.trim().split(/\s+/)[0]), ['80', '81', '8080']);
  assert.ok(lines[1].includes('npm'));
});

test('formatTable: joins multiple containers on one port', () => {
  const records = parseJsonl(
    [
      JSON.stringify({ Names: 'a', Ports: '127.0.0.1:8080->80/tcp' }),
      JSON.stringify({ Names: 'b', Ports: '0.0.0.0:8080->8080/tcp' }),
    ].join('\n'),
  );
  const table = formatTable(sortedUsages(buildPortIndex(records)));
  assert.ok(table.includes('8080'));
  assert.ok(table.includes('a, b'));
});

test('formatBinding: brackets IPv6 hosts, omits empty IP', () => {
  assert.equal(
    formatBinding({ container: 'x', hostIP: '::', hostPort: 443, containerPort: 443, protocol: 'tcp' }),
    'x: [::]:443->443/tcp',
  );
  assert.equal(
    formatBinding({ container: 'x', hostIP: '', hostPort: 443, containerPort: 80, protocol: 'tcp' }),
    'x: 443->80/tcp',
  );
});