---
Area: issues
Keywords: adapter-surface, purity.effects, effect adapter, calibration, false positive, reach model, parameter defaults, mutation survivors, coverage floor, round 4, WS3
Summary: The measured calibration of defined/adapter-surface against this repo: three reach-model corrections took 58 findings to 47 to 31 to 16, two later corrections cleared individual false positives, committed moves cleared the rest, and the rule is registered with this repo at zero findings. Records the corrections (effect-import bindings, cross-adapter forwarding, parameter defaults, type-only specifiers, callback-argument references), the moves, and the known ceiling.
---

# defined/adapter-surface: the calibration, in numbers

## Facts

- The planned rule: every export of a file listed in `purity.effects.allow`
  must reach one of that file's declared capabilities. Its claim is that an
  effect adapter is wiring, so a pure export inside one is behaviour escaping
  the per-file coverage floor (the round-4 evidence: exempt adapters held about
  29% of the dotfiles consumer's mutation survivors).
- **The rule is implemented, measured and now registered** as
  `defined/adapter-surface` beside `defined/effect-adapter`. Registration waited
  until this repo's own adapters were clean: the clean-up is a sequence of
  moves, not a migration. The measured source was parked outside the repo in
  the round-4 plan directory (`adapter-surface.mjs.txt`) so it was not dead
  code while unregistered.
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
- **Adoption complete:** the last 11 moved into `argv.mts`,
  `explain-render.mts`, `fixture-files.mts`, `node-package-plan.mts`,
  `property-seed-resolve.mts` and `tree-snapshot.mts`; `createTimings` keeps a
  why-note for its default-argument seam. 11 to 0.
- **Correction 4 -- type-only specifiers.** A `type` specifier inside a runtime
  import (`import { run, type CommandResult }`) was counted as an effect name
  like the value bindings, so an export that merely mentioned the type read as
  wiring. It shielded `detail` — a pure forwarding alias — in
  `runtime/lib/node-packages.mts`. Type-only specifiers now bind nothing; the
  alias was deleted in favour of `failureDetail`. The purity fixture pins the
  case with a signature that names another adapter's type.
- **The last 11 before the final moves:** `ctx.parseCommand`,
  `explain.renderExplanation`, `fixture.{broken,clean}FixtureFiles`,
  `node-packages.{filterPackageJsons,packageLabel,packagesToRestore,resolvePackageDir}`,
  `property-seed.resolveSeed`, `scratch.treeChanged`, `timings.createTimings`.
- **Known ceiling:** a default argument that _references_ an effectful local
  without calling it (`sink = writeToStderr`) is unread, so
  `timings.createTimings` reports although it wires stderr. Its honest remedy
  is a why-note, not a move.
- **Correction 5 — callback-argument references (2026-12-14).** A local handed
  to a call by reference (`mounts.flatMap(mountEntryProblems)`) was unread, so an
  export reaching an effect only through that callback was a false positive.
  `calledLocals` now follows an `Identifier` argument that resolves to a local
  function as well as an identifier callee; the purity fixture pins the case
  (`lib/mounts.mts`). A default-argument _reference_ stays the ceiling above.
- **Six-consumer distribution (2026-12-11, read-only `scan --full` with the
  source runtime):** the dotfiles consumer **25** findings across 10 of its 20
  declared adapters; the other five consumers **0** each, because none declares
  `purity.effects`. The dotfiles consumer holds the whole estate's exposure:
  7 in the caveman-native
  plugin, 4 in the observe-loop plugin, 3 each in epub-tools and mgsv-mods-cli,
  2 each in healthcheck-cli and observe, and 1 each in session-usage-cli,
  system-status-cli, test-review-cli and the commands plugin. All are real
  behaviour in an exempt file; the plugin seam factories may take a why-note.
- **The enforcement gap:** `legacyCodebase` migration belongs to the ESLint
  step; the purity step has no staging. A consumer with adapter findings can
  therefore not bump onto the rule without first finishing the split, unless a
  dated file-granular staging is added to purity. The dotfiles consumer keeps
  its own dated split list in its docs (due 2027-01-31).

## Inferred

- Most of the original 58 were model defects, not debt: 42 vanished to three
  corrections. Only 16 survived as real pure exports, a much smaller adoption
  than the first run suggested.
- The same three corrections will matter for every consumer: each of the six
  pins its own adapters, and any one that delegates across adapters or takes
  its effects through defaults would otherwise collect false positives.
- The six-consumer run confirmed the rule needs an adapter declaration to have
  anything to judge: the five repos without `purity.effects` are silent, so the
  calibration cost is concentrated and the adoption risk is one repo's split.

## Tested

- The effect classifier was extracted from `effectAdapterRule` into
  `effectClassifier` (`123fd4a`, `18dc9d4`); the purity fixture still
  passes, including the effect-frontier case that pins undeclared effects, the
  computed-key double report and the dead declaration.
- After the five moves: `node --test` 1887 pass, `./runtime/comply.sh
  --check-only` gives `compliant` at `6f9d21b`.
- Each count above is a `comply --check-only` run with the rule temporarily
  registered and `PURITY_RULES` widened; the registration was reverted so the
  tree stayed green while it was unregistered.
- With the rule registered and the last 11 moved: no findings on this repo,
  `node --test` 1888 pass and `comply --check-only` compliant (`c15b00d` plus
  the review fix). The purity fixture pins the adapter-surface cases: a pure
  export, a declared effect, one-hop local forwarding, a callback argument, a
  bare reference that stays unread, a shadowing parameter that is not the local
  function, a cross-adapter call, a noted seam and a type-only name.

## Open questions

- Whether the model should follow a default-argument _reference_ to an
  effectful local (the "known ceiling") remains open; callback-argument
  references were answered on 2026-12-14 (correction 5).
- Does the rule need a deliberate opt-in per repo rather than "every file in
  `purity.effects.allow`", given that adoption is a refactor rather than a
  migration?
