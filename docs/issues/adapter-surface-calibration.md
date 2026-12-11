---
Area: issues
Keywords: adapter-surface, purity.effects, effect adapter, calibration, false positive, reach model, parameter defaults, mutation survivors, coverage floor, round 4, WS3
Summary: The measured calibration of the planned defined/adapter-surface rule against this repo: three reach-model corrections took 58 findings to 31 to 16, and five committed moves took 16 to 11. Records the corrections (effect-import bindings, cross-adapter forwarding, parameter defaults), the remaining exports, and why the rule is prototyped but unregistered.
---

# defined/adapter-surface: the calibration, in numbers

## Facts

- The planned rule: every export of a file listed in `purity.effects.allow`
  must reach one of that file's declared capabilities. Its claim is that an
  effect adapter is wiring, so a pure export inside one is behaviour escaping
  the per-file coverage floor (the round-4 evidence: exempt adapters held about
  29% of system-config's mutation survivors).
- **The rule is implemented and measured, but not shipped.** Registering it
  reds this repo until its own adapters are clean, and the clean-up is a
  sequence of moves, not a migration. The source is parked outside the repo in
  the round-4 plan directory (`adapter-surface.mjs.txt`) rather than left in
  the tree as dead code.
- First run against this repo: **58 findings** across 14 of its 16 adapters.
- **Correction 1 -- effect-import bindings.** A name bound from an effect
  built-in (`readFile` from `node:fs/promises`) reaches that capability when
  it is used. Counting only effect _nodes inside the body_ made every export of
  an fs-importing adapter a false positive. 58 to 47.
- **Correction 2 -- cross-adapter forwarding.** A call to a name imported from
  _another_ declared adapter forwards to wiring that file owns (`lib/git.mts`
  calling `lib/proc.mts`). 47 to 31.
- **Correction 3 -- parameter defaults.** Walking a function's `body` only
  missed effects in its parameter defaults (`env = process.env`,
  `readFileSyncFn = readFileSync`), which is how this repo's adapters take
  their seams. Walking the whole function node cleared `agents-block`,
  `eslint-example`, `base-tree`, `resolveCacheDir`, `hashFile` and
  `partitionByHash` with no code moved. 31 to 16.
- **Adoption so far:** `config.mts` 10 exports into `config-parse.mts` +
  `base-session.mts` (`3fda23c`); `lib/proc.mts` 2 into `lib/proc-result.mts`
  and `cache.mts` 3 into `runtime/lib/cache-metrics.mts` (`6f9d21b`).
  16 to 11.
- **Remaining 11:** `ctx.parseCommand`, `explain.renderExplanation`,
  `fixture.{broken,clean}FixtureFiles`,
  `node-packages.{filterPackageJsons,packageLabel,packagesToRestore,resolvePackageDir}`,
  `property-seed.resolveSeed`, `scratch.treeChanged`, `timings.createTimings`.
- **Known ceiling:** a default argument that _references_ an effectful local
  without calling it (`sink = writeToStderr`) is unread, so
  `timings.createTimings` reports although it wires stderr. Its honest remedy
  is a why-note, not a move.

## Inferred

- Most of the original 58 were model defects, not debt: 42 vanished to three
  corrections. Only 16 survived as real pure exports, a much smaller adoption
  than the first run suggested.
- The same three corrections will matter for every consumer: each of the six
  pins its own adapters, and any one that delegates across adapters or takes
  its effects through defaults would otherwise collect false positives.
- A calibration run on the six consumers should be done with these corrections
  in place before the pin, and its distribution recorded per consumer.

## Tested

- The effect classifier was extracted from `effectAdapterRule` into
  `effectClassifier` (`123fd4a`, `18dc9d4`); the five-case purity fixture still
  passes, including the effect-frontier case that pins undeclared effects, the
  computed-key double report and the dead declaration.
- After the five moves: `node --test` 1887 pass, `./runtime/comply.sh
--check-only` gives `compliant` at `6f9d21b`.
- Each count above is a `comply --check-only` run with the rule temporarily
  registered and `PURITY_RULES` widened; the registration was reverted so the
  tree stayed green.

## Open questions

- Is a why-note acceptable for an adapter export that is genuinely wiring
  through a default (`timings.createTimings`), or should the model follow
  references to effectful locals?
- Does the rule need a deliberate opt-in per repo rather than "every file in
  `purity.effects.allow`", given that adoption is a refactor rather than a
  migration?
