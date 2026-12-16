# Anonymous usage telemetry

Status: implemented — client (`src/telemetry/`), `projectmap telemetry` CLI, MCP + installer
wiring and `TELEMETRY.md`. The server side is not part of this repository: ProjectMap ships
no endpoint, so nothing is sent unless `PROJECTMAP_TELEMETRY_ENDPOINT` names one.
Scope: public `projectmap` engine (CLI + MCP server + installer)

ProjectMap is a local-first tool whose whole pitch is "your code never leaves your machine."
Telemetry has to be designed so that sentence stays true and provable: a short, auditable list
of anonymous counters, documented field-by-field, easy to turn off, and impossible to grow
quietly. This doc is the contract; `TELEMETRY.md` (repo root, user-facing) restates it and the
implementation must never collect anything not listed there.

## Goals

Answer, in aggregate and anonymously:

- How many machines actively use projectmap (daily/weekly), and how does that change?
- Which agents drive usage (Claude Code, Cursor, Codex, opencode, …) — via MCP `clientInfo`.
- Which install targets people pick, local vs global, fresh vs upgrade.
- Which MCP tools and CLI commands get used, how often, and how often they error.
- Which languages people index (prioritize extractor/framework work by real usage).
- Version adoption speed, OS/arch/Node mix. (The SQLite backend is always the built-in `node:sqlite` now — there is no native-vs-wasm split left to measure.)

## Non-goals / never collected

- **No source code, ever.** No file paths, file names, repo names, symbol names, query
  strings, search terms, or anything derived from the contents of an indexed project.
- No IP addresses — the payload carries none.
- No third-party analytics vendor. The client posts only to the endpoint you configure.
- No hardware fingerprinting — the machine ID is a random UUID, not derived from anything.
- No per-keystroke / per-call event stream — usage is aggregated locally into daily rollups
  before anything is sent.
- No telemetry from the `projectmap-pro` fork (see "projectmap-pro rule" below).

## Principles

