---
Area: issues
Keywords: coverage, fileMinimums, per-file floor, migration, dotfiles consumer, TypeScript server, remediation
Summary: The per-file coverage floor is the house 100/100/100; this is the per-repo work list that stages each repo's legacy gap with a dated migration and removes it when the gap reaches zero.
---

# Coverage floor remediation

The per-file floor now defaults to the house `100 / 100 / 100` for node
coverage when a repo declares no `fileMinimums` (see
[`../decisions/mutation-friendly-shapes.md`](../decisions/mutation-friendly-shapes.md)):
every file the per-file check judges is fully covered unless a floor is
declared. .NET coverage keeps the line-only low default
`min(80, aggregate line)` because a Cobertura report has no per-file function
metric. That stops a repo opting out
of per-file coverage altogether, and a dated `legacyCodebase` migration stages
the raise while the existing gap is worked off.

## Facts

- **The default.** Node: `100 / 100 / 100`. .NET: the line-only
  `min(80, aggregate line)` — 80 for a 97% repo, 18 for an 18% repo, 80 when no
  aggregate is declared. A repo aggregate above 100 is impossible; below 100 it
  is an override, not a target.
- **The target.** The house `100 / 100 / 100` per file for node; the .NET
  estate keeps its line-only default until the coverage-parity work. New files
  meet the target immediately; files present at the base are grandfathered by
  the migration's `from` — which may sit below the house default — and counted
  on every run until the due date.
- **The dotfiles consumer** declares `97 / 91 / 98` aggregate and no
  `fileMinimums` on `main`, so its file floor is now `100 / 100 / 100`. The
  migration stages the raise from the measured floor (`from 90, to 100` on the
  line, with the branch and function targets added where the report supports
  them). Its in-flight `refactor/house-default-gates` branch
  lifts every file to `97 / 91 / 98`, so the migration's remaining gap is
  expected to be small or zero at the pin bump.
- **A TypeScript server** declares `18 / 20 / 21` aggregate and no
  `fileMinimums`, so its file floor is now `100 / 100 / 100`. The remaining
  files need tests, an effect-adapter declaration, or a reviewed base-level
  exception; the untested frontend renderers and the GitHub data store are the
  known gap, and reaching the house floor is a separate frontend test build-out
  needing a DOM environment.
- **The other five consumers** already declare a per-file floor; this
  list does not lower it. Their remaining gaps are ordinary test work, not a
  migration.
- **Classification** — each file below the target is one of: a real test gap
  (add the boundary and error-branch tests), an effect adapter (declare it in
  `purity.effects.allow` and set `coverage.node.adapterMinimums`), generated or vendored (exclude from lcov, not the
  repository), or dead code (delete it).

## Work list

| Repo                  | Aggregate (line/branch/function) | File floor                 | Target          | Owner | Due        |
| --------------------- | -------------------------------- | -------------------------- | --------------- | ----- | ---------- |
| the dotfiles consumer | 97 / 91 / 98                     | house 100 (staged from 90) | 100 / 100 / 100 | mark  | 2026-12-31 |
| a TypeScript server   | 18 / 20 / 21                     | house 100 (staged from 18) | 100 / 100 / 100 | mark  | 2026-12-31 |

The ticket for each row is the consumer PR that carries its `legacyCodebase`
entry; the migration report names the remaining files on every gate run.

## Steps

1. Run the coverage report and list every file below the house target.
2. Classify each one as above and fix the cause.
3. Raise the migration target toward `100 / 100 / 100` as the gap closes.
4. When the gap is zero, remove the migration; the files then meet the house
   default without a declared floor. The removal is a branch retirement: the
   run drops the base migration and reports it as retired, while the merged
   floors still apply.
5. A genuine permanent exception is an explicit lower `fileMinimums` with a
   reason on the **base**, never a branch tweak and never an indefinite
   migration.

## Definition of done

- No file below its floor.
- The floor is the house `100 / 100 / 100` for node unless a documented
  base-level exception exists.
- New code meets the floor from its first commit.
- The migration is removed once its remaining gap is zero. On a branch that
  removal is a retirement (reported by the run), not a stale failure; an absent
  working `.defined.json` keeps the base migration.

## Inferred

- A repo cannot adopt the aggregate per file before its tail has tests; the
  sequence is aggregate coverage, then tests for the tail, then the per-file
  floor.
- A shared module's lcov fragments are a report-shape problem, not a coverage
  gap; fix the parser, not the suite.
- A documented exclusion is acceptable only with an owning suite; an exclusion
  without one moves risk rather than covering it.

## Open questions

- Whether a TypeScript server should be taken to the house `100 / 100 / 100`
  floor with a frontend test build-out, or stay at its 18 baseline with a
  reviewed base-level exception.
- How the .NET estate's Cobertura class data maps to source files when a class
  spans generated partial files.
