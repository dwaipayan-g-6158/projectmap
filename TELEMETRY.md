# Telemetry

> **ProjectMap sends no telemetry.** It ships with no endpoint, so telemetry is off and nothing leaves your machine. The machinery below only runs if you point `PROJECTMAP_TELEMETRY_ENDPOINT` at a server of your own.

ProjectMap collects a small set of **anonymous usage statistics** — which commands and
tools get used, which languages get indexed, which agents drive usage — so we can tell
which of the 20+ languages and 8 agent integrations deserve the most work. This page is
the complete list of what is collected. If a field isn't on this page, it isn't collected;
an endpoint you run should enforce this list as an allowlist (see
[`docs/design/telemetry.md`](docs/design/telemetry.md)).

## Turning it off

Any of these works, permanently:

```bash
projectmap telemetry off        # stores your choice (and deletes any unsent data)
```

```bash
export PROJECTMAP_TELEMETRY=0   # per-shell / per-CI override
export DO_NOT_TRACK=1          # the cross-tool standard — always honored
```

For one MCP server entry, add `--no-telemetry` to its arguments
(`"args": ["serve", "--mcp", "--no-telemetry"]`). It works like
`PROJECTMAP_TELEMETRY=0` for that server and for the background daemon it starts.
A daemon that is already running for the project, started by a server without
the flag, keeps its own setting until it exits; `projectmap telemetry off` covers
every process.

`projectmap telemetry status` shows the current state, what decided it, and your machine ID.
The interactive installer (`projectmap install`) asks up front with a visible default-on
toggle and never re-asks. If you never saw the installer (e.g. `npx` straight into `init`),
a one-line notice is printed to stderr before the first time anything is sent.

Off means off: when disabled, ProjectMap records nothing, opens no connection to the
telemetry endpoint, and sends no "opted out" ping. Running processes recheck the stored
choice before recording, persisting, and each send. Turning it off removes the local
identity and unsent queues (including claimed queues); turning it back on creates a new
identity. An HTTP request already started cannot be recalled, but opt-out prevents later
request chunks and prevents its unsent data from being requeued.

Environment overrides still apply: `PROJECTMAP_TELEMETRY=1` explicitly forces telemetry
on for that process even when the stored choice is off; `DO_NOT_TRACK=1` takes precedence.

A development build sends nothing. ProjectMap run from a source checkout (a clone of this
repository, or a copy of its sources) is not a release: it records and sends nothing, so
that work on ProjectMap itself is not counted as use, and `projectmap telemetry status` says
"development build". `PROJECTMAP_TELEMETRY=1` switches such a build on, to test telemetry
itself. The npm package and the release bundles are not checkouts, and are unaffected.

Separately from telemetry, the MCP server checks GitHub for a newer release in the
background (at most once a day) so it can tell you an update exists — it fetches a
version number and sends nothing about you or your machine. `DO_NOT_TRACK=1` disables
this check too; to turn off only the update check, use `PROJECTMAP_NO_UPDATE_CHECK=1`.

## What is collected

Every payload carries this envelope:

| field | example | notes |
|---|---|---|
| `machine_id` | `b3a8c1…` | random UUID minted on first send — derived from nothing |
| `projectmap_version` | `0.9.9` | |
| `os` / `arch` | `darwin` / `arm64` | platform identifiers only |
| `node_major` | `22` | major version only |
| `ci` | `false` | whether this is a CI run: the `CI` env var, or one a CI system sets (`GITHUB_ACTIONS`, `JENKINS_URL`, `TF_BUILD`, …) |
| `container` | `false` | whether ProjectMap is running inside a container or a cloud workspace (Docker, Podman, Kubernetes, Codespaces, Gitpod, a dev container). One true/false: nothing about the container is sent |
| `schema_version` | `3` | bumped when this page changes (v2 dropped the `index` event's `sqlite_backend` field; v3 added `container`) |

And one of four events:

- **`install`** — when `projectmap install` configures agents: which agents
  (`["claude","cursor",…]`), global vs project-local, and whether it was a fresh install,
  an upgrade, or a re-run.
- **`index`** — when a full index completes: the **language names** present (e.g.
  `["typescript","go"]`), the file count as a **coarse bucket** (`<100`, `100-1k`,
  `1k-10k`, `10k+`), and the duration as a bucket (`<10s`, `10-60s`, `1-5m`, `5m+`).
- **`usage_rollup`** — one line per day per tool: the tool or CLI command **name** (e.g.
  `projectmap_explore`, `init`), how many times it ran, how many errored, and — for MCP
  tools — the connecting agent's name and version from the MCP handshake (e.g.
  `Claude Code 2.1`). The Claude Code prompt hook also counts its **gate decision**
  (fired fully, fired as a hint, or did nothing — fixed counter names like
  `prompt-hook-gate-medium-segment`); the prompt itself is never read, stored, or sent.
- **`uninstall`** — when `projectmap uninstall`/`uninit` runs: which agents were removed.

Usage is **aggregated locally into daily totals** before anything is sent — there is no
per-call event stream, and nothing is sent in real time.

### The browser viewer sends nothing

`projectmap ui` (the local viewer) has no telemetry of its own. The server it starts
makes no outbound connections at all, and the page in your browser talks only to that
server on `127.0.0.1`: nothing about the symbols you open, the searches you type, or the
path you walk leaves your machine, and none of it is recorded anywhere. The only thing
telemetry ever learns about the viewer is what it learns about every command: that a
command named `ui` was run, once, on a day, in the daily `usage_rollup` above. The
command never triggers a send of its own, and `projectmap telemetry off`,
`PROJECTMAP_TELEMETRY=0`, or `DO_NOT_TRACK=1` switches off even that count, as it does
everything else on this page.

## What is never collected

- **No source code.** No file paths, file names, directory names, repository names or
  URLs, symbol names, search queries, or anything else derived from the contents of an
  indexed project.
- **No IP addresses.** The payload carries none, and ProjectMap ships no server that could
  log one. No geolocation.
- **No fingerprinting.** The machine ID is a random UUID stored in
  `~/.projectmap/telemetry.json` — delete that file (or run `projectmap telemetry off`,
  then `on`) and the old ID is gone forever, with no way to reconnect it.
- **No personal data.** No usernames, hostnames, emails, or environment variables.

## How it travels

Events POST to the endpoint named by `PROJECTMAP_TELEMETRY_ENDPOINT`. ProjectMap ships
none, so by default nothing is sent. Sends are fire-and-forget with a
short timeout: offline or air-gapped machines buffer a bounded local file (256 KB cap)
and never retry-loop, log errors, or slow a command down. Recording refreshes the small local consent file, then increments an in-memory counter;
MCP tool calls never wait for telemetry network requests or queue writes.

## Where it is stored

ProjectMap ships no telemetry server and stores none of this itself: what is kept, and
for how long, is up to the endpoint you point `PROJECTMAP_TELEMETRY_ENDPOINT` at. The
contract such an endpoint should follow, including the rule that a change to what is
collected must update this page and the client together, is in
[`docs/design/telemetry.md`](docs/design/telemetry.md).
