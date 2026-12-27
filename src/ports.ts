/**
 * Parsing and indexing of the `Ports` field from `docker ps --format json`.
 *
 * The field is a comma-separated list of entries such as:
 *
 *   0.0.0.0:8181->8181/tcp          published on IPv4 (all interfaces)
 *   [::]:8181->8181/tcp             published on IPv6 (all interfaces)
 *   :::8080->80/tcp                 legacy IPv6 wildcard form
 *   10.0.0.20:80-81->80-81/tcp      published range on a specific IP
 *   0.0.0.0:3000-3001->3000-3001/tcp
 *   9000/tcp                        EXPOSEd in the image but NOT published
 *                                   to the host -> ignored by this tool
 *   0.0.0.0:53->53/udp              udp instead of tcp
 */

/** One host-published port mapping. */
export interface PortBinding {
  /** Container name (first name from the record's `Names` field). */
  container: string;
  /** Host IP the port is published on: `0.0.0.0`, `::`, `10.0.0.20`, ... */
  hostIP: string;
  hostPort: number;
  containerPort: number;
  /** `tcp` or `udp`. */
  protocol: string;
}

/** One line of `docker ps --format json` output. */
export interface DockerPsRecord {
  ID?: string;
  Names?: string;
  Image?: string;
  Ports?: string;
  State?: string;
  [key: string]: unknown;
}

/** All host ports sharing a number and protocol, with duplicates removed. */
export interface PortUsage {
  port: number;
  protocol: string;
  bindings: PortBinding[];
}

const PORT_RANGE = /^(\d+)(?:-(\d+))?$/;

function validPort(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

/**
 * Parse a single comma-separated entry of a Ports field.
 *
 * Entries without `->` are exposed-but-not-published ports and yield no
 * bindings. Unparseable entries yield no bindings rather than throwing, so
 * one odd entry cannot hide the rest of the file.
 */
export function parsePortEntry(entry: string, container: string): PortBinding[] {
  const trimmed = entry.trim();
  if (!trimmed) return [];

  const arrow = trimmed.indexOf('->');
  if (arrow === -1) {
    // Exposed but not published to the host (e.g. `9000/tcp`): ignore.
    return [];
  }

  const hostPart = trimmed.slice(0, arrow).trim();
  const containerPart = trimmed.slice(arrow + 2).trim();

  // Container side: `<port>[-<port>]/<proto>`
  const slash = containerPart.indexOf('/');
  if (slash === -1) return [];
  const cMatch = PORT_RANGE.exec(containerPart.slice(0, slash));
  if (!cMatch) return [];
  const protocol = containerPart.slice(slash + 1).trim().toLowerCase();
  if (!protocol) return [];
  const cStart = Number(cMatch[1]);
  const cEnd = cMatch[2] !== undefined ? Number(cMatch[2]) : cStart;

  // Host side: `[<ipv6>]:<port[-port]>` | `<ip>:<port[-port]>` | `<port[-port]>`
  let hostIP = '';
  let portText = hostPart;
  const bracketed = /^\[([^\]]+)\]:(.*)$/.exec(hostPart);
  if (bracketed) {
    hostIP = bracketed[1];
    portText = bracketed[2];
  } else {
    const colon = hostPart.lastIndexOf(':');
    if (colon !== -1) {
      hostIP = hostPart.slice(0, colon);
      portText = hostPart.slice(colon + 1);
    }
  }
  const hMatch = PORT_RANGE.exec(portText.trim());
  if (!hMatch) return [];
  const hStart = Number(hMatch[1]);
  const hEnd = hMatch[2] !== undefined ? Number(hMatch[2]) : hStart;

  if (!validPort(hStart) || !validPort(hEnd)) return [];
  if (!validPort(cStart) || !validPort(cEnd)) return [];

  const bindings: PortBinding[] = [];
  const count = Math.max(hEnd - hStart, cEnd - cStart) + 1;
  for (let i = 0; i < count; i++) {
    bindings.push({
      container,
      hostIP,
      hostPort: hStart + i,
      // Docker maps host and container ranges positionally; a single
      // container port applies to every host port in the range.
      containerPort: cEnd > cStart ? cStart + i : cStart,
      protocol,
    });
  }
  return bindings;
}

