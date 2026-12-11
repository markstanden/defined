---
Area: issues
Keywords: coverage, fileMinimums, per-file floor, migration, system-config, cv-server--ts, remediation
Summary: The low per-file coverage default is a guardrail, not the standard; this is the per-repo work list that raises each repo's file floor to its aggregate and removes the dated migration when the gap reaches zero.
---

# Coverage floor remediation

The per-file floor now defaults to `{ line: min(80, aggregate line) }` when a
repo declares no `fileMinimums` (see
[`../decisions/mutation-friendly-shapes.md`](../decisions/mutation-friendly-shapes.md)).
That stops a repo opting out of per-file coverage altogether, but it is a
workaround: the standard is the repo aggregate applied per file, and a dated
`legacyCodebase` migration raises the target while the existing gap is worked
off.

## Facts

- **The default.** `min(80, aggregate line)`: 80 for a 97% repo, 18 for an 18%
  repo, 80 when no aggregate is declared. It does not inherit the branch or
  function aggregate floors; a migration may add them.
- **The target.** The repo's own aggregate minimums, applied per file. New files
  meet the target immediately; files present at the base are grandfathered and
  counted on every run until the due date.
- **`system-config`** declares `97 / 91 / 98` aggregate and no `fileMinimums`
  on `main`; the migration target is the aggregate, `from 80, to 97` line (with
  the branch and function targets added where the report supports them). Its
  in-flight `refactor/house-default-gates` branch lifts every file to
  `97 / 91 / 98`, so the migration's remaining gap is expected to be small or
  zero at the pin bump.
- **`cv-server--ts`** declares `18 / 20 / 21` aggregate and no
  `fileMinimums`. The default file floor is already 18, so a migration to 18 is
  not a raise: the remaining files below 18 need tests, an effect-adapter
  declaration, or a reviewed base-level exception. The untested frontend
  renderers and the GitHub data store are the known gap; reaching the house 80
  is a separate frontend test build-out needing a DOM environment.
- **The other five home consumers** (`defined`, `f1`, `opencode-docs-plugin`,
  `opencode-test-container`, `rdd-astro`) already declare a per-file floor; this
  list does not lower it. Their remaining gaps are ordinary test work, not a
  migration.
- **Classification** — each file below the target is one of: a real test gap
  (add the boundary and error-branch tests), an effect adapter (declare it in
  `purity.effects.allow`), generated or vendored (exclude from lcov, not the
  repository), or dead code (delete it).

## Work list

| Repo            | Aggregate (line/branch/function) | Current file floor    | Target       | Owner | Due        |
| --------------- | -------------------------------- | --------------------- | ------------ | ----- | ---------- |
| `system-config` | 97 / 91 / 98                     | low default (80 line) | 97 / 91 / 98 | mark  | 2026-12-31 |
| `cv-server--ts` | 18 / 20 / 21                     | low default (18 line) | 18 / 20 / 21 | mark  | 2026-12-31 |

The ticket for each row is the consumer PR that carries its `legacyCodebase`
entry; the migration report names the remaining files on every gate run.

## Steps

1. Run the coverage report and list every file below the repo aggregate.
2. Classify each one as above and fix the cause.
3. Raise the migration target toward the aggregate as the gap closes.
4. When the gap is zero, set `fileMinimums` equal to the aggregate and remove
   the migration. The removal is a branch retirement: the run drops the base
   migration and reports it as retired, while the merged floors still apply.
5. A genuine permanent exception is an explicit lower `fileMinimums` with a
   reason on the **base**, never a branch tweak and never an indefinite
   migration.

## Definition of done

- No file below its floor.
- The floor equals the repo aggregate unless a documented base-level exception
  exists.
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

- Whether `cv-server--ts` should be taken to the house 80 line floor with a
  frontend test build-out, or stay at its 18 baseline with a reviewed
  base-level exception.
- How the .NET estate's Cobertura class data maps to source files when a class
  spans generated partial files.
