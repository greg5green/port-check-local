import { test } from "node:test";
import assert from "node:assert/strict";
import { describeAddresses, formatTable, getBindings, parseContainers } from "../src/ports.ts";

const bindings = (ports: string, name = "app") =>
  getBindings([{ name, networks: [], ports }]);

test("parses JSON lines, skipping blank lines", () => {
  const input = '{"Names":"a","Networks":"x,y","Ports":"80/tcp"}\r\n\n{"Names":"b","Networks":"host","Ports":""}\n';
  assert.deepEqual(parseContainers(input), [
    { name: "a", networks: ["x", "y"], ports: "80/tcp" },
    { name: "b", networks: ["host"], ports: "" },
  ]);
});

test("reports the line number of invalid JSON", () => {
  assert.throws(() => parseContainers('{"Names":"a","Ports":""}\nnope'), /line 2/i);
});

test("rejects JSON that is not a docker ps record", () => {
  assert.throws(() => parseContainers('{"foo":1}'), /line 1/i);
  assert.throws(() => parseContainers("null"), /line 1/i);
});

test("merges IPv4 and IPv6 mappings", () => {
  assert.deepEqual(bindings("0.0.0.0:2431->80/tcp, [::]:2431->80/tcp"), [
    { port: 2431, protocol: "tcp", container: "app", containerPort: 80, addresses: ["0.0.0.0", "[::]"] },
  ]);
});

test("merges the unbracketed IPv6 form printed by older Docker versions", () => {
  assert.deepEqual(bindings("0.0.0.0:80->80/tcp, :::80->80/tcp").map((b) => b.addresses), [["0.0.0.0", "::"]]);
});

test("expands ranges, pairing host and container ports", () => {
  assert.deepEqual(
    bindings("0.0.0.0:3000-3002->4000-4002/tcp, [::]:3000-3002->4000-4002/tcp").map((b) => [b.port, b.containerPort]),
    [[3000, 4000], [3001, 4001], [3002, 4002]],
  );
});

test("ignores exposed but unpublished ports", () => {
  assert.deepEqual(bindings("3000/tcp, 0.0.0.0:5000->5000/tcp, 8080-8081/tcp").map((b) => b.port), [5000]);
  assert.deepEqual(bindings(""), []);
});

test("keeps tcp and udp separate", () => {
  assert.deepEqual(bindings("0.0.0.0:53->53/udp, 0.0.0.0:53->53/tcp").map((b) => b.protocol), ["tcp", "udp"]);
});

test("keeps containers sharing a port on different addresses", () => {
  const result = getBindings([
    { name: "b", networks: [], ports: "10.0.0.2:80->80/tcp" },
    { name: "a", networks: [], ports: "10.0.0.1:80->80/tcp" },
  ]);
  assert.deepEqual(result.map((b) => b.container), ["a", "b"]);
});

test("sorts ports numerically across containers", () => {
  const result = getBindings([
    { name: "a", networks: [], ports: "0.0.0.0:10000->1/tcp" },
    { name: "b", networks: [], ports: "0.0.0.0:9000->1/tcp, 0.0.0.0:80->1/tcp" },
  ]);
  assert.deepEqual(result.map((b) => b.port), [80, 9000, 10000]);
});

test("rejects a published mapping it cannot understand", () => {
  assert.throws(() => bindings("0.0.0.0:what->80/tcp"), /app.*what/);
  assert.throws(() => bindings("0.0.0.0:1-3->1-2/tcp"), /app/);
});

test("formats an aligned table", () => {
  assert.equal(
    formatTable(bindings("0.0.0.0:80->8080/tcp, 10.0.0.20:19850->1/udp", "web")),
    [
      "PORT       CONTAINER  CONTAINER PORT  ADDRESS",
      "80/tcp     web        8080            0.0.0.0",
      "19850/udp  web        1               10.0.0.20",
    ].join("\n"),
  );
});

test("describes addresses in plain words", () => {
  assert.equal(describeAddresses(["0.0.0.0", "[::]"]), "all addresses");
  assert.equal(describeAddresses(["0.0.0.0", "::"]), "all addresses");
  assert.equal(describeAddresses([""]), "all addresses");
  assert.equal(describeAddresses(["0.0.0.0"]), "all IPv4 addresses");
  assert.equal(describeAddresses(["[::]"]), "all IPv6 addresses");
  assert.equal(describeAddresses(["127.0.0.1", "10.0.0.20"]), "127.0.0.1 and 10.0.0.20 only");
});
