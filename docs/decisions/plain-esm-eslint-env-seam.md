---
Area: decisions
Keywords: purity, effect-adapter, effect frontier, plain ESM, eslint-env, seeded ESLint config, allow, env seam
Summary: Keep standards/eslint-env.mjs as the sanctioned plain-ESM env adapter seam for the seeded house ESLint config because that shipped config cannot import the TypeScript runtime env adapter.
---

# The seeded ESLint env facade is the plain-ESM adapter seam

The house ESLint config carries per-repo tunables as environment variables
(section "The floor" in `standards/node-eslint.md`), so the config needs one
environment read. It ships as plain ESM — baked into the image and seeded into
consumer repositories — so it cannot import the TypeScript runtime adapter.

## Facts

- `standards/eslint.config.mjs` runs both inside the image and as a seeded copy
  beside a consumer's config, importing only sibling `.mjs` modules and bare
  packages (`runtime/core/eslint-config.mts` `SEEDED_ESLINT_FILES`).
- Its `DEFINED_ESLINT_*` overrides are forwarded by the eslint step
  (`runtime/steps/eslint.mts` `houseConfigEnv`) and documented in
  `standards/node-eslint.md`; removing the environment carrier would change
  the consumer contract.
- `standards/eslint-env.mjs` is a single 16-line plain-ESM module with one
  exported `read({ name })` function and one capability: `env`. Its allow entry
  is `"standards/eslint-env.mjs": ["env"]` in `.defined.json`.
- A `standards/` file is inside `purity.effects.scope` (`standards/*.mjs`).
  Importing `runtime/lib/adapters/env.mts` is impossible in the shipped copy:
  the runtime TypeScript module is not seeded beside the consumer's ESLint
  config, and the baked config resolves siblings within `standards/`.
- The other six Phase 4 non-adapter allow entries were burned by moving their
  consumers onto the TypeScript adapters; this plain-ESM seam is the only
  entry that cannot follow that route.

## Decision

Keep `standards/eslint-env.mjs` as the **sanctioned plain-ESM adapter seam** and
retain its single `env` allow entry. It already satisfies the frontier's intent:
one capability, one thin function, one shipped file. Do not rename it (the
seeded file name is part of the consumer layout and house-module cache hash)
and do not add a second plain-ESM allow entry: any new environment read needed
by shipped standards modules routes through this facade.

Accepted ceiling: the facade is the one deliberate non-`runtime/lib/adapters`
allow entry. If the override carrier ever stops being environment variables,
delete the facade and its entry with that contract change.

## Tested

- `runtime/lib/eslint-env.test.mts` pins present, empty-string and absent
  values on the live process environment.
- `./runtime/comply.sh` keeps the allow entry effective and the
  `defined/effect-adapter` / `defined/pure-module` checks green on this branch.

## Open questions

- None.
