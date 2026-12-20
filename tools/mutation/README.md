# Mutation audit harness

StrykerJS lives here so the mutation audit never enters a product or gate
dependency graph. It is audit-only: `.defined.json` and the gate carry no
mutation entry, and nothing here runs in the normal test suite or CI.

## Install

```bash
npm ci --prefix tools/mutation
```

`tools/mutation/package.json` is private, has its own lockfile and pins
`@stryker-mutator/core`, `@stryker-mutator/tap-runner` and `typescript`
exactly. The local `typescript` exists only for Stryker's TS-config
preprocessor; the repo's typecheck uses the root compiler. Do not dedupe this
pin.

## Run

From the repo root (the npm scripts `cd` there for you):

```bash
# Fresh coverage first: the summary's covered-survivor column is only today's
# if lcov is today's.
npm --prefix tools/mutation run mutation:coverage

npm --prefix tools/mutation run mutation:dry    # prove the sandbox and test set
# Tee the full run: the summary reads the dry-run net time from this log.
npm --prefix tools/mutation run mutation 2>&1 | tee .mutation-testing/run.log
npm --prefix tools/mutation run mutation:summary
# Refresh the committed side-by-side baseline report from the same artefacts.
npm --prefix tools/mutation run mutation:baseline

# After a later audit, diff two reports (or two survivor ledgers):
npm --prefix tools/mutation run mutation:compare -- \
  .mutation-testing/previous/report.json .mutation-testing/report.json
```

The scripts use `cd ../..` because Stryker resolves relative globs from
`process.cwd()`; running the config from `tools/mutation/` would match nothing.
The audit config pins `incremental: false`, so `--force` is a no-op until a
future config enables incremental mode; start from a clean `.mutation-testing/`
for a fresh sweep.

## Layout

The files here are effect adapters: each resolves paths, binds `fs`,
`child_process` or Stryker and calls one command in
`runtime/core/mutation-commands.mts`. The command logic — argument handling,
scope selection, config building, the changed-survivor verdict — lives in that
module, is pure given injected effects, and is tested beside it, so the audit's
commands are covered by the gate's suite without a git checkout, a coverage run
or a Stryker run. Report parsing and changed-module selection stay in
`runtime/core/mutation-report.mts` and `runtime/core/mutation-changed.mts`.

The adapters run `git` and `sh` by fixed absolute path (`/usr/bin/git`,
`/bin/sh`), not through `PATH`, so a tampered `PATH` cannot redirect the audit.
A host whose git lives elsewhere edits the adapter, deliberately.

## Scope

`stryker.config.mts` mutates:

- `lib/**/*.mts` and `runtime/**/*.mts`
- `standards/*.mjs`

Excluded from mutation:

| Pattern                                            | Why                                                                                                     | Cost                          |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `**/*.test.mts`, `**/*.test.ts`                    | tests                                                                                                   | none                          |
| `**/fixture.mts`, `**/*.d.mts`                     | fixtures and declarations                                                                               | none expected                 |
| `**/test-helpers.mts`, `**/fixture-files.mts`      | test support, not shipping logic                                                                        | none expected                 |
| `runtime/config/**`, `standards/eslint.config.mjs` | gate config, not shipping logic                                                                         | none expected                 |
| `runtime/lib/property-seed.mts`                    | the docs-snippet guard reads it verbatim                                                                | one helper unmeasured         |
| `runtime/core/cognitive-corpus.mts`                | test corpus data table, not shipping logic; its container fixture cannot run inside the audit container | corpus score table unmeasured |

`tap.testFiles` is computed from
`git ls-files -co --exclude-standard "*.test.mts" "*.test.ts"` minus a named
exclusion map. `-co` includes untracked-but-not-ignored tests, so a new test is
measured before its first commit; a tracked-only query silently measured the
new module at 0% (the run-7 finding). The tap runner expands `testFiles` with the
`glob` package, which ignores `!` negation, so a glob cannot express these
exclusions. Each exclusion is a measured cost:

| Test file                                       | Why excluded                                                                                       | Cost                                                                                    |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `runtime/fixture.test.mts`                      | 59 s container integration; imports `lib/proc.mts`                                                 | `proc.mts` integration kills missed                                                     |
| `runtime/core/regex-trial/self-audit.test.mts`  | asserts the source population verbatim; instrumented source changes it                             | the regex-trial detectors lose one test's kills                                         |
| `runtime/lib/effect-frontier-snippets.test.mts` | docs snippet guard; reads instrumented adapters verbatim                                           | docs-only guard; `snippet-guard.mts` stays covered by the property-testing snippet test |
| `runtime/cognitive-fixture.test.mts`            | container fixture; no container engine inside the audit container, so corpus mutations are skipped | container cognitive corpus kills missed                                                 |
| `runtime/comply-sh.test.mts`                    | shell/container integration; not in-process                                                        | shell wrapper kills missed                                                              |
| `runtime/containerfile.test.mts`                | container build; not in-process                                                                    | containerfile kills missed                                                              |
| `runtime/purity-fixture.test.mts`               | container fixture; not in-process                                                                  | purity fixture kills missed                                                             |

The container integration tests create named podman volumes; a long audit can
reach the engine's `num_locks` ceiling (2,048) and fail tests with empty output.
Run `cli/defined prune` before a full audit and keep these tests out of the
mutation set. They are covered by the normal suite; the audit records the cost.

A new test is in scope by default; add an exclusion only with a measured reason.

## Interpreting the run

