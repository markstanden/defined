---
Area: decisions
Keywords: mutation testing, shape gates, eslint rules, legacyCodebase, per-finding migration, boolean flag, duplicate conditionals, optional spread, regex density, temp cleanup, temp cleanup missing
Summary: The 2026-12-10 shape-rule PR ships house/no-boolean-flag, duplicate-conditionals, optional-spread-duplication and regex-density in the house ESLint config, and the temp-cleanup pair in test-hygiene. An ESLint migration grandfathers a finding derived by linting the materialised base tree (keyed `path:rule:<trimmed source line>` since the WS0 supersession), and a new finding, file or rule fails; a stale or past-due migration is a finding.
---

# Mutation shape rules shipped: the per-finding ESLint migration

_2026-12-10. Implementation record for the rulebook phases 3–4; the contract is [`standards/node-eslint.md`](../../standards/node-eslint.md) and [`standards/testing/test-review.md`](../../standards/testing/test-review.md). The estate decision is `decisions/mutation-shape-gates-gated-with-migrations.md` in the knowledge lake. The finding identity recorded below is superseded by [`migration-identity-by-source-line.md`](migration-identity-by-source-line.md): `path:rule:<trimmed source line>` with a per-key count._

## Facts

- **An ESLint rule cannot exempt a base file.** A file-level exemption would let a new flag in an existing file pass. The eslint step therefore lints the materialised base tree once with the same baked config and toolchain, derives a key per finding (`path:line:column:rule`), and filters the working findings. A key present at the base, before the due date, is grandfathered; a new line, column, file or rule fails. A migration with no matching base finding is stale; a past-due migration grandfathers nothing.
- **The rule stays pure; the step owns the policy.** An ESLint rule cannot see the base tree, write a `.defined.json` diagnostic, or run the base lint. The shared helper is `runtime/core/eslint-migration.mts`; the rule modules only report.
- **The base run uses the baked config for every consumer.** A seeded consumer stages a gate-owned rule, so the gate's own toolchain derives its legacy set. A repo-owned config governs itself and sees no migration.
- **The cache stores raw findings.** Migration filtering happens after the per-file cache merge, so a base change or a removed migration is never masked by a cached verdict. The base-tree lint itself is cached under base commit, tool pin, rule code and policy (2026-12-16) and only reruns when that identity changes.
- **`house/no-boolean-flag`** flags a shipping-code boolean parameter read in a condition. Stored/forwarded booleans are data, an inline call-argument callback is exempt, and class methods, constructors and TypeScript parameter properties are judged. A parameter stored on `this` and read in a condition in the same class reports through the property; a literal assignment stays silent, as does a computed read, an alias or a nested class.
- **`house/duplicate-conditionals`** flags a **composite** condition (`&&`/`||`) occurring three or more times in a file, from the second occurrence. The first pass without the threshold found 206 findings in `defined` — ordinary guards repeated across parser visitors, not debt. The composite-plus-three threshold leaves three conditions (15 occurrences of `raw is absent`, and two others) and is the calibrated rule.
- **`house/optional-spread-duplication`** flags `...(x !== undefined ? { x } : {})` from the second occurrence in a file; the consequent must be one shorthand object and the alternate empty.
- **`house/regex-density`** scores alternations, optional quantifiers and classes; over 6 reports. A dense literal bound to a named constant, class property or array table is a grammar home and is exempt: only an **inline** dense literal reports. All nine dense literals in `defined` were named parser grammars, so the inline-only rule cleared the gate without changing them.
- **`test-hygiene/temp-cleanup-after`** flags a direct `mkdtemp`/`mkdtempSync` in a test whose only cleanup is a file-level `after()`/`afterAll()`. A try/finally, `t.after`, or `afterEach` is prompt; a why-note records a suite-shared root.
- **`test-hygiene/temp-cleanup-missing`** flags the same direct creation with no prompt cleanup anywhere: no removal in the test body, no `t.after` in the test, no `afterEach` that removes the root. The after-only shape stays the sibling rule, so a file-level after hook that cleans keeps this one silent; the why-note and helper ceiling are the same.
- **Review-only stays explicit.** Non-total results, the CLI shell budget and the data-table contract are not gated: a lexical non-total detector would flag legitimate void helpers, the gate's own 2,673-line CLI has no safe budget inside the PR, and no data-vs-behaviour classifier exists. The status is documented in `standards/testing/mutation-friendly.md`; the proposed detectors stay in the plan.

## Inferred

- A per-finding key that includes the line is deliberately strict: a line shift above a legacy finding un-grandfathers it. That is the same friction as a rename and is accepted; a content-addressed key would let a second identical flag ride a legacy one.
- Performance is bounded by the migration's lifetime: the base lint runs only when a `house/*` toggle migration is declared. A repo with no migration pays nothing.
- The duplicate-conditional threshold is a calibration, not a universal law. A repo whose parser repeats a composite condition twice may still want the predicate; the rule deliberately does not force it.
- Named-home exemption is the right shape for a parser grammar. Extracting alternatives to a dynamic `new RegExp` list would hide the grammar from the reader and from the regexp floor.

## Tested

- `defined` 2026-12-10: `node --test` 1848 pass; `./runtime/comply.sh --check-only` and `./runtime/comply.sh` both `{"status":"compliant"}` on `mutation-friendly-shape-rules` at `209274e`.
- Coverage of the new rule modules is above the repo's 90/90 file floor: `standards/no-boolean-flag.mjs` 98% line / 94% branch, `duplicate-shapes.mjs` 99% / 95%, `regex-density.mjs` 99% / 95%, 100% of functions in each.
- Red-first tests pin: a base finding grandfathered, a new line/new file/past-due/stale failing, a missing owner rejected by the schema, cached findings filtered, parameter properties and destructured booleans, duplicate-shape boundaries, and after-only cleanup.
- `defined`'s own shipping code had six boolean flags; four were refactored at the caller (`bootstrapCheck`, `timings`, `eslintEnabled`, `repoWritable`) and two were test-scaffolding flags in `runtime/test-helpers.mts`, exempt with the test-support file pattern.

## Failed approaches

- Exempting a base file, or a committed allow-list: both let a new finding ride an old exemption.
- A file-level duplicate-conditional rule without the composite threshold: 206 findings, almost all ordinary repeated guards.
- Reporting every dense regex: nine legitimate, commented parser grammars in `defined`; the remedy (a dynamic `new RegExp` list) is worse than the literal.
- Gating non-total results lexically: it flags ordinary void helpers and needs a type-aware result oracle.

## Open questions

- The consumer distributions (files, counts, false positives) are recorded at the rollout pin bump, not in this PR; each consumer gets a named, dated migration or a refactor.
- The CLI shell budget needs a per-repo calibration before it can gate; the 2,673-line `test-review-cli` is the first data point.
- A type-aware non-total-result detector (or a total-result type convention) is the prerequisite for gating that candidate.
