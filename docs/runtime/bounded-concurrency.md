---
Area: runtime
Keywords: comply.mts, runPass, scheduler, bounded concurrency, needs, uses, shared resources, consumer-command, deterministic reports, blocked, cancellation, AbortSignal, SIGINT, DEFINED_CONCURRENCY, static tier, scan, issue 70
Summary: How the gate's verification pass fans out (#70) — repair stays sequential, verification runs a bounded scheduler (`needs`/`uses`), scan runs only the static tier with dynamic steps skipped, reports stay deterministic in step order, and SIGINT/SIGTERM cancel via the runner's `AbortSignal`.
---

# Bounded concurrency and deterministic reports (`runtime/comply.mts`)

Issue #70 let independent verification steps run together without letting
dependent or conflicting work race. Claim sections follow
[`standards/documentation.md`](../../standards/documentation.md).

## What changed

### Facts

- `runPass` used to await every step in a plain `for` loop. It now splits
  by mode: the repair (`fix`) pass runs strictly sequentially, while verification
  (`no-fix`) runs through a scheduler with bounded concurrency (`runScheduled`,
  `runtime/comply.mts`). The published entry point and its result type are
  unchanged — still a `Map<string, StepResult>`.
- Two optional fields were added to the orchestrator's `Step` contract:

    - `needs?: readonly string[]` — prerequisite step ids. A prerequisite that did
      not pass (nor skip cleanly) blocks the dependent rather than letting it run on
      half-restored state. The dependent gets `blocked({ message })` and never runs.
    - `uses?: readonly string[]` — named mutable resources, as mutual-exclusion
      keys. Two steps sharing one never overlap; a resource is **not** a dependency
      edge, so it constrains concurrency without forcing order.

## The schedule

### Facts

- Declared edges and resources in `STEPS`:

    | step                     | needs       | uses                                                                        |
    | ------------------------ | ----------- | --------------------------------------------------------------------------- |
    | `naming`                 | —           | `consumer-command:node`, `consumer-command:dotnet`, `consumer-command:tofu` |
    | `node-deps`              | —           | —                                                                           |
    | `node`                   | `node-deps` | —                                                                           |
    | `eslint`                 | `node-deps` | —                                                                           |
    | `node-checks`            | `node-deps` | `consumer-command:node`                                                     |
    | `node-coverage`          | `node-deps` | `consumer-command:node`                                                     |
    | `dotnet`                 | —           | `consumer-command:dotnet`                                                   |
    | `dotnet-coverage`        | `dotnet`    | `consumer-command:dotnet`                                                   |
    | `shell`, `smoke`, `yaml` | —           | —                                                                           |
    | `workflow`               | —           | —                                                                           |
    | `tofu`                   | —           | `consumer-command:tofu`                                                     |

- The bound is `DEFAULT_CONCURRENCY = 4`, overridable by the
  `DEFINED_CONCURRENCY` env var (a positive integer; anything else falls back to
  the default) and by the `concurrency` option on `runPass` for tests. A bad value
  can never wedge or crash a run (`resolveConcurrency`).

### Inferred

- Consumer commands are partitioned by ecosystem: `consumer-command:node` for
  `node-checks` and `node-coverage`, `consumer-command:dotnet` for `dotnet` and
  `dotnet-coverage`, and `consumer-command:tofu` for `tofu`. Steps within one
  ecosystem stay sequential, while independent ecosystems can overlap (for
  example `node-coverage` and `dotnet` on a machine with spare cores). The
  arbitrary `naming` rules command holds all three resources so it keeps the old
  exclusive behaviour. `node-deps` is deliberately **not** behind a resource:
  its install contract is to materialise `node_modules/`, a path no other step
  writes, and the node family already waits on it via `needs`; taking a mutex
  would needlessly serialise it against `dotnet`. The gate's own tools whose
  writes are disjoint (`node`/prettier, `eslint`, `shell`, `yaml`, `workflow`,
  `smoke`) take no resource and overlap.
- The ecosystem split accepts one repo-shape risk: node tests that drive a
  dotnet build against the same `obj` directory can now race the `dotnet` step.
  A repo with that coupling should keep its node coverage command from building
  dotnet, or accept the overlap risk; no cross-ecosystem lock is taken.
- `runPass`'s ready-set loop launches, in step order, every step whose
  `needs` are satisfied and whose `uses` resources are free, up to the bound; it
  then awaits the first completion and repeats. A dependency cycle or otherwise
  unsatisfiable schedule is detected (no progress with nothing in flight) and the
  remaining steps are marked `error` rather than spinning.

## Static tier (`scan`)

### Facts

- Every run-plan step declares a `tier`: `static` or `dynamic`. `scan` passes
  `staticTier` to `runPass`, which replaces every dynamic step with a clean
  `skip` before scheduling; the results map still has every step id in plan
  order.
- The static tier is `naming` (workflow-filename grammar only),
  `node-deps` (config-triggered root restore only, never declared packages),
  `node`, `eslint`, `purity`, `architecture`, `test-hygiene`, `shell`,
  `smoke`, `yaml`, `workflow` and `tofu` (`fmt -check` only). The skipped
  dynamic steps are `node-checks`, `typecheck`, `node-coverage`, `dotnet` and
  `dotnet-coverage`.
