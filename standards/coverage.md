# Coverage standards

The gate enforces coverage through two steps: `node-coverage` (lcov) and
`dotnet-coverage` (Cobertura). Each runs the consumer's command, then parses
the report at its configured or default location and checks it against
configured minimums.

`dotnet-coverage` snapshots the matched report files' `mtimeMs:size` before the
consumer command and reads only reports that are new or changed afterwards. A
report already present and unchanged is **stale**: it is ignored and named in
the result notice (`ignored N stale report(s) not written by this run: …`). If
every matched report is stale, the step fails with the no-report notice plus
the stale paths, so `coverage.dotnet.command` must write its report during the
run rather than relying on a pre-existing file.

## Default report paths

Unless `.NET` declares `coverage.dotnet.reports`, the gate reads only these
locations, so the command must land its report there:

| Step              | Report                                                              |
| ----------------- | ------------------------------------------------------------------- |
| `node-coverage`   | `coverage/lcov.info`                                                |
| `dotnet-coverage` | `coverage.cobertura.xml`, else `TestResults/coverage.cobertura.xml` |

The default paths travel with the image (`runtime/steps/`); a report written
anywhere else is treated as missing unless `coverage.dotnet.reports` names it.
A Cobertura report's class `filename` values are resolved against the report's
first `<sources><source>` root and rebased on the working root when they land
inside it, so coverlet's OS-root-relative paths and absolute MTP collector paths
both reach the source population without a consumer-side normaliser.

## Configuration

Everything else is consumer-owned in `.defined.json` under
`coverage.<ecosystem>`:

- `command` — the shell command that generates the report.
- `minimums` — `line`, `branch` and `function` percentages, each an integer
  0–100. Omitting the key entirely defaults to **80% line**; an absent metric
  is not checked. A fractional value is a config error: the comparison is
  exact integer arithmetic.
- `fileMinimums` — the same shape per file. Omitting the key **no longer
  disables the per-file check**: node coverage defaults to the house
  `{ line: 100, branch: 100, function: 100 }`, so every file the per-file check
  judges must be fully covered unless a floor is declared. .NET coverage, whose
  Cobertura report has no per-file function metric, keeps the line-only low
  default `{ line: min(80, aggregate line) }`. A metric with nothing to cover is
  skipped. In node, a declared effect adapter in `purity.effects.allow` faces
  `adapterMinimums` when declared (line required, every metric at least 80) and
  `fileMinimums` otherwise; a file matching `exclude` is exempt in both
  ecosystems. The aggregate still counts the file. A `.NET` summary-only
  Cobertura report carries no per-file data and is
  judged on the aggregate alone; with `source` declared it cannot prove the
  population, so the step fails with a named notice rather than reporting every
  source file absent.
- `satisfies` (node only) — names a `node.checks` entry the coverage command
  also runs, so `node-checks` skips it instead of running the suite twice.
- `source` — repo-relative selectors for the source population the report must
  contain. Every tracked file matching a selector must appear in the report, or
  be named in `exclude`; a selector matching no tracked file is a finding.
  Absent skips the check. Both ecosystems honour it.
- `exclude` — declared exceptions to `source` (generated, vendored, fixtures).
  Each entry needs a reason in the change that adds it. The ratchet keeps the
  base's entries and ignores a branch's new ones, so hiding a file needs a
  reviewed base change; a branch may remove an exclusion, which is stricter. An
  excluded file is also skipped by the per-file floor; the aggregate still
  counts it. Both ecosystems honour it.
- `root` — the repo-relative package root the report's relative `SF:` paths are
  written against (for example `frontend` when Vitest runs there). Absent means
  the report's relative paths are repo-relative. The base's value governs while
  the base declares one, because a changed root could hide files. Both
  ecosystems honour it.
- `reports` (.NET only) — repo-relative globs of Cobertura reports to merge by
  filename before the aggregate and per-file floor checks. A line covered or a
  branch outcome taken by any report counts once; the merged counters drive both
  checks. A list that matches no report files, or reports with no per-file class
  records, fails with a named notice. Omitted uses the default single-report
  path. The ratchet unions the list with the base, so a branch may add a report
  but cannot remove one.

## Source population

The per-file floor only binds files the report lists. A Node test runner's v8
report contains only files a test loaded, so a new module with no test is
absent, has no floor, and can leave the denominator entirely; a coverage
command can also exclude a path outright. `source` makes that population
explicit and checks it against the report, so the floor cannot be avoided by
omission.

Effect adapters are **not** exempt from membership: an adapter is still source,
and a genuinely unreportable one belongs in `exclude` with its reason. The
adapter's lower coverage floor and this membership check answer different
questions.

The check is opt-in because the source population is repo-specific. Adoption of
`exclude` and `root` is a base-level change: a branch may add a `source`
selector (stricter) but cannot remove one, and it cannot add an exclusion or
change the root. Add the keys to the base `.defined.json`, then let the next run
name the files that are missing. A missing file is a `coverage/source` finding
naming the path; the remedy is a test that loads it, `include-all` in the
coverage command, or a declared exclusion. A type-only module emits no runtime
lines: move its types into a runtime module, or add a reviewed coverage
exclusion if it must stay separate.

