# Coverage standards

The gate enforces coverage through two steps: `node-coverage` (lcov) and
`dotnet-coverage` (Cobertura). Each runs the consumer's command, then parses
the report at a **fixed path** and checks it against configured minimums.

## Fixed report paths

The gate reads only these locations, so the command must land its report there:

| Step              | Report                                                              |
| ----------------- | ------------------------------------------------------------------- |
| `node-coverage`   | `coverage/lcov.info`                                                |
| `dotnet-coverage` | `coverage.cobertura.xml`, else `TestResults/coverage.cobertura.xml` |

The paths travel with the image (`runtime/steps/`), so they are not
configurable; a report written anywhere else is treated as missing.

## Configuration

Everything else is consumer-owned in `.defined.json` under
`coverage.<ecosystem>`:

- `command` — the shell command that generates the report.
- `minimums` — `line`, `branch` and `function` percentages, each an integer
  0–100. Omitting the key entirely defaults to **80% line**; an absent metric
  is not checked. A fractional value is a config error: the comparison is
  exact integer arithmetic.
- `fileMinimums` — the same shape per file. Omitting the key **no longer
  disables the per-file check**: it defaults to `{ line: min(80, aggregate
line) }`, so a repo at 18% aggregate gets an 18% file floor and a repo at 97%
  gets the house 80. A metric with nothing to cover is skipped. In node, a file
  declared an effect adapter in `purity.effects.allow` is exempt; the aggregate
  still counts it. A `.NET` summary-only Cobertura report carries no per-file
  data and is judged on the aggregate alone.
- `satisfies` (node only) — names a `node.checks` entry the coverage command
  also runs, so `node-checks` skips it instead of running the suite twice.

The low per-file default is a **workaround, not the standard**: it stops a repo
opting out of per-file coverage altogether. The standard is the repo aggregate
applied per file. A `legacyCodebase` migration stages the raise — new files meet
the target immediately, existing files below it are grandfathered until the
due date — and the migration is removed once the gap reaches zero. Removal is a
retirement judged against the working config: a migration the base declares and
the working `.defined.json` no longer declares is dropped for the run and
reported as retired, not failed as stale. The declared floors still merge
upward, so deleting a migration cannot lower a floor; an absent working
`.defined.json` is not a retirement signal and keeps the base migrations. An
explicit lower `fileMinimums` is a reviewed base-level exception, never a branch
tweak.

The gate is the single threshold authority: declare minimums here only, never
duplicate them in XML (for example a coverlet `Threshold`).

Runnable examples live in the [README coverage section](../README.md).

## Verify vs comply

- A read-only `verify` runs the command against a scratch copy of the git scope
  under `/tmp`, so it never writes into the repo.
- A write-capable `comply` runs it in the repo so the report survives at the
  fixed path, where a scanner such as SonarQube reads it.

Generation is verification, so both steps run once in the no-fix pass; repair
never regenerates coverage.
