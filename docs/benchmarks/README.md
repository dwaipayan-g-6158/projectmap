# Benchmarks

Measurements and how they were taken. **None of them were run on ProjectMap.**

## Where they came from

These files were already in the repository's first commit (2026-12-11), written months earlier for an earlier codebase. Afterwards their names were changed to ProjectMap's, including the task prefix (`PM-`, hence a file called `explore-dedup-ab-pm20.md`), so a doc dated before this repository existed can mention a branch such as `feature/PM-24`, a version such as `projectmap 0.9.4` or an npm bundle such as `@dwaipayan-g-6158/projectmap@1.6.0`. Those branches, versions and packages belong to that earlier codebase; none exist here.

Each file carries a provenance note saying so.

## How to read them

- They record **method and relative effect on that earlier engine**. The engine has changed since, so re-measure on a ProjectMap build before quoting a figure.
- Docs and scripts that mention "the README's numbers", "the 7 README repos" or "the README question" mean the benchmark section that used to be in the repository README. It is kept word for word in [readme-benchmark-2026-08.md](readme-benchmark-2026-08.md), together with the cross-file coverage table that was removed with it. The seven repos and their questions are also in [`scripts/agent-eval/bench-readme.sh`](../../scripts/agent-eval/bench-readme.sh).
- To measure ProjectMap itself, start from `scripts/agent-eval/` (`bench-readme.sh` runs the with-and-without comparison, `parse-bench-readme.mjs` aggregates it).

## Files

- [agent-eval-feedback-metrics.md](agent-eval-feedback-metrics.md): The three explore feedback metrics — start here
- [answer-directly-vs-explore-agent.md](answer-directly-vs-explore-agent.md): Answer directly vs. delegate to an Explore agent (interactive A/B)
- [call-sequence-analysis.md](call-sequence-analysis.md): Call-sequence analysis — why read savings don't convert to wall-clock
- [explore-allocation-ab-1500.md](explore-allocation-ab-1500.md): Agent A/B — score-proportional explore allocation (#1500 / epic PM-1)
- [explore-allocation-efficiency.md](explore-allocation-efficiency.md): Explore allocation efficiency
- [explore-cluster-starvation-pm36.md](explore-cluster-starvation-pm36.md): Deterministic measurement — cluster starvation inside one file (task PM-36)
- [explore-completeness-note.md](explore-completeness-note.md): The completeness note claims only what was sent
- [explore-declaration-only-pm28.md](explore-declaration-only-pm28.md): Deterministic measurement — declaration-only files in the explore envelope (task PM-28)
- [explore-dedup-ab-pm20.md](explore-dedup-ab-pm20.md): Agent A/B — cross-call explore dedup (epic PM-2 / task PM-20)
- [explore-displacement-guard-ab-pm31.md](explore-displacement-guard-ab-pm31.md): Agent A/B — cluster-path displacement guard (task PM-31)
- [explore-factory-closure-pm27.md](explore-factory-closure-pm27.md): Deterministic measurement — the factory-closure envelope (task PM-27)
- [explore-noise-epic-pm24.md](explore-noise-epic-pm24.md): Epic resolution — explore response noise (PM-24)
- [explore-oversize-member-ab-pm30.md](explore-oversize-member-ab-pm30.md): Agent A/B — bounded oversize cluster member (task PM-30)
- [explore-reservation-invariant-ab-pm26.md](explore-reservation-invariant-ab-pm26.md): Agent A/B — the end-to-end reservation invariant (task PM-26)
- [explore-sufficiency.md](explore-sufficiency.md): Explore sufficiency
- [explore-tail-render-pm38.md](explore-tail-render-pm38.md): PM-38 — an agent-named symbol in the tail of a large file never rendered
- [index-drift-pm33.md](index-drift-pm33.md): Index drift: incremental sync vs. full rebuild (PM-33)
- [projectmap-ab-matrix.md](projectmap-ab-matrix.md): ProjectMap A/B benchmark — with vs without, every language × S/M/L
- [regression-audit-2026-09.md](regression-audit-2026-09.md): Release-to-main correctness repairs (September 2026)
- [residual-context-occupancy.md](residual-context-occupancy.md): Residual context occupancy
- [readme-benchmark-2026-08.md](readme-benchmark-2026-08.md): README benchmark and coverage figures (2026-08)
