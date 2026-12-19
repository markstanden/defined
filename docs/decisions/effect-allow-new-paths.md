---
Area: decisions
Keywords: purity, effect-adapter, effect frontier, allow, ratchet, base inventory, adapters, new path
Summary: The ratchet honours a branch's purity.effects.allow entry for a path absent from the base file inventory, so an adapter can be added in the same PR as its entry while base-tracked paths stay base-only.
---

# An allow entry for a new path applies on the branch

A PR could not declare a new `purity.effects.allow` adapter: the ratchet kept
only base allow entries, and CI compares against the PR base. The first
reference-first ports-and-adapters slice adds adapter modules in a branch, so
the declaration has to be allowed there without weakening existing files.

## Facts

- `runtime/lib/ratchet.mts` `mergeAllow()` keeps the base entry for each
  base-tracked path (narrowing or removal applies, a new capability is ignored)
  and now appends a working entry whose path is absent from the base file
  inventory. A null or omitted inventory keeps every working-only entry ignored
  (`runtime/lib/ratchet.mts:671`, `:945`).
- `runtime/lib/config.mts:477` passes `baseFileInventory()` into `ratchetConfig`;
  `openRatchet()` populates the inventory before `loadConfig()` runs
  (`runtime/lib/ratchet-run.mts:95`).
- The new entry is honoured only when its path is absent from the base
  inventory. A base-tracked path with a new exemption is still ignored, and
  removal and narrowing are unchanged.
- `ignoredRatchetConfig` reports the ignored existing-path allow entries with
  path, working and effective capabilities, and the ratchet notice names the
  path and both capability lists: a base-tracked path keeps base capabilities,
  while a new adapter file path (absent from the base inventory) takes the new
  capability on the branch (`runtime/lib/ratchet.mts`,
  `runtime/lib/ratchet-run.mts`).
- The policy table in the header now states the rule
  (`runtime/lib/ratchet.mts:44`).

## Decision

A working `allow` entry applies when its path is not in the base file
inventory; paths in the base inventory stay base-governed. The base file
inventory is the existing authority for new-vs-existing files. Accepted
ceiling: paths are the identity the ratchet knows, so a branch could rename an
allowed base file to a new path and declare wider effects there;
`defined/adapter-surface` and review remain, with no rename detection in this
slice.

## Tested

- `node --test runtime/lib/ratchet.test.mts runtime/lib/config.test.mts`:
  a new path entry applies with an inventory naming other paths; a new
  capability or exemption for a base-tracked path is ignored; a null or omitted
  inventory ignores new entries; `loadConfig` threads the registered inventory
  in both directions.
- `./runtime/comply.sh --timings` at `2726a4c`: `{"status":"compliant"}`
  with the 28 grandfathered findings unchanged (24 in `runtime/comply.mts`, 4
  in `standards/eslint.config.mjs`).

## Open questions

- Whether a branch renaming an allow-listed base file should be detected before
  a shape rule lands; the accepted ceiling above defers it to review.
