---
Area: decisions
Keywords: purity, pureModules, ratchet, base revision, move, stale selector
Summary: A base pureModules selector matching no working non-test JS/TS file is dropped from the effective config, so a branch can move a declared pure module in the same PR without a stale-selector error.
---

# A moved pure module leaves no stale base selector

PR #237 moved `runtime/lib/severities.mts` into `runtime/core/` and declared
`pureModules: ["runtime/core/**"]`. The base-commit ratchet unions base and
working `pureModules`, so the base exact selector survived; purity and
architecture then failed with `pureModules selector "runtime/lib/severities.mts"
matches no supported file in the git scope` against the branch that had just
moved the file. The author's `DEFINED_BASE_REF=HEAD` check missed it because CI
compares against the PR base.

## Facts

- `runtime/lib/ratchet.mts` `mergePureModules()` filters base-only
  `pureModules` selectors against the working inventory using the shared glob
  dialect and excludes test and non-JS files. Working selectors are always
  kept, so their own staleness remains a purity-step policy error. Without a
  working inventory the base selectors stay unfiltered, as before.
- `runtime/lib/config.mts` `loadConfig()` takes `workingFiles`; the purity and
  architecture steps pass their inventory. `openRatchet()` reads the working
  inventory with `trackedFiles` so its ignored-config notices compute the same
  effective config.
- Accepted ceiling: paths are the identity the ratchet knows, so a branch
  could move a pure module to an unselected path and drop the selector. That is
  the same rename ceiling recorded in `effect-allow-new-paths.md`; review
  remains, with no rename detection in this slice.

## Decision

When the working inventory is available, drop a base-only `pureModules`
selector that matches no working non-test JS/TS file, while keeping every
working selector. This lets a branch move a declared pure module and widen its
selector in one PR without carrying a stale base path.

## Tested

- `node --test runtime/lib/ratchet.test.mts runtime/lib/config.test.mts runtime/lib/ratchet-run.test.mts runtime/steps/purity.test.mts runtime/steps/architecture.test.mts` — 311 pass. All six new tests fail against the pre-fix code: the stale base selector survives, the purity and architecture steps error, and `openRatchet` reports an ignored purity change.
- `node --test 'cli/*.test.mts' 'lib/*.test.mts' 'runtime/**/*.test.mts'` — 2927 pass.
- `./runtime/comply.sh` — `{"status":"compliant"}`.

## Open questions

- Should rename-aware pure coverage land before a shape rule depends on it, or
  stay deferred to review like the effect-allow ceiling?
