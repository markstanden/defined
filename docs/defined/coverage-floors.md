---
Area: defined
Keywords: coverage/line, coverage/branch, coverage/function, coverage/source, coverage/fileMinimums, coverage floor, lcov, cobertura, source population, adapter exemption
Summary: Run `defined explain coverage/line` for the rule and its owner; this doc is the preferred way to make a source file reachable and tested rather than lowering the floor.
---

# coverage floors: make the file reachable, not the floor lower

> **Rule and owner:** run `defined explain coverage/line`, then
> `defined explain coverage/fileMinimums.line` (and the branch, function and
> source siblings). This doc is the remedy, not the rule text.

## Facts

- The gate reads `coverage/lcov.info` (Node) and `coverage.cobertura.xml`
  (C#) at fixed paths and checks the configured minimums.
- `coverage/source` makes the source population explicit: every tracked file
  matching a selector must appear in the report or be named in `exclude`, so a
  new module cannot escape the denominator by being absent.
- An effect adapter declared in `purity.effects.allow` is exempt from the
  per-file floor; the aggregate still counts it. The exemption is for the
  uncovered wiring, not for a large orchestrator.
- The contract is [`standards/coverage.md`](../../standards/coverage.md).
- Rules in this family: `defined explain coverage/branch`,
  `defined explain coverage/function`, `defined explain coverage/source`,
  `defined explain coverage/fileMinimums.branch`,
  `defined explain coverage/fileMinimums.function`.

## The preferred move

Ask **why the line is not covered**, in this order:

1. **A real test gap.** The module has a decision no test drives. Add the test;
   a total result (one return per outcome) makes one test per branch obvious.
2. **An effect adapter.** The file is thin wiring; declare the effect in
   `purity.effects.allow` and cover it with one integration test. Keep the
   adapter small, or it is both an over-broad effect owner and an escape from
   the per-file floor.
3. **Generated or vendored code.** Declare it in `exclude` with a reason. An
   exclusion is a reviewed base-level change; the ratchet ignores a branch's new
   ones.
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
