---
Area: decisions
Keywords: regex, policy, escaping, mutation testing, trial, regex density, census
Summary: No new regex gate rule: the measured cost is unescaped interpolation, not regex syntax. One shared escapeRegex/identifierPattern sits in runtime/lib, the shipping data fragments route through it, a census self-audit test pins the population, and R2–R4 were rejected on measured noise or undecidability.
---

# Regex policy: one escaper, no new rule

_2026-12-11. Outcome of the trial planned in
`~/.opencode/plan/defined/PLAN_regex-policy-trial.md`; phase records live in
the knowledge lake (`projects/defined/2026-12-11_regex-policy-trial-p0.md`,
`-p1.md`, `-p2-p4.md`)._

## Decision

- **Do not add a regex policy gate rule.** The existing floors stay:
  `house/regex-density`, `regexp/no-super-linear-backtracking` and
  `regexp/no-super-linear-move`.
- **Adopt one shared escaper.** `runtime/core/regex-escape.mts` exports
  `escapeRegex(value)` and `identifierPattern(value)`; `runtime/steps/workflow.mts`
  re-uses the former for `escapeRegexPath`, and the nine shipping sites that
  interpolate a name or captured identifier route the fragment through one of
  them. `identifierPattern` is the whole-identifier form: `$` is an identifier
  character but not a word character, so `\b$name\b` never matches.
- **Keep the census as an audit tool, with one self-check.** `tools/regex-trial/census.sh`
  and `runtime/lib/regex-trial/` stay report-only; `runtime/lib/regex-trial/self-audit.test.mts`
  runs the detectors over the repository's source files and asserts the
  population of unescaped interpolations is exactly the documented fragments,
  so a new site fails the suite rather than waiting for a human to run the
  script.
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
  constructors. Ten interpolate data and two interpolate compiled grammar:
  `runtime/core/glob.mts` (glob source) and `runtime/steps/naming.mts`
  (`SEGMENT`). The tenth data fragment is the literal ESC character in
  `runtime/steps/workflow.mts`: it is data, not grammar, but escaping it is a
  no-op because ESC has no regex meaning. Nine of the ten data sites needed the
  escaper.
- **A `$` is an identifier character, not a word character.** Four TypeScript
  sites judge an identifier whole (`rules.mts`: the matrix const, both clause
  rules, the catch-flag test), so `\b${name}\b` cannot match a name that starts
  or ends with `$`. They use `identifierPattern`, and the catch-flag scan uses
  the same lookaround. The C# sites (`BOOL_CLAUSE`, `[MemberData(nameof(X))]`)
  and the Cobertura attribute reader cannot receive a metacharacter; they keep
  the escaper for one uniform policy.
- **The fix is pinned.** 36 helper tests, five site fixtures carrying a
  `$`-bearing name (matrix const, generator, clause name, clause coverage,
  catch flag), and the census self-audit test. Removing the escaper from any
  pinned site, or adding an unescaped shipping interpolation, fails the suite.
- **R3 cannot be decided syntactically.** Thirteen shipping literals carry a
  four-or-more word alternation: four C# attribute and modifier lists in
  `declarations.mts`, credential names in `opencollection.mts`, and eight verb
  lists in `rules.mts` (assertion, process and cleanup verbs). The detector
  reports zero because each list is bound to a constant and the call site reads
  `usage: "other"`; a binding-flow rule would face all thirteen, and each is
  embedded in a larger fixed grammar.
- **R4's findings are legitimate.** Fifteen shipping literals carry two or more
  captures; the detector reports five because the others are bound to constants,
  so a call-site classifier cannot see the extraction. All fifteen are fixed
  wire formats (`declarations.mts` focused-test flags, `opencollection.mts` YAML
  fields, `node-coverage.mts` lcov `DA`/`BRDA` lines, `shell.mts`,
  `typecheck.mts`, `yaml.mts`, `dotnet-coverage.mts`, `ratchet.mts`,
  `discovery.mts`, `suppression.mts`); tokenising them would add a state machine
  and lose the format's shape. The five reported and the ten bound sites are the
  same judgement.