- `runVerify` emits one `selection` notice on a `scan` run naming every skipped
  dynamic step (including the consumer `naming.command` and `tofu`
  `init`/`validate` phases inside static steps) and telling the caller to run
  `comply` for the full verdict. A green `scan` keeps status `compliant`.
  `verify` and `comply` keep the full plan.
- `scan --files` narrows the static scoped steps exactly as before; its notice
  also names the narrowed steps and the static whole-repository checks
  (`naming`, `workflow`).

### Inferred

- A step belongs in the static tier only when it needs just file bytes and the
  image's tools. Anything that restores declared packages, runs a consumer
  command, type-checks against restored dependencies, builds or runs tests is
  dynamic and stays out.

## Deterministic reports

### Facts

- The results `Map` is pre-initialised in `steps` order and keyed by id,
  so overwriting a value as a step completes never changes key order. The report
  is therefore identical whatever the completion order. Step timings are collected
  as the steps settle and emitted in `steps` order, so `--timings` stderr stays
  deterministic too (`emitTimings`).

## Cancellation

### Facts

- `cancellableRunner` wraps `run` (lib/proc.mts) so every child a step
  spawns inherits the pass's `AbortSignal`. `main()` installs `SIGINT`/`SIGTERM`
  handlers wired to an `AbortController` and removes them afterwards. On abort: no
  further step is launched, running children are `SIGKILL`ed (the process-group
  kill from #69), and any still-pending step is recorded as
  `error` with `"<id>: cancelled before start"`. The gate still prints its JSON
  result and exits non-zero.
- The runner is injected via `StepInput.runner`; a step called directly in
  a test without one falls back to its `runner = run` default, so direct step tests
  are unchanged.

## Measured overlap across consumers (2026-12-28)

### Facts

- A throwaway gate clone with the `consumer-command:node` lock removed from
  `node-checks` and `node-coverage` was benchmarked with two-run read-only
  `verify --timings` (`node tools/perf/bench.mts --verb verify --runs 2`) across
  nine consumer checkouts on `stormtrooper` (16 threads, AMD Ryzen 7 5700G),
  2026-12-28; raw output in `/var/tmp/opencode/bench-all.json` and
  `/var/tmp/opencode/bench-d2-node.json` there. Removing the lock left both
  steps without a resource, so they also overlapped `naming`'s all-resource
  hold.
- Warm-median wall deltas were within ±0.8s on every consumer: six improved by
  at most 0.8s, two .NET repos were unchanged within noise, and one
  light-typecheck consumer was 0.6s slower. Step timings put the real
  critical-path saving at up to ~1.6s on one repo, where a 6.3s typecheck
  overlapped a 3.5s coverage run; both commands slowed under contention, and
  much of the apparent run-to-run delta was `node-deps`/cache-volume variance.
- The .NET consumers' wall time is dominated by the `dotnet` + `dotnet-coverage`
  pair (about 16.5s of 16.7s and 19.3s of 19.5s); that pair stays serialised by
  its `needs` edge and shared `dotnet` resource, unaffected by the node-lock
  experiment.

### Inferred

- Node-family overlap is not worth making the default: the safety contract buys
  more than the sub-second saving on most repos, and a real design would need an
  opt-in for consumers that know their checks are read-only and independent.
  The larger lever on the remaining consumers is their own command work
  (TypeScript 7 typechecks and coverage command shape), not scheduler overlap.

## Traps for the next agent

### Facts

- **The resource model is opt-in.** A new step that writes a shared path
  and declares neither `uses` nor `needs` will overlap freely. Add `uses` for a
  shared mutable resource and `needs` for a prerequisite.
- **Cancellation is cooperative for a step that ignores its runner.** The
  scheduler stops _launching_ and the injected runner kills _children_, but a step
  awaiting a promise that is not a child process is not force-stopped. Today every
  long-running step awaits a runner call, so this is theoretical.
- **The gate does not typecheck** (see
  `docs/runtime/async-process-runner.md`); a strict `tsc` pass over the changed
  surface is still the check a type slip would need.
- The wall-clock benefit is measured by the stormtrooper harness on a polyglot
  repo (Phase 5.1 before/after table in the gate-performance lake plan); the
  scheduler tests prove the resource split and bound.

### Open questions

- Whether an opt-in overlap control is worth its config surface, given the
  measured savings above.

## Verification (#70 working tree)

### Facts

- `node --test 'cli/*.test.mts' 'lib/*.test.mts'
  'runtime/**/*.test.mts'` → **465 pass, 0 fail** (includes the podman container
  e2e; 11 new orchestrator tests cover overlap, resource exclusion, the bound,
  blocked dependents, completion-order determinism, sequential repair, both
  cancellation paths, the runner signal seam and the env overlay).
- `./runtime/comply.sh` → `{"status":"compliant"}` with the gate itself
  now running its verification steps concurrently.
