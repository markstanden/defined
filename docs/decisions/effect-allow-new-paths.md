---
Area: decisions
Keywords: purity, effect-adapter, effect frontier, allow, ratchet, base inventory, base scope, adapters, new path, scope widening
Summary: The ratchet honours a branch's purity.effects.allow entry for a path absent from the base file inventory or outside the base frontier's scope, so an adapter or a newly judged existing file can be declared in the same PR while base-scope paths stay base-only.
---

# An allow entry for a new path applies on the branch

A PR could not declare a new `purity.effects.allow` adapter: the ratchet kept
only base allow entries, and CI compares against the PR base. The first
reference-first ports-and-adapters slice adds adapter modules in a branch, so
the declaration has to be allowed there without weakening existing files.

## Facts

- `runtime/core/ratchet.mts` `mergeAllow()` keeps the base entry for each
  base-tracked path inside the base frontier's scope (narrowing or removal
  applies, a new capability is ignored) and now appends a working entry whose
  path is absent from the base file inventory or outside the base frontier's
  scope. A null or omitted inventory keeps every working-only entry ignored
  (`mergeAllow()` and `newAllowEntries()`).
- `runtime/lib/config.mts:477` passes `baseFileInventory()` into `ratchetConfig`;
  `openRatchet()` populates the inventory before `loadConfig()` runs
  (`runtime/lib/ratchet-run.mts:95`).
- The entry is honoured when its path is absent from the base inventory or
  outside the base frontier's scope. A path already inside the base frontier
  with a new exemption is still ignored, and removal and narrowing are
  unchanged.
- `ignoredRatchetConfig` reports the ignored existing-path allow entries with
  path, working and effective capabilities, and the ratchet notice names the
  path and both capability lists: a base-tracked path inside the base scope
  keeps base capabilities, while a new adapter file path or a path outside the
  base scope takes the new capability on the branch (`runtime/core/ratchet.mts`,
  `runtime/lib/ratchet-run.mts`).
- The policy table in the header now states the rule
  (`runtime/core/ratchet.mts`).

## Decision

A working `allow` entry applies when its path is not in the base file
inventory or is outside the base frontier's scope; paths already inside the
base frontier stay base-governed. The base file inventory and base scope are
the existing authority for new-vs-existing files and newly judged files.
Accepted ceiling: paths are the identity the ratchet knows, so a branch could
rename an allowed base file to a new path and declare wider effects there;
`defined/adapter-surface` and review remain, with no rename detection in this
slice.

## Tested

- `node --test runtime/core/ratchet.test.mts runtime/core/audit.test.mts
  runtime/lib/ratchet-run.test.mts`: a new path entry applies with an
  inventory naming other paths; a base-tracked path newly brought inside the
  working scope takes its first allow entry; a new capability or exemption for
  a base-scope path is ignored; a null or omitted inventory ignores new
  entries; `loadConfig` threads the registered inventory in both directions.
  Audit masks plain JS/TS strings, templates and regex literals, so a marker
  inside fixture data is not reported as code, while other languages and JSX
  keep raw lines.
- `./runtime/comply.sh --timings` at `2726a4c`: `{"status":"compliant"}`
  with the 28 grandfathered findings unchanged (24 in `runtime/comply.mts`, 4
  in `standards/eslint.config.mjs`).

## Open questions

- Whether a branch renaming an allow-listed base file should be detected before
  a shape rule lands; the accepted ceiling above defers it to review.
