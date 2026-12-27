# port-check

Small TypeScript CLI that reads `docker ps --format json` output (one JSON
object per line, saved as `docker-ps.jsonl`) and reports which ports are
published to the host.

Zero runtime dependencies — runs directly on Node ≥ 22.18 via native
TypeScript type stripping. `typescript` + `@types/node` are dev-only, for
typechecking.

## Usage

```sh
node src/cli.ts                      # table of all published host ports, sorted
node src/cli.ts --check 8080         # is 8080 free, or who uses it?
node src/cli.ts other-file.jsonl     # read a different JSONL file
node src/cli.ts --help
```

Example:

```
$ node src/cli.ts --check 3000
port 3000 is used by openspeedtest-openspeedtest-1
  openspeedtest-openspeedtest-1: 0.0.0.0:3000->3000/tcp
```

Exit codes: `0` table printed / port free, `1` port in use, `2` bad usage or
malformed input.

## Parsing rules

- Only entries with `->` are host-published mappings; exposed-but-unpublished
  ports like `9000/tcp` are ignored.
- Host port ranges like `3000-3001->3000-3001/tcp` are expanded to each port.
- The `0.0.0.0:` / `[::]:` pair docker emits for every published port is
  collapsed, so each mapping is listed once.
- Malformed JSONL lines are a hard error (a skipped line could hide a binding
  and yield a false "port is free"); malformed individual port entries are
  skipped.

## Development

```sh
npm install        # dev dependencies only
npm test           # node --test (44 tests)
npm run typecheck  # tsc --noEmit
```