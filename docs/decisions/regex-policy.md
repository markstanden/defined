---
Area: decisions
Keywords: regex, policy, escaping, mutation testing, trial, regex density, census
Summary: No new regex gate rule: the measured cost is unescaped interpolation, not regex syntax, so one shared escapeRegex helper now sits in runtime/lib and the nine data-fragment sites use it; R2–R4 were rejected on measured noise or undecidability, and the census stays as an audit tool.
---

# Regex policy: one escaper, no new rule

_2026-12-11. Outcome of the trial planned in
`~/.opencode/plan/defined/PLAN_regex-policy-trial.md`; phase records live in
the personal lake (`projects/defined/2026-12-11_regex-policy-trial-p0.md`,
`-p1.md`, `-p2-p4.md`)._

## Decision

- **Do not add a regex policy gate rule.** The existing floors stay:
  `house/regex-density`, `regexp/no-super-linear-backtracking` and
  `regexp/no-super-linear-move`.
- **Adopt one shared escaper.** `runtime/lib/regex-escape.mts` exports
  `escapeRegex(value)`; `runtime/steps/workflow.mts` re-uses it for
  `escapeRegexPath`, and the nine shipping sites that interpolate a name or
  captured identifier route the fragment through it.
- **Keep the census as an audit tool.** `tools/regex-trial/census.sh` and
  `runtime/lib/regex-trial/` stay report-only; nothing in the gate runs them.
- **R2–R4 are review guidance, not rules.** Measured rejection, below.

## Facts

- **The dense-literal population is healthy.** At the adoption commit, 960
  sites across 180 files: 931 literals, 29 constructors (all interpolated).
  Ten literals score over the density budget and all ten are named grammar
  homes; none is inline. The population includes the trial's own tooling.
- **Inline literals are not hidden grammars.** 90 shipping literals are inline
  and 143 named (233 shipping literals); the inline set is one-liners (`\s+`,
  `^\d+$`-shaped). A path allowlist (R2) would flag all 90 and buy nothing.
- **The real defect is unescaped interpolation.** R1 found 12 shipping
  constructors. Hand classification: nine interpolate data (an identifier or a
  captured name) and are true positives; three interpolate pattern source
  (`runtime/lib/glob.mts` compiled glob source, `runtime/steps/naming.mts`
  `SEGMENT`, `runtime/steps/workflow.mts` the literal ESC character) and are
  false positives for a blanket rule.
- **R3 cannot be decided syntactically.** Word lists exist, but they are bound
  to constants and tested in other functions; a call-site classifier sees
  `usage: "other"` and reports zero findings. The rule would need binding/taint
  flow.
- **R4's findings are legitimate.** Five shipping multi-capture extractions
  (`declarations.mts` focused-test flags, `opencollection.mts` YAML fields,
  `node-coverage.mts` lcov `DA`/`BRDA` lines) are each the clearest reading of
  a fixed wire format; tokenising them would add a state machine and lose the
  format's shape.
- **The control arm does not rescue the case for more tests.** A scoped
  mutation baseline on `runtime/lib/test-review/rules.mts` (2,950 mutants,
  2,431 killed, 29 timeout, 433 survived, 57 no coverage, 83.39% total) moved
  by only five kills after 20 adversarial determinism/whitespace rows
  (428 survived, 83.56%); Regex survivors fell 128 → 123. The residual is
  spread over ~20 rules at two to five mutants each, so a full campaign is
  large and still leaves semantic mutants.
- **No cold ESLint baseline.** `--timings` reported the cached step (22 ms, 178
  cache hits), so a runtime delta is not measurable without clearing the shared
  cache; the decision does not add a rule, so the criterion is moot.

## Inferred

- Adding a rule for a heuristic allowlist is a maintenance liability: the
  name-based escaper check cannot distinguish data from pattern source, and it
  would need a permanent allowlist that decays as new grammars appear.
- The reusable unit is the escaper and the census, not a prohibition. The
  helper is testable once and corrects a real defect at every call site.

## Tested

- `node --test runtime/lib/regex-escape.test.mts` — 24 tests (every
  metacharacter, self-match, plain text, empty).
- `./runtime/comply.sh --check-only` → `{"status":"compliant"}` after the
  nine-site change; the affected suites (rules, declarations, dotnet-coverage,
  workflow) pass 502 tests.
- Mutation: `tools/mutation/stryker-trial.conf.json`, 2,950 mutants, 3 m 29 s;
  after the control-arm rows 3 m 25 s, 83.56% / 85.21%.
- The census after the fix reports the three pattern-source sites and no
  shipping data site.

## Failed approaches

- A JS runner under `tools/` (0% coverage, `tools/**` exclusion ignored by the
  gate's base-config ratchet).
- R2 as a rule (91 one-liners), R3 as a syntax rule (zero findings, needs
  binding flow), R4 as a rule (five legitimate formats).
- Blanket tokenising of multi-capture literals.

## Open questions

- Should the three pattern-source sites be marked in the census record (a
  `grammar` flag) so a future rule can allowlist them by fact rather than by
  name?
- Does the shared escaper change any consumer behaviour? The module is baked,
  but no rule ships, and the call sites are all in this repo.