- **The control arm does not rescue the case for more tests.** A scoped
  mutation baseline on `runtime/lib/test-review/rules.mts` (2,950 mutants,
  2,431 killed, 29 timeout, 433 survived, 57 no coverage, 83.39% total) moved
  by only five kills after 20 adversarial determinism/whitespace rows
  (428 survived, 83.56%); Regex survivors fell 128 → 123. The residual is
  spread over ~20 rules at two to five mutants each, so a full campaign is
  large and still leaves semantic mutants. The run predates the escaper
  adoption: at HEAD the module instruments 2,948 mutants and yields 427
  survivors with Regex survivors unchanged at 123. The scoped test set is not
  the literal import closure (four test files reach `rules.mts` from outside
  `runtime/lib/test-review/`), but running the full closure kills no additional
  mutant — measured, not assumed.
- **No cold ESLint baseline.** `--timings` reported the cached step (22 ms, 178
  cache hits), so a runtime delta is not measurable without clearing the shared
  cache; the decision does not add a rule, so the criterion is moot.

## Inferred

- Adding a rule for a heuristic allowlist is a maintenance liability: the
  name-based escaper check cannot distinguish data from pattern source, and it
  would need a permanent allowlist that decays as new grammars appear. The
  detector also cannot decide a concatenated or whole-variable pattern from the
  call site without recording the argument as a fragment.
- The reusable unit is the escaper and the census, not a prohibition. The
  helper is testable once and corrects a real defect at every call site.
- Enforcement belongs in this repo's suite, not in a consumer rule: the defects
  were in the gate's own scanners, the gate cannot classify a consumer's
  pattern source, and a self-audit test costs one file while a rule ships the
  false positives to the whole estate.

## Tested

- `node --test runtime/core/regex-escape.test.mts` — 36 tests (every
  metacharacter, self-match, plain text, empty, and the identifier boundary
  including `$` at the start, middle and end).
- Five site fixtures in `rules.test.mts` carry a `$`-bearing name; four failed
  before the identifier boundary and the fifth pins the existing escape.
- `node --test runtime/lib/regex-trial/*.test.mts` — the census records a
  non-template argument as one fragment, and the self-audit test reports four
  documented exemptions. Adding an unescaped site fails it.
- `./runtime/comply.sh --check-only` → `{"status":"compliant"}`; 2,049 tests
  pass.
- Mutation: `setups.trial` in `tools/mutation/mutation-harness.config.json`
  (`mutation-harness audit --setup trial`), 2,950 mutants, 3 m 29 s;
  after the control-arm rows 3 m 25 s, 83.56% / 85.21%. A later run on the
  pre-review head: 2,948 mutants, 83.58% / 85.23%, 427 survivors, Regex
  survivors 123.
- The census after the fix reports two compiled grammar fragments, one literal
  ESC fragment and one deliberate falsification row; no shipping data site.

## Failed approaches

- A JS runner under `tools/` (0% coverage, `tools/**` exclusion ignored by the
  gate's base-config ratchet).
- R2 as a rule (90 one-liners), R3 as a syntax rule (zero reported against
  thirteen bound lists), R4 as a rule (five reported against fifteen legitimate
  formats).
- A rule built on the R1 detector as first written: the census recorded no
  fragment for a non-template argument, so `new RegExp("\\b" + name + "\\b")`
  passed silently. The argument is now one fragment and the detector judges it.
- Blanket tokenising of multi-capture literals.

## Open questions

- Should the census record the two compiled-grammar fragments as facts (a
  `grammar` flag) rather than the self-audit table? The ESC site proves the fact
  is per fragment: it is data whose escape is a no-op, not grammar.
- Does the shared escaper change any consumer behaviour? The module is baked,
  but no rule ships, and the call sites are all in this repo; the consumer
  benefit is the scanners judging `$`-named identifiers correctly.
- `RegExp.escape` is available at runtime (Node 26) but absent from the
  TypeScript 5.9 typings, so it needs an ambient declaration and would change
  the gitleaks allowlist bytes; revisit when the typings land.
