---
Area: decisions
Keywords: eslint, eslintConfig, seed, ownership, drift, sidecar, baked, consumer toolchain, seed token, managed file
Summary: The ESLint config was the last gate artefact outside the seed model; it is now opt-in seeded (eslintConfig) and run through the consumer's toolchain, so a repo can see, own and refresh the floor its own lint command runs.
---

# Decision — the ESLint config is seeded like every other artefact

One ownership model: `.defined.json` `seed` names an artefact, and a named
artefact is installed, refreshed and drift-gated. The ESLint config was the one
exception, and it cost the consumer both visibility (a file it could read) and
choice (own and refresh it). This closes the exception.

## Facts

- Before this change `seed` owned five artefacts (`runtime/lib/config.mts:145-152`):
  `.editorconfig`, `.gitattributes`, `Directory.Build.props`, the AGENTS block
  and the CI workflow. The ESLint config was baked at
  `runtime/config/eslint.config.mjs` and written into a repo only as the
  git-excluded sidecar `eslint.config.defined.mjs`
  (`runtime/core/eslint-config.mts:24-30`, `runtime/lib/eslint-example.mts`).
- `eslintConfig` is now a token and `SEED_FILES` installs
  `standards/eslint.config.mjs` at the repo root. `standards/` is the
  installer's only source (`runtime/setup.mts:139-143`,
  `runtime/lib/managed-files.mts:67`), so the config moved there; the image
  still resolves its plugins from `/opt/defined/node_modules`
  (`runtime/Containerfile:55-63,168`).
- The step classifies a seeded config as its own kind: the repo's restored
  ESLint runs it, the three `DEFINED_ESLINT_*` doors are forwarded, no example
  sidecar is written, and at the time the content cache was bypassed
  (`runtime/steps/eslint.mts`). `defined explain eslint` reports house
  ownership with the `standards/` detail (`runtime/lib/explain.mts`). Since
  2026-12-16 the seeded run uses the content cache keyed by the seeded
  gate-owned files, root `package.json` and lockfiles, and the `.defined.json`
  overrides; a relative import outside the seeded files still bypasses it.
- A second root config beside the seeded one is a policy error. ESLint loads the
  first name in a fixed order, so `eslint.config.js` would win and leave the
  drift-gated copy inert (probe 2026-12-07, ESLint 10.16.0: exit 1, severity 2
  reported from the `.js` config).
- A missing config import now names the package. The real stderr is
  `Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@eslint/js' imported from …/eslint.config.mjs`
  (probe, exit 2); the previous `firstErrorLine` regex matched only `Error:`
  and degraded the message to a stack tail.
- Motivation evidence (operator-reported, not independently verified): a repo
  that wanted the floor to govern its own `npm run lint` committed a 262-line
  hand copy and re-copied it after every pin bump; two packages the copy
  imports (`@eslint/js`, `globals`) had to go into its devDependencies.
- `standards/node-eslint.md` argued the opposite ("Why baked, not seeded"). That
  section is rewritten as "Baked by default, seeded on opt-in" — the reversal is
  recorded here, not slipped past.

## Inferred

- One vocabulary is worth more than five artefacts plus an exception: a repo
  reads the same `seed` list to learn what the gate owns.
- Running the seeded file on the consumer's toolchain is the house pattern: the
  gate's tools read seeded files in place (prettier → `.editorconfig`, MSBuild →
  `Directory.Build.props`). It is also the only variant where a green gate
  proves the consumer's own `npm run lint` is green.
- The cost is deliberate and opt-in: the consumer carries the config's imports,
  so the gate's verdict depends on their ESLint and plugin versions. That
  dependency is now part of the per-file cache identity (seeded files, root
  manifest and lockfiles), rather than a reason to bypass the cache. A repo that
  does not want the cost leaves the token out and keeps the baked verdict.
- The sidecar stays for a repo-owned config without the token: it is the
  example of the floor for a repo that declined ownership. Deleting it is a
  separate simplification, not part of this decision.

## Tested

- `node --test 'cli/*.test.mts' 'lib/*.test.mts' 'runtime/**/*.test.mts'` —
  1220 pass, 0 fail on branch `eslint-config-seed` (2026-12-07).
- Seeded behaviour: `runtime/steps/eslint.test.mts` covers repo-toolchain
  execution, the env doors, no sidecar, the seeded cache identity and its
  relative-import bypass, the shadowing policy error and the missing-import
  message; `runtime/setup.test.mts` covers install, byte-identical restore and
  drift; `runtime/lib/explain.test.mts` covers the owner.
- Red-before-fix proof: the shadowing-error and missing-import tests were
  re-run against the pre-fix code and both failed (2 red), then passed.

## Open questions

- Prettier's config has the same visibility/choice gap; seed it the same way if
  a consumer asks.
- The seeded path's verdict depends on consumer plugin versions. Version skew is
  the accepted cost and is documented in the README; whether the gate should
  probe versions is open.
- Once a repo can seed the floor, the sidecar for unseeded repo-owned configs
  may no longer earn its keep. Revisit after the first seeded consumer.