1. **The schema is the allowlist.** Client sends only the events below; an endpoint
   validates against the same allowlist and drops anything else. Adding a field = a change
   to this doc + `TELEMETRY.md` + the client together (and your endpoint's allowlist).
2. **Telemetry may never cost the user anything**: no network requests or queue writes on the MCP tool-call
   hot path (only a small local consent-file read), zero new npm dependencies (global `fetch`, Node ≥18),
   zero bytes on stdout (stdio is the MCP protocol channel), zero retries, zero error noise.
   Every failure mode is silence.
3. **Off is off.** When disabled, no process opens a socket to the telemetry endpoint — not
   even an "opted out" ping.
4. **One endpoint, none by default.** Clients only ever talk to the endpoint named by
   `PROJECTMAP_TELEMETRY_ENDPOINT`. ProjectMap ships none, so by default nothing is sent.

## Events

Common envelope on every batch (identity revalidated before each request):

| field | example | notes |
|---|---|---|
| `machine_id` | `b3a8…` (UUIDv4) | random, minted at first run, stored in global config |
| `projectmap_version` | `0.9.12` | from package.json |
| `os` / `arch` | `darwin` / `arm64` | `process.platform` / `process.arch` |
| `node_major` | `22` | major only |
| `ci` | `false` | `CI`, or a variable a CI system sets (`inCi` in `src/telemetry/index.ts`) |
| `container` | `false` | inside a container or a cloud workspace (`inContainer`): the platform's own variables, Docker's and Podman's marker files, the runtime named in `/proc/1/cgroup`, or `/etc/hostname` mounted from the runtime's store. A fresh container mints a new machine id, so the dashboard has to be able to tell them from people's machines |
| `schema_version` | `3` | bump when the schema changes (v2 dropped `index.sqlite_backend`; v3 added `container`) |

Event types:

- **`install`** — one per installer run. Props: `targets` (e.g. `["claude","cursor"]`),
  `scope` (`local`/`global`), `kind` (`fresh`/`upgrade`/`reinstall`).
- **`index`** — one per full index (`init`/`index`, not per `sync`). Props: `languages`
  (names only, e.g. `["typescript","go"]`), `file_count_bucket` (`<100`, `100-1k`, `1k-10k`,
  `10k+`), `duration_bucket` (`<10s`, `10-60s`, `1-5m`, `5m+`).
- **`usage_rollup`** — the workhorse. One event per `(day, kind, name)` per machine,
  aggregated locally. Props: `kind` (`mcp_tool`/`cli_command`), `name`
  (e.g. `projectmap_explore`, `affected`), `count`, `error_count`, and for MCP:
  `client_name`/`client_version` captured from the `initialize` handshake
  (`src/mcp/session.ts`) and passed through on every `recordUsage` call.
  The prompt hook additionally rolls up its gate DECISION as `cli_command`
  counters named `prompt-hook-gate-<outcome>`, outcome ∈ `high-keyword` /
  `high-token` / `medium-segment` / `nudge-projects` / `noop-shape` /
  `noop-no-index` / `noop-unverified` / `noop-explore-keyword` /
  `noop-explore-token` / `noop-vocab-empty` / `noop-rebuild` — decision names only, never
  prompt content. This is the gate's measured recall/precision funnel: a
  rising `noop-*` share against the `high`/`medium` tiers is the signal that
  the gate (keyword table or segment matching) is missing real questions.
  A `high-*` outcome means context was actually injected — a gate decision
  whose `projectmap_explore` errored or returned nothing records
  `noop-explore-<trigger>` instead (#1143), and a MEDIUM-eligible prompt
  hitting a not-yet-backfilled segment vocabulary records `noop-vocab-empty`
  rather than polluting `noop-unverified` (#1142).
  A prompt that arrives while `projectmap index` rebuilds the project records
  `noop-rebuild`: the hook leaves a rebuilding index alone (#2913).
- **`uninstall`** — one per `uninstall`/`uninit` run (churn signal). Props: `targets`.

One legacy field is still *accepted* and belongs in the mirror even though nothing sends
it: `sqlite_backend` (`native`/`wasm`) on `install` and `index`. Pre-schema-v2 clients
(≤ June 2026) sent it; `node:sqlite` is the only backend now, so current clients omit it.
It is never `required`, and it is safe to drop from the Worker once those clients'
share is negligible.

Volume math: rollups mean monthly events ≈ active machines × active days × distinct tools
used (single digits) — there is no per-call event by design. At ~97k accepted POSTs/day
that is ≈30M D1 row writes/month against the 50M included on **Workers Paid**, roughly
doubling to ≈48M once the retention purge reaches steady state (a delete bills like an
insert). Storage is the binding constraint, not writes: raw events grow ≈74 MB/day, so the
90-day window lands at ≈6.7 GB against D1's 10 GB per-database cap — which is what sets the
window. Full arithmetic and the remaining levers are in the migration's footer comment.

There are no person profiles to opt out of: `machine_id` is the only identifier that exists
anywhere in the system, it is a client-minted random UUID, and unique-machine counts are
computed from it directly in SQL.

## Consent & controls

Resolution order (first match wins):

1. `DO_NOT_TRACK=1` (community standard — always honored) → off
2. `PROJECTMAP_TELEMETRY=0|1` → forced off/on for that process
3. A development build → off. The code runs from a source checkout: the folder above
   `dist/` holds `.git`, or `tsconfig.json` and `src/`, none of which is in the npm
   package or a release bundle. Work on ProjectMap is not use of it, and a build run in a
   fresh home folder (a test sandbox, an agent's scratch directory) was a machine never
   seen before each time.
4. Global config `~/.projectmap/telemetry.json` → stored user choice
5. Default: **on**, gated by the first-run notice below

Surfaces:

- **Installer (interactive):** a visible clack toggle in the existing prompt flow —
  "Share anonymous usage data? (no code, paths, or names — see TELEMETRY.md)" — default
  yes. Choice persisted with `consent_source: "installer"`. Re-runs/upgrades respect the
  stored choice and don't re-ask.
- **Headless paths** (`npx projectmap init`, MCP server — no TTY, never prompt): right
  before the **first actual send** (recording only buffers locally and stays silent — so
  the installer's explicit toggle always precedes any notice), print one line to
  **stderr** and record `first_run_notice_shown`:
  `projectmap collects anonymous usage stats (no code or paths) — "projectmap telemetry off" or PROJECTMAP_TELEMETRY=0 disables. Details: TELEMETRY.md`
- **CLI:** `projectmap telemetry status|on|off` (status prints the machine ID, current
  state, and what decided it). Deleting `~/.projectmap/telemetry.json` resets everything,
  including the machine ID. Turning telemetry off stores a null `machine_id` and removes
  both queued and claimed unsent data. Turning it back on mints a new ID; processes
  discard memory from the previous identity even if they missed the off/on transition.
  Requests already in flight cannot be recalled, but every later request chunk and
  requeue checks current consent and identity again. Config writes use atomic replacement
  so concurrent readers never see a half-written choice.

`~/.projectmap/telemetry.json`:

```json
{
  "enabled": true,
  "machine_id": "uuid-v4",
  "consent_source": "installer | default-notice | cli",
  "first_run_notice_shown": true,
  "updated_at": "2026-06-12T00:00:00Z"
}
```

(`~/.projectmap/` is new — today nothing global exists. Coexists by filename if a user ever
indexes `$HOME` itself, since per-project data lives in `<project>/.projectmap/` with fixed
other filenames.)

## Client architecture

New module `src/telemetry/` (single small module, no deps):

- **Counters in memory** — recording a tool call/CLI command is an in-memory increment.
  The small consent file is refreshed before recording so another process's opt-out is
  observed. No queue writes or network requests run on this path. MCP tool handlers call
  `telemetry.count('mcp_tool', name, ok)` and move on.
- **Buffer** — counters persist (debounced, async) to `~/.projectmap/telemetry-queue.jsonl`.
  Hard cap ~256 KB; on overflow drop oldest lines. Corrupt buffer → truncate, never throw.
- **Flush** — many CLI actions end via `process.exit()`, where `beforeExit` never fires
  and async sends die, so the design is: a tiny **synchronous append** on `process.on('exit')`
  persists in-memory deltas (survives `process.exit`), and actual network sends happen
  opportunistically — at the start of long-running commands (`init`/`index`/`sync`/
  `uninit`/`upgrade`), on an unref'd interval in the long-lived MCP server/daemon, and
  awaited-with-cap at the end of `install`/`init`/`index`/`uninit` where a second is
  invisible. Sends POST completed-day rollups + lifecycle events to
  the configured endpoint URL with `AbortSignal.timeout(1500)`,
  fire-and-forget: any response (or none) is final — no retry, no error surfaced. The
  queue is claimed by atomic rename so concurrent processes can't double-send (a crashed
  sender's claim merges back after an hour). `PROJECTMAP_TELEMETRY_DEBUG=1` echoes
  payloads to stderr for development.
- **Offline / air-gapped:** flush fails silently, buffer stays within cap, steady state is
  a bounded file and zero noise.

## Endpoint contract

ProjectMap ships no endpoint, so by default nothing is sent. An endpoint you run for
`PROJECTMAP_TELEMETRY_ENDPOINT` should follow this contract:

- `POST` the event batch. Validate it against the event/property allowlist (drop unknown
  events, strip unknown props), enforce sane sizes, **never read or log the client IP**, and
  apply a light per-`machine_id` rate limit.
- Respond `204` on accept (including events dropped by the allowlist) and an honest `4xx`
  for malformed, oversized or rate-limited requests. The client treats every response as
  final and never retries, so losing a datapoint beats losing availability.
- Forward nothing to a third-party analytics vendor. Storage, rollups and retention are yours
  to choose; what outlives the raw events should be anonymous daily counts.

The reference implementation (a Cloudflare Worker over D1 with a nightly rollup, and a
read-only admin dashboard) was removed from this repository. It is in git history up to
commit `a1c064de`, under `telemetry-worker/` and `telemetry-dashboard/`.

## projectmap-pro rule (do not lose this in upstream merges)

The private `projectmap-pro` fork ships inside customer containers whose guarantee is
"nothing leaves the box" — including telemetry. In the fork, telemetry must be **default-off
and not enableable by the installer** (compile-time constant or stripped module), and the
container sets `PROJECTMAP_TELEMETRY=0` as belt-and-braces. This rule lives in the fork's
CLAUDE.md and must survive every upstream merge.

## Rollout

1. This doc + repo-root `TELEMETRY.md` (user-facing field-by-field list) + README section.
2. An endpoint to receive the events, which you run yourself (none ships).
3. Client module + config + `projectmap telemetry` subcommand + MCP `clientInfo` plumbing.
4. Installer toggle + first-run notice. CHANGELOG entry under `[Unreleased]` announcing
   telemetry, the default, and every off-switch. Release.

Tests (no DB mocking, per repo convention; fetch mocked at `globalThis.fetch`):
consent precedence (env > config > default), off ⇒ zero fetch calls, rollup aggregation
across days, buffer cap + corrupt-buffer recovery, no-stdout invariant under MCP transport,
flush abort honors timeout, installer toggle persists + re-run doesn't re-ask
(`__tests__/installer-targets.test.ts` per house rules).

## Open questions

- Exact installer copy / notice wording — maintainer call before release.
- `uninstall` event: keep or drop? (Honest churn signal vs. "pinging on the way out" optics.)
- CI events are kept (tagged `ci: true`) because engine-in-CI is a real usage mode — revisit
  if it ever dominates volume.
