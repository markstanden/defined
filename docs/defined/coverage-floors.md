---
Area: defined
Keywords: coverage/line, coverage/branch, coverage/function, coverage/source, coverage/fileMinimums, coverage floor, lcov, cobertura, source population, adapter floor
Summary: Run `defined explain coverage/line` for the rule and its owner; this doc is the preferred way to make a source file reachable and tested rather than lowering the floor.
---

# coverage floors: make the file reachable, not the floor lower

> **Rule and owner:** run `defined explain coverage/line`, then
> `defined explain coverage/fileMinimums.line` (and the branch, function and
> source siblings). This doc is the remedy, not the rule text.

## Facts

- The gate reads `coverage/lcov.info` (Node) and `coverage.cobertura.xml`
  (C#) at fixed paths and checks the configured minimums. On .NET, a
  `reports` list of globs instead merges several Cobertura files by filename as
  a line-level union before the aggregate and per-file floor checks.
- `coverage/source` makes the source population explicit: every tracked file
  matching a selector must appear in the report or be named in `exclude`, so a
  new module cannot escape the denominator by being absent. Both ecosystems
  honour it, including Cobertura.
- `exclude` is a declared exception to `source`; an excluded file is also
  skipped by the per-file floor, and the aggregate still counts it. Both
  ecosystems honour it.
- `root` maps a report's package-relative paths onto the repo (for example a
  Vitest report written under `frontend/`). Both ecosystems honour it.
- The house per-file default is 100/100/100 on Node when `fileMinimums` is
  omitted; a declared per-repo `fileMinimums` is a reviewed base-level
  exception honoured as written, not replaced by the house default.
- On Node, a declared effect adapter in `purity.effects.allow` faces
  `adapterMinimums` when declared (line required, every metric at least 80) and
  `fileMinimums` otherwise; the aggregate still counts it. The lower adapter
  floor is for the uncovered wiring, not for a large orchestrator. There is no
  .NET equivalent: a C# file that a suite cannot reach needs a test, or an
  explicit `exclude` with its reason.
- Measured on a .NET integration corpus, 2026-12-12: a Cobertura report can list a
  referenced assembly the declared suite cannot reach, and the per-file floor
  judges that class record at 0%. Scoping instrumentation to the project under
  test fixed it there; `source` plus `exclude` is the declared alternative.
- A summary-only Cobertura report has no class records, so it cannot prove a
  declared `source`; the step names that ceiling rather than reporting every
  source file absent.
- On Node, a per-file `coverage/line`, `coverage/branch` or
  `coverage/function` finding names the uncovered locations the report carries
  from `DA`, `BRDA` or `FN`/`FNDA` detail (up to five, then a count). A
  summary-only report still names the file and the shortfall.
- The contract is [`standards/coverage.md`](../../standards/coverage.md).
- Rules in this family: `defined explain coverage/branch`,
  `defined explain coverage/function`, `defined explain coverage/source`,
  `defined explain coverage/fileMinimums.branch`,
  `defined explain coverage/fileMinimums.function`.

## The preferred move

Ask **why the line is not covered**, in this order:

1. **A real test gap.** The module has a decision no test drives. Add the test;
   a total result (one return per outcome) makes one test per branch obvious.
2. **(Node) An effect adapter.** The file is thin wiring; declare the effect in
   `purity.effects.allow`, set `coverage.node.adapterMinimums` when the wiring
   cannot reach the file floor, and cover it with one integration test. Keep the
   adapter small, or it is both an over-broad effect owner and a large
   orchestrator hiding behind a lower adapter floor.
3. **Generated or vendored code.** Declare it in `exclude` with a reason; an
   excluded file leaves the population and the per-file floor. An exclusion is a
   reviewed base-level change; the ratchet ignores a branch's new ones.
4. **Dead code.** Delete it.

Raise a floor with a dated `legacyCodebase` migration: new files meet the target
immediately, existing files are grandfathered until the due date, and the
migration is removed when the gap reaches zero.

## Worked example

Illustrative:

```jsonc
{
    "coverage": {
        "node": {
            "minimums": { "line": 90, "branch": 85 },
            "source": ["lib/**/*.mts", "bin/**"],
            "exclude": ["lib/generated/**"],
        },
    },
}
```

## Not the fix

- Lowering `minimums` or `fileMinimums` to clear a finding. A lower explicit floor
  is a reviewed base-level exception, never a branch tweak.
- Adding a file to `exclude` to hide a real gap; the reason must say what the
  file is, not that it was inconvenient.
- A `/* c8 ignore */` comment around the untested branch, or deleting an export
  so the line disappears.
- A `legacyCodebase` migration that points downward: it stages a raise, and a
  branch-local weakening is ignored.

## Tested

- The source population and its base-owned `exclude`/`root` ratchet are part of
  the coverage standards; the coverage-command ownership decision is
  [`docs/decisions/coverage-command-ownership.md`](../decisions/coverage-command-ownership.md).
- This doc's nudges resolve through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
