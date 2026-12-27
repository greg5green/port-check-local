#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { describeAddresses, formatTable, getBindings, parseContainers, type Binding } from "./ports.ts";

const USAGE = `Usage: port-check [--check <port>] [file]

Lists the host ports published by the containers in a
\`docker ps --format json\` dump (default: docker-ps.jsonl).

  --check <port>  say whether a port is free or which container uses it
  -h, --help      show this help

Exit codes: 0 ok / port free, 1 port in use, 2 error`;

function parsePort(value: string): number {
  const port = Number(value);
  if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
    throw new Error(`"${value}" is not a valid port. Use a whole number from 1 to 65535.`);
  }
  return port;
}

function readDump(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new Error(`can't find ${file}. Create it with: docker ps --format json > ${file}`);
  }
}

function describeCheck(port: number, users: Binding[], hostNetwork: string[], file: string): string {
  if (users.length > 0) {
    return [
      `Port ${port} is in use.`,
      ...users.map((b) =>
        `  ${b.container} is using it for ${b.protocol.toUpperCase()} on ${describeAddresses(b.addresses)} (container port ${b.containerPort}).`),
    ].join("\n");
  }
  const unpublished = `  No container in ${file} publishes it.`;
  if (hostNetwork.length === 0) return `Port ${port} is free.\n${unpublished}`;
  return [
    `Port ${port} looks free, but Docker can't say for certain.`,
    unpublished,
    `  These containers use the host network, so Docker doesn't list their ports: ${hostNetwork.join(", ")}`,
  ].join("\n");
}

function main(): number {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      check: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (positionals.length > 1) throw new Error("expected at most one file");
  const port = values.check === undefined ? undefined : parsePort(values.check);

  const file = positionals[0] ?? "docker-ps.jsonl";
  const containers = parseContainers(readDump(file));
  const bindings = getBindings(containers);
  // Docker reports no ports for these, so they may hold ports we can't see.
  const hostNetwork = containers.filter((c) => c.networks.includes("host")).map((c) => c.name);

  if (port !== undefined) {
    const users = bindings.filter((b) => b.port === port);
    console.log(describeCheck(port, users, hostNetwork, file));
    return users.length > 0 ? 1 : 0;
  }

  console.log(bindings.length > 0 ? formatTable(bindings) : "No published ports.");
  if (hostNetwork.length > 0) {
    console.error(`Note: containers on the host network may use ports not shown here: ${hostNetwork.join(", ")}`);
  }
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`port-check: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 2;
}
