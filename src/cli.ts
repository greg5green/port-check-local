#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { formatTable, getBindings, parseContainers } from "./ports.ts";

const USAGE = `Usage: port-check [--check <port>] [file]

Lists the host ports published by the containers in a
\`docker ps --format json\` dump (default: docker-ps.jsonl).

  --check <port>  say whether a port is free or which container uses it
  -h, --help      show this help

Exit codes: 0 ok / port free, 1 port in use, 2 error`;

function parsePort(value: string): number {
  const port = Number(value);
  if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
    throw new Error(`invalid port "${value}" (expected 1-65535)`);
  }
  return port;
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

  const containers = parseContainers(readFileSync(positionals[0] ?? "docker-ps.jsonl", "utf8"));
  const bindings = getBindings(containers);

  if (port !== undefined) {
    const users = bindings.filter((b) => b.port === port);
    for (const b of users) {
      console.log(`Port ${b.port}/${b.protocol} is used by ${b.container} (${b.addresses.join(", ")})`);
    }
    if (users.length > 0) return 1;
    console.log(`Port ${port} is free`);
  } else {
    console.log(bindings.length > 0 ? formatTable(bindings) : "No published ports.");
  }

  // Docker reports no ports for these, so they may hold ports we can't see.
  const hostNetwork = containers.filter((c) => c.networks.includes("host")).map((c) => c.name);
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