/** Parse a whole Ports field into raw (not yet deduplicated) bindings. */
export function parsePortsField(ports: string | undefined, container: string): PortBinding[] {
  if (!ports) return [];
  const bindings: PortBinding[] = [];
  for (const entry of ports.split(',')) {
    bindings.push(...parsePortEntry(entry, container));
  }
  return bindings;
}

/** Display name for a record: first of its comma-separated names, else short ID. */
export function containerName(record: DockerPsRecord): string {
  const names = typeof record.Names === 'string' ? record.Names : '';
  const first = names.split(',')[0]?.trim();
  if (first) return first;
  if (typeof record.ID === 'string' && record.ID) return record.ID.slice(0, 12);
  return 'unknown';
}

/**
 * Parse JSONL text into records. Throws with the 1-based line number on
 * malformed input: silently skipping bad lines could hide a port binding
 * and produce a false "port is free".
 */
export function parseJsonl(text: string): DockerPsRecord[] {
  const records: DockerPsRecord[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      throw new Error(`line ${i + 1}: invalid JSON (${(err as Error).message})`);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`line ${i + 1}: expected a JSON object`);
    }
    records.push(parsed as DockerPsRecord);
  }
  return records;
}

/**
 * Bindings that refer to the same mapping. The host IP is deliberately not
 * part of the key so that the `0.0.0.0:` and `[::]:` pair docker emits for
 * every published port collapses into a single binding.
 */
function dedupeKey(b: PortBinding): string {
  return [b.container, b.hostPort, b.containerPort, b.protocol].join('\0');
}

/**
 * Group all published bindings by `port/protocol`, dropping IPv4/IPv6
 * duplicates. Exposed-only ports never appear because they yield no bindings.
 */
export function buildPortIndex(records: readonly DockerPsRecord[]): Map<string, PortUsage> {
  const index = new Map<string, PortUsage>();
  for (const record of records) {
    const name = containerName(record);
    for (const binding of parsePortsField(record.Ports, name)) {
      const key = `${binding.hostPort}/${binding.protocol}`;
      let usage = index.get(key);
      if (!usage) {
        usage = { port: binding.hostPort, protocol: binding.protocol, bindings: [] };
        index.set(key, usage);
      }
      if (!usage.bindings.some((b) => dedupeKey(b) === dedupeKey(binding))) {
        usage.bindings.push(binding);
      }
    }
  }
  return index;
}

/** All usages sorted by port number (numerically), then protocol. */
export function sortedUsages(index: Map<string, PortUsage>): PortUsage[] {
  return [...index.values()].sort((a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol));
}

/** Usages for one port number, regardless of protocol. */
export function usagesForPort(index: Map<string, PortUsage>, port: number): PortUsage[] {
  return sortedUsages(index).filter((u) => u.port === port);
}

/** `80`, or `53/udp` for non-tcp so udp rows stay distinguishable. */
function portCell(u: PortUsage): string {
  return u.protocol === 'tcp' ? String(u.port) : `${u.port}/${u.protocol}`;
}

function containerCell(u: PortUsage): string {
  return [...new Set(u.bindings.map((b) => b.container))].join(', ');
}

/** Render the port table: header plus one row per `port/protocol` usage. */
export function formatTable(usages: readonly PortUsage[]): string {
  const headers = ['PORT', 'CONTAINER'];
  const rows = usages.map((u) => [portCell(u), containerCell(u)]);
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells: string[]): string =>
    cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
  return [line(headers), ...rows.map(line)].join('\n');
}

/** `sabnzbd: 0.0.0.0:8080->8080/tcp`, with IPv6 hosts bracketed like docker. */
export function formatBinding(b: PortBinding): string {
  let host: string;
  if (!b.hostIP) {
    host = String(b.hostPort);
  } else if (b.hostIP.includes(':')) {
    host = `[${b.hostIP}]:${b.hostPort}`;
  } else {
    host = `${b.hostIP}:${b.hostPort}`;
  }
  return `${b.container}: ${host}->${b.containerPort}/${b.protocol}`;
}