The house per-file default is **100/100/100** for node coverage (and the
line-only low default for .NET, whose report has no per-file function metric)
when `fileMinimums` is omitted. A declared per-repo `fileMinimums` is a
reviewed base-level exception, never a branch tweak: it is honoured as written
and is not replaced by the house default. The repo aggregate is a separate
floor over the whole report. A `legacyCodebase` migration stages a raise — new
files meet the target immediately, existing files below it are grandfathered
until the due date — and the migration is removed once the gap reaches zero. A
migration's `from` is the grandfathered floor, so it may sit below the house
default. Removal is a
retirement judged against the working config: a migration the base declares and
the working `.defined.json` no longer declares is dropped for the run and
reported as retired (the notice says the base revision still carries it until
merge), not failed as stale. A migration still declared whose working report has
no base file below its target is stale, and the finding names the working report
and asks for removal from `.defined.json`. The declared floors still merge
upward, so deleting a migration cannot lower a floor; an absent working
`.defined.json` is not a retirement signal and keeps the base migrations.

The gate is the single threshold authority: declare minimums here only, never
duplicate them in XML (for example a coverlet `Threshold`).

Runnable examples live in the [README coverage section](../README.md).

## Diagnosing a per-file miss

A per-file `coverage/line`, `coverage/branch` or `coverage/function` finding
names the uncovered locations the report carries: `DA` source lines, `BRDA`
branch lines, or `FN`/`FNDA` function names with their `FN` line when present.
Each list names up to five entries, then a `(+N more)` count; a summary-only
report still names the file and the shortfall. A stale migration finding names
the working report and asks for removal from `.defined.json`; a working
`.defined.json` entry ignored by the base-commit ratchet is reported as a
`config` notice pointing at committing/pushing it or `DEFINED_BASE_REF=HEAD`.
Before adding tests, ask why the line or branch is not hit:

- **Dead fallback.** An uncovered branch that is the right-hand side of `??` or
  `?.` on a parameter that is never nullish is dead code: narrow the parameter
  type instead of testing an unreachable fallback.
- **Generated input.** Property seeds rotate (a fresh local seed for
  TypeScript/fast-check, every run for FsCheck), so a branch reached only for
  some generated inputs makes the per-file floor flake. A single-file miss on
  unchanged code is the symptom: rerun the coverage command once before editing
  source, then cover the branch with a named example or a fixed canary row
  rather than pinning the seed.

## Performance

The coverage command dominates a gate run when it is large, so the levers are
in the command and its configuration:

- **Run the suite once.** If `node.checks` also declares a test command, name
  it in `coverage.node.satisfies` so `node-checks` skips it instead of running
  the tests a second time. Keep the coverage command single-pass; splitting
  scopes into several coverage runs repeats reporter and instrumentation setup.
- **Emit one reporter in the gate path.** The gate parses
  `coverage/lcov.info`, so the `lcov` reporter is required and a human
  reporter (such as `spec`) is optional output. Include it only when the run's
  log is needed; on a large suite the extra formatting is pure overhead.
- **Tune the Node test runner.** `node --test` runs test files in child
  processes, up to roughly the machine's parallelism. On a small or shared
  machine, benchmark `--test-concurrency=<n>` rather than assuming more is
  faster (oversubscription can slow the suite). `--test-isolation=none` removes
  per-file process startup by running every file in one process, but it also
  gives up file-level parallelism: on a 16-thread machine it ran about three
  times slower than the default on a measured consumer suite, so measure
  before adopting it (small suites are the likelier win).
- **Scope instrumentation.** Keep `--test-coverage-include` / `source` to the
  source population, and exclude test files, fixtures, generated output and
  type-only declarations. `--test-coverage-include-all` is useful for
  enforcing `source` membership of unloaded modules, but it instruments files
  nothing executes; add the missing tests rather than paying for a module that
  can never reach the floor.
- **Do dependency work once.** Restore belongs to `node-deps`; a coverage
  command that reinstalls or rebuilds unrelated projects repeats that work on
  every verification pass.

The gate's own content cache does not cover the consumer's test suite — its
verdict is all-or-nothing — so these command-level choices are the only lever
on coverage wall time. For `node-checks` (typecheck and lint commands) see
[`testing/node-testing.md`](testing/node-testing.md) and
[`node-eslint.md`](node-eslint.md).

## Verify vs comply

- A read-only `verify` runs the command against a scratch copy of the git scope
  under `/tmp`, so it never writes into the repo. A cold install may copy into
  the gate's own pin-keyed dependency volume, never the checkout.
- A write-capable `comply` runs the whole no-fix verification in the repo (all
  write-capable steps, not just coverage), so the report survives at the fixed
  path where a scanner such as SonarQube reads it and .NET builds reuse `obj`.

Generation is verification, so both steps run once in the no-fix pass; repair
never regenerates coverage.
