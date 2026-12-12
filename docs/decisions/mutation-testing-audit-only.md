---
Area: decisions
Keywords: stryker, mutation testing, audit, gate, node:test, tap runner, survivors, import closure, typescript
Summary: StrykerJS runs as an on-demand audit on this repo, not as a node.checks gate entry — the measured pilot found real covered-but-unasserted logic but could not solve changed-file scope in the read-only scratch, and the per-pass cost is not justified.
---

# Mutation testing is an audit, not a gate check

The 2026-12-09 pilot ran StrykerJS 10.1.1 against this repo's own `node:test`
suite. The question was whether a source-mutating tool earns a permanent place
next to the coverage floor and the property canaries. It does, as an on-demand
audit; it does not as a per-pass gate check.

## Facts

- **The tool works on this stack.** The first-party
  `@stryker-mutator/tap-runner` drives `node:test` over TAP; `.mts` is
  instrumented without a build step. A `tsconfig.json` makes `typescript` an
  undeclared prerequisite: Stryker's sandbox preprocessor imports the TypeScript
  API even without the checker plugin.
- **It finds gaps above the floor.** `severities.mts` scored 90.48% (2
  survivors), `declarations.mts` 77.12% (248 survivors) and `rules.mts` 76.31%
  (620 survivors). All 122 `declarations.mts` survivor lines and all 341
  `rules.mts` survivor lines were marked hit in a fresh coverage report. The
  three targets' coverage was 100%, 98.0%/90.9% and 99.4%/92.3% line/branch, so
  the score does not track coverage.
- **Test selection is the measurement.** The dedicated test file alone
  over-reported `declarations.mts` survivors: 381 versus 248 with the four-file
  import closure, so 147 (38.6%) were false. A transitive importer does not
  guarantee added coverage.
- **The runtime is minutes, not seconds.** 2 s for 21 mutants, 82 s for 1,215
  over four test files, 4 m 18 s for 2,866 over two. A whole-repo run is an
  hours-long job.
- **A verify-time changed-file check has no home.** A read-only `defined verify`
  runs `node.checks` in a `/tmp` scratch copy of the tracked files with no
  `.git`, so the command cannot compute a merge-base diff. The coverage ratchet
  has the same open question.
- **Equivalent mutants are real.** `raiseFloor`'s `>` → `>=` is equivalent
  because the equal case returns the current value either way; a redundant
  early return in the C# scanner is masked by the downstream scan. A global
  score would need a policy for these.

## Inferred

- Audit-only is the smallest useful adoption: no dependency on `main`, no new
  gate surface, no threshold to game, and the survivor list is available when a
  module's assertion quality is in doubt.
- The doctrine's preferred gate threshold ("no new survivors in changed files")
  remains right in shape but is blocked on a changed-file scope the gate cannot
  provide today. Revisit it only if a scope mechanism lands.
- Converting the hand-picked canary/mutant suite to Stryker is not justified by
  this pilot: the canaries run green in every pass, while Stryker's value is the
  on-demand list of uncovered assertions, not a replacement score.

## Tested

- `./runtime/comply.sh --check-only` → `{"status":"compliant"}` on the spike
  branch with Stryker installed.
- Full suite: 1,370 tests pass in 58.5 s.
- Full sweep (2026-12-09): 12,221 mutants across 52 files, 2,131 survivors on
  1,271 lines (all covered), 79.58% total, 18 m 47 s at concurrency 12. The
  decision is unchanged.
- Pilot report: `projects/defined/2026-12-09_mutation-pilot.md`; full-repo
  report and survivor ledger: `projects/defined/2026-12-09_mutation-full-repo.md`
  and `projects/defined/2026-12-09_mutation-survivors.csv`; tool guide:
  `testing/stryker-mutation-testing.md`.

## Open questions

- How changed-file scope reaches a `node.checks` command without `.git` (gate
  env, comply-only, or a separate task).
- A survivor baseline and an equivalent-mutant policy for any future threshold.
- Stryker.NET for the C# repos: first run 2026-12-12 on a .NET integration corpus (5.2.0, .NET 10,
  xunit.v3): 831 mutants tested, 69.92% after the gap pass, audit-only. Mechanics
  and the 0% trap: `testing/stryker-net-dotnet-first-run.md` (lake).
