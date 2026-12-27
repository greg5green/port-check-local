export interface Container {
  name: string;
  networks: string[];
  ports: string;
}

export interface Binding {
  port: number;
  protocol: string;
  container: string;
  containerPort: number;
  addresses: string[];
}

export function parseContainers(jsonl: string): Container[] {
  return jsonl.split("\n").flatMap((line, i) => {
    if (!line.trim()) return [];
    let record: any;
    try {
      record = JSON.parse(line);
    } catch {
      throw new Error(`line ${i + 1}: invalid JSON`);
    }
    if (typeof record?.Names !== "string" || typeof record.Ports !== "string") {
      throw new Error(`line ${i + 1}: expected a docker ps record with "Names" and "Ports"`);
    }
    return [{
      name: record.Names,
      networks: String(record.Networks ?? "").split(",").filter(Boolean),
      ports: record.Ports,
    }];
  });
}

// e.g. "0.0.0.0:3000-3001->3000-3001/tcp", "[::]:80->80/tcp", ":::80->80/tcp"
const MAPPING = /^(?:(.*):)?(\d+)(?:-(\d+))?->(\d+)(?:-(\d+))?\/(\w+)$/;

/** Published host ports, one entry per port, sorted by port number. */
export function getBindings(containers: Container[]): Binding[] {
  const bindings = new Map<string, Binding>();

  for (const { name, ports } of containers) {
    for (const entry of ports.split(",").map((p) => p.trim())) {
      if (!entry.includes("->")) continue; // exposed only, or no ports at all

      const match = MAPPING.exec(entry);
      const [, address = "", hostStart, hostEnd = hostStart, start, end = start, protocol = ""] = match ?? [];
      const first = Number(hostStart);
      const offset = Number(start) - first;
      if (!match || Number(end) - Number(hostEnd) !== offset) {
        throw new Error(`container ${name}: cannot parse port mapping "${entry}"`);
      }

      for (let port = first; port <= Number(hostEnd); port++) {
        const containerPort = port + offset;
        // Address is left out of the key so IPv4 and IPv6 mappings merge.
        const key = [name, port, containerPort, protocol].join("|");
        const existing = bindings.get(key);
        if (!existing) {
          bindings.set(key, { port, protocol, container: name, containerPort, addresses: [address] });
        } else if (!existing.addresses.includes(address)) {
          existing.addresses.push(address);
        }
      }
    }
  }

  return [...bindings.values()].sort((a, b) =>
    a.port - b.port || a.protocol.localeCompare(b.protocol) || a.container.localeCompare(b.container));
}

export function formatTable(bindings: Binding[]): string {
  const rows = [
    ["PORT", "CONTAINER", "CONTAINER PORT", "ADDRESS"],
    ...bindings.map((b) => [`${b.port}/${b.protocol}`, b.container, String(b.containerPort), b.addresses.join(", ")]),
  ];
  const widths = rows[0]!.map((_, col) => Math.max(...rows.map((row) => row[col]!.length)));
  return rows
    .map((row) => row.map((cell, col) => cell.padEnd(widths[col]!)).join("  ").trimEnd())
    .join("\n");
}

/** Where a port is reachable, in plain words, e.g. "all addresses". */
export function describeAddresses(addresses: string[]): string {
  const ipv4 = addresses.includes("0.0.0.0");
  const ipv6 = addresses.includes("[::]") || addresses.includes("::");
  if (addresses.includes("") || (ipv4 && ipv6)) return "all addresses";
  if (addresses.length === 1 && ipv4) return "all IPv4 addresses";
  if (addresses.length === 1 && ipv6) return "all IPv6 addresses";
  return `${addresses.join(" and ")} only`;
}
