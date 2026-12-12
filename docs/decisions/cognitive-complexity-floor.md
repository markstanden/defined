---
Area: decisions
Keywords: eslint, cognitive complexity, S3776, Campbell, in-house rule, seed eslintConfig, corpus, dominance, complexity floor
Summary: Added an in-house cognitive-complexity rule to the house ESLint floor at 10 — the paper's metric, a committed corpus, an offline dominance check, a multi-file seed token, a schema door and a cache identity.
---

# The cognitive-complexity floor

The house ESLint floor has a cyclomatic ceiling but no cognitive one. A miss in a TypeScript database seeding engine showed the gap: a function at cyclomatic 8 (gate green)
scored 16 on Sonar's `typescript:S3776` (CRITICAL). Nesting weight, not branch
count, is what the cyclomatic metric cannot see.

This change adds `house/cognitive-complexity` at a default of 10, owned by this
repo. It is deliberately tighter than Sonar's 15: the aim is a lower-complexity
codebase, not merely the absence of today's findings. The cyclomatic rule stays;
a wide, shallow function and a narrow, deep one are different defects, and a
function may trip both.

## Facts

- **The rule is in-house.** `standards/cognitive-complexity.mjs` is plain ESM
  that imports nothing, so it loads in the image's baked config and in a seeded
  consumer's copy without a package. `standards/cognitive-complexity.d.mts`
  declares its exports for the gate's own typecheck.
- **The metric is the paper's, not Sonar's private quirks.** G. Ann Campbell,
  _Cognitive Complexity — a new way of measuring understandability_ v1.7,
  Appendix B. Structural increments (`if`, ternary, `switch`, loops, `catch`)
  cost `1 + nesting`; `else`/`else-if` are hybrid (`+1`, raise nesting, no
  nesting increment); logical-operator runs, labelled `break`/`continue` and
  direct recursion are fundamental (`+1`). `try`/`finally`, plain jumps, `??`,
  optional chaining and `switch` cases do not increment.
- **Unit boundaries follow the paper's examples.** A named method (function
  declaration, class or object method) is its own unit. A lambda or callback
  belongs to the enclosing unit and raises its nesting level — the YUI `save`
  and `myMethod2` examples only reach their published totals that way. A
  top-level function expression is its own unit.
- **Recursion is direct only.** A unit that calls itself (by name, or
  `this.name`/`this.#name`) is +1. Indirect cycles are not counted: resolving a
  call graph through aliases and cross-object calls without type information
  would guess. The paper counts each method in a cycle, so this is at most one
  point light, which keeps the default-10 gate dominance-safe against Sonar's 15. The reference implementation ignores recursion altogether, so it is not
  a dominance risk there.
- **The door.** `"eslint": { "cognitiveComplexityMax": N | false }` tunes the
  rule (`false` drops it); the step forwards it as
  `DEFINED_ESLINT_COGNITIVE_MAX` and hashes it into the ESLint content-cache
  identity. `0`, `-3`, `2.5`, `"12"` and `true` are rejected naming
  `eslint.cognitiveComplexityMax`.
- **One seed token, two files.** `eslintConfig` now installs
  `eslint.config.mjs` and `cognitive-complexity.mjs`. Both are drift-judged on
  their own content, so a hand-edit to either is reported. No new `seed` token
  and no schema migration for consumers.
- **The corpus is the contract.** `runtime/lib/cognitive-corpus.mts` holds 50
  rows: the paper's Appendix C worked examples, generated nesting matrices, one
  row per construct, and copies of this repo's own functions.
  `runtime/cognitive-fixture.test.mts` writes them into one temp repo, lints
  once at max 1, and asserts the score named in each
  `house/cognitive-complexity` message equals the committed value.
- **Offline dominance check (2026-12-08).** `eslint-plugin-sonarjs` 4.2.3
  (SSAL — never in the image or any `package.json`) scored the same 50 files on
  a dev machine at threshold 0, so every function is reported: 55 findings and
  **0 corpus rows where the reference exceeds our committed score**. Examples
  of over-counting, which is the safe direction: the paper's
  `a && b && c || d || e && f` scores 4 here and 3 in the plugin; two separate
  logical-assignment statements score 2 here and are ignored there; direct
  recursion is +1 here and ignored there. The YUI `save` case is 20 here; the
  plugin reports its two nested callbacks (3 and 7) instead of the method, and
  both are inside our 20.
- **The false header claim is gone.** The cyclomatic entry no longer says
  cyclomatic 10 is "tighter than Sonar's cognitive 15" — it never was. The
  cognitive rule is the tighter one.
- **The gate's own tree was refactored.** 25 functions across `runtime/`,
  `lib/` and the test-review rules were at 11–21 and were split into named
  helpers (behaviour unchanged; the existing suites pin it). Two findings on
  one function are intended where both metrics trip.

## Inferred

- Dominance is the safety property: a function we call green cannot be one
  Sonar flags at 15, because our number is never lower. Over-counting is a
  visible false positive that review fixes; under-counting is the defect this
  design guards against.
- A consumer that seeds `eslintConfig` needs no new dependency: the rule is a
  relative sibling import, and both files install together.

## Tested

- `node --test`: 1301 tests pass, including the container corpus fixture and
  the default-threshold boundary (10 clean, 11 and 16 reported by name and
  score).
- `./runtime/comply.sh --check-only` and `./runtime/comply.sh`: compliant.
- The container fixture exercises the real parser and house config, so the
  corpus scores are not host-AST approximations.

## Open questions

- How far to grow the corpus past the paper's examples, the generated nesting
  matrix and this repo's functions? A divergence found against the reference
  becomes a row; there is no target count.
- The estate rollout (`defined update` then `comply` per consumer) happens as
  each consumer's checkout is available; the TypeScript database seeding engine is the known
  `eslintConfig` consumer, and other checkouts must be swept with
  `jq -r '.seed[]?' .defined.json | grep -qx eslintConfig`.
