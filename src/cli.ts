#!/usr/bin/env node
/**
 * port-check — report host-published ports from `docker ps --format json`
 * output saved as JSON Lines.
 *
 *   node src/cli.ts                     # table of all published host ports
 *   node src/cli.ts --check 8080        # is 8080 free, and who uses it?
 *   node src/cli.ts other-host.jsonl    # read a different file
 */
import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import {
  buildPortIndex,
  containerName,
  formatBinding,
  formatTable,
  parseJsonl,
  sortedUsages,
  usagesForPort,
} from './ports.ts';

const DEFAULT_FILE = 'docker-ps.jsonl';

const HELP = `Usage: port-check [options] [file]

Reports host-published ports from \`docker ps --format json\` output
(one JSON object per line).

Arguments:
  file              JSONL file to read (default: ${DEFAULT_FILE})

Options:
  --check <port>    report whether <port> is published to the host
  -h, --help        show this help

Exit codes:
  0  table printed, or --check found the port free
  1  --check found the port in use
  2  bad usage, unreadable file, or malformed input`;

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
}

interface ParsedArgs {
  file: string;
  checkPort?: number;
  help?: boolean;
  error?: string;
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const args: ParsedArgs = { file: DEFAULT_FILE };
  let fileSet = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      args.help = true;
      return args;
    }
    if (arg === '--check') {
      const value = argv[++i];
      if (value === undefined) {
        args.error = '--check requires a port number';
        return args;
      }
      if (!/^\d+$/.test(value)) {
        args.error = `invalid port ${JSON.stringify(value)}: expected a number 1-65535`;
        return args;
      }
      const port = Number(value);
      if (port < 1 || port > 65535) {
        args.error = `invalid port ${JSON.stringify(value)}: expected a number 1-65535`;
        return args;
      }
      args.checkPort = port;
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') {
      args.error = `unknown option ${JSON.stringify(arg)}`;
      return args;
    }
    if (fileSet) {
      args.error = `unexpected argument ${JSON.stringify(arg)}`;
      return args;
    }
    args.file = arg;
    fileSet = true;
  }
  return args;
}

/** Run the CLI. Returns the process exit code; all output goes through `io`. */
export async function run(argv: readonly string[], io: CliIo): Promise<number> {
  const args = parseArgs(argv);
  if (args.error) {
    io.err(`port-check: ${args.error}`);
    io.err('try port-check --help');
    return 2;
  }
  if (args.help) {
    io.out(HELP);
    return 0;
  }

  let text: string;
  try {
    text = await readFile(args.file, 'utf8');
  } catch (err) {
    io.err(`port-check: cannot read ${args.file}: ${(err as Error).message}`);
    return 2;
  }

  let records;
  try {
    records = parseJsonl(text);
  } catch (err) {
    io.err(`port-check: ${args.file}: ${(err as Error).message}`);
    return 2;
  }

  // `docker ps` truncates long field values with U+2026 unless --no-trunc is
  // used; a truncated Ports field could hide bindings, so surface it.
  for (const record of records) {
    if (typeof record.Ports === 'string' && record.Ports.includes('…')) {
      io.err(
        `port-check: warning: Ports field of ${containerName(record)} looks truncated ` +
          '(re-run with `docker ps --no-trunc --format json`)',
      );
    }
  }

  const index = buildPortIndex(records);

  if (args.checkPort !== undefined) {
    const usages = usagesForPort(index, args.checkPort);
    if (usages.length === 0) {
      io.out(`port ${args.checkPort} is free`);
      return 0;
    }
    const containers = [...new Set(usages.flatMap((u) => u.bindings.map((b) => b.container)))];
    io.out(`port ${args.checkPort} is used by ${containers.join(', ')}`);
    for (const usage of usages) {
      for (const binding of usage.bindings) {
        io.out(`  ${formatBinding(binding)}`);
      }
    }
    return 1;
  }

  const usages = sortedUsages(index);
  if (usages.length === 0) {
    io.out('no containers publish host ports');
    return 0;
  }
  io.out(formatTable(usages));
  return 0;
}

function invokedAsMain(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return import.meta.filename === realpathSync(argv1);
  } catch {
    return false;
  }
}

if (invokedAsMain()) {
  const io: CliIo = {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  };
  run(process.argv.slice(2), io).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(`port-check: unexpected error: ${(err as Error).message}`);
      process.exitCode = 2;
    },
  );
}