- Report `killed` and `timeout` separately. Stryker counts timeouts as killed; a
  rising score can hide falling raw kills when loop mutants time out. The
  summary prints **strict kills** (`killed / valid`, timeouts excluded) beside
  the headline score, records the dry-run **net time** when the run log is
  passed, prints timeout `coveredBy` median/p90 fan-out, and lists test files
  Stryker marks `NotCovering` (tests that passed but cover no mutant) plainly.
  Compare strict kills and net time, not the two-decimal percentage.
- `timeoutMS` and `timeoutFactor` are pinned in `stryker.config.mts`: every
  mutant timeout is `timeoutFactor * netTime + timeoutMS + overhead`, so a
  change to either makes two runs incomparable. Pin them per campaign; the
  estate default is `timeoutMS: 10000`.
- The audit is read-only: mutants live in `.mutation-testing/sandbox/`, never in
  the checkout.

## Changed-module PR job

The audit's proof is periodic; the PR job closes the gap between audits. It is
separate from `defined verify` because the verify scratch has no `.git`, so a
changed-file list cannot be computed there.

`changed.mts` takes the base ref, computes `git diff <base>...HEAD`, mutates only
the changed modules, and compares the survivors with
`tools/mutation/baseline-survivors.csv` **read from the base revision**. A
survivor the base already carried is grandfathered; a moved survivor is
unchanged; a new survivor fails the job and is printed as
`file:line mutator -> replacement`. No percentage is involved.

```bash
# Fresh coverage and a baseline ledger first (on the default branch).
npm --prefix tools/mutation run mutation:coverage
npm --prefix tools/mutation run mutation
npm --prefix tools/mutation run mutation:summary
cp .mutation-testing/summary/survivors.csv tools/mutation/baseline-survivors.csv

# On a pull request:
node tools/mutation/changed.mts origin/main
```

The job needs the base revision's ledger, so a repo adopts it in two steps:
run the full audit on the default branch and commit the ledger, then add the
workflow. `changed-workflow.example.yml` is the template; it is not seeded or
managed by `comply` because the harness and the baseline are repo-owned.

A new survivor is killed by a named test or carries a one-line argument in the
ledger. Do not exclude the module, and do not add a global threshold.

## Compare

`mutation-compare.mts` diffs two survivor ledgers by **file + mutator +
replacement** — never by line, because a refactor that moves a surviving mutant
has fixed nothing. A survivor that moved is unchanged; a changed replacement is
one removal plus one addition. It accepts two survivor CSV ledgers or two
Stryker `report.json` files; with reports, a status change between `Survived`
and `Timeout` is reported as a conversion rather than a removal or addition.
Compare runs only when the config pins, the test set and the coverage input are
the same.

Artefacts (all gitignored) under `.mutation-testing/`:

- `report.json` — Stryker JSON
- `lcov.info` — coverage copy
- `summary/module-summary.md`, `summary/survivors.csv`
- `sandbox/`, `run.log`, and `incremental.json` only when incremental mode is enabled

`tools/mutation/BASELINE.md` is the committed baseline report, regenerated
from the same report, lcov and run log by `npm --prefix tools/mutation run
mutation:baseline`. It carries the totals, strict-kill and covered scores,
dry-run timeout budget, timeout fan-out, NotCovering tests and per-module table;
raw reports stay gitignored.

## Container run

The detached, resource-capped wrapper runs the same audit against a host
checkout with podman. The checkout still needs its dependencies installed
(`npm ci` and `npm ci --prefix tools/mutation`, on the host or via a one-off
node container); the image supplies Node at run time.

```bash
podman build -t defined-mutation:local tools/mutation
tools/mutation/run-container.sh             # detached, stays up across session restarts
tools/mutation/run-container.sh --force     # forwards --force to Stryker (no-op while incremental is pinned false)
tools/mutation/run-container.sh --foreground # attached; remove container on exit
podman logs -f defined-mutation             # follow progress
podman stop -t 120 defined-mutation         # graceful stop; with incremental false a restart starts from zero
```

The `node:26-bookworm-slim` image adds only `git` and `procps`; the mounted
checkout supplies its installed root and `tools/mutation/node_modules`. The repo
mounts read-write at `/work` and host `/var/tmp/mutation-audit` at the
dedicated container path `/mutation-tmp` used as `TMPDIR`, runs with
`HOME=/tmp`, `--init`, `--userns=keep-id` and the invoking uid/gid, and derives
its caps from `MUTATION_CONCURRENCY` (`N`, default `4`):

| Setting         | Value     | Why                                           |
| --------------- | --------- | --------------------------------------------- |
| `--cpus`        | `N`       | Matches the Stryker worker count.             |
| `--memory`      | `${N}g`   | Keeps Node and the test workers bounded.      |
| `--memory-swap` | `${N}g`   | Disables extra swap for predictable timeouts. |
| `--pids-limit`  | `N * 128` | Bounds parallel mutation workers.             |

The same setting is forwarded into the container and read by
`stryker.config.mts` and the changed-module job. Unset or empty uses the
portable default `4`; an invalid value fails before the audit starts. Set it
per machine (for example in `~/.bashrc.local`) or per invocation, for example
`MUTATION_CONCURRENCY=16 tools/mutation/run-container.sh`. A cap below the
configured concurrency slows the audit without improving stability, and a cap
above it leaves headroom unused. The entry script refreshes coverage, runs
Stryker with `run.log`, regenerates the summary and baseline, and exits
non-zero on any failed step. The container name defaults to
`defined-mutation`; `MUTATION_IMAGE` and `MUTATION_CONTAINER` override the
image and name.

## Capacity

Check inodes, not just space, before a long run:

```bash
df -h . && df -i .
```

Point `TMPDIR` at a disk-backed path when `/tmp` is a small tmpfs:

```bash
TMPDIR=/var/tmp/mutation-audit npm --prefix tools/mutation run mutation
```
