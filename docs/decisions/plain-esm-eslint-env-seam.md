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

- `standards/eslint.config.mjs:42` imports `read` from `./eslint-env.mjs`; the
  config runs both inside the image and as a seeded copy beside a consumer's
  config, importing only sibling `.mjs` modules and bare packages
  (`runtime/core/eslint-config.mts:18-26` `SEEDED_ESLINT_FILES`,
  `runtime/steps/eslint.mts:1436` house-module hash).
- Its `DEFINED_ESLINT_*` overrides are forwarded by the eslint step
  (`runtime/steps/eslint.mts:564-601` `houseConfigEnv`) and documented in
  `standards/node-eslint.md:57-99`; removing the environment carrier would
  change the consumer contract.
- `standards/eslint-env.mjs:18-20` is a minimal plain-ESM module with one
  exported `read({ name })` function and one capability: `env`. Its allow
  entry is `"standards/eslint-env.mjs": ["env"]` (`.defined.json:75`).
- A `standards/` file is inside `purity.effects.scope` (`.defined.json:57-62`
  `standards/*.mjs`). Importing `runtime/lib/adapters/env.mts` is impossible
  in the shipped copy: the runtime TypeScript module is not seeded beside the
  consumer's ESLint config (`runtime/core/eslint-config.mts:18-26`), and the
  baked config resolves siblings within `standards/`.
- Every other Phase 4 entry was burned by moving its consumer onto a TypeScript
  adapter; the working allow map now lists only capability adapters, the host
  `lib/{git,paths,proc}.mts` adapters and this facade (`.defined.json:64-79`).

## Decision

Keep `standards/eslint-env.mjs` as the **sanctioned plain-ESM adapter seam** and
retain its single `env` allow entry. It already satisfies the frontier's intent:
one capability, one thin function, one shipped file. Do not rename it (the
seeded file name is part of the consumer layout and house-module cache hash)
and do not add a second plain-ESM allow entry: any new environment read needed
by shipped standards modules routes through this facade.

Accepted ceiling: the facade is the sole shipped plain-ESM (`standards/`)
allow entry; the host `lib/{git,paths,proc}.mts` entries are pre-existing
shared TypeScript adapters (`.defined.json:65-67`). If the override carrier ever
stops being environment variables, delete the facade and its entry with that
contract change.

## Tested

- `runtime/lib/eslint-env.test.mts:20-69` pins present, empty-string and
  absent values on the live process environment (3 pass / 0 fail).
- `./runtime/comply.sh` keeps the allow entry effective and the
  `defined/effect-adapter` / `defined/pure-module` checks green on this branch.

## Open questions

- None.
