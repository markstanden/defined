---
Area: defined
Keywords: regexp/no-super-linear-backtracking, regexp/no-super-linear-move, super-linear regex, backtracking, ReDoS, escape, identifierPattern, escapeRegex, grammar, bound the input
Summary: Run `defined explain regexp/no-super-linear-backtracking` for the rule and its owner; this doc is the preferred way to make a regex linear and to escape interpolated data.
---

# regexp/no-super-linear: a regex is a grammar with a cost

> **Rule and owner:** run `defined explain regexp/no-super-linear-backtracking`,
> then `defined explain regexp/no-super-linear-move`. This doc is the remedy,
> not the rule text.

## Facts

- The house config carries `regexp/no-super-linear-backtracking` and
  `regexp/no-super-linear-move`; the floor is the local reproduction of Sonar
  `typescript:S8786`.
- The real defect measured in this repo was **unescaped interpolation**: a data
  fragment spliced into a pattern can change the grammar. The 2026-12-11 policy
  settled on one shared escaper, not a new rule
  ([`docs/decisions/regex-policy.md`](../decisions/regex-policy.md)).

## The preferred move

Two moves, in order:

1. **Make the shape linear.** Remove a nested quantifier or an ambiguous
   alternation; anchor the pattern; bound the input where the format itself has
   a bound. A regex that is linear over its input is the design, not a
   performance patch.
2. **Escape the data, never the grammar.** A captured name or identifier
   interpolated into a pattern goes through
   [`runtime/core/regex-escape.mts`](../../runtime/core/regex-escape.mts):
   `escapeRegex(value)` for a fragment, `identifierPattern(value)` for a whole
   identifier. `$` is an identifier character but not a word character, so
   `\b$name\b` never matches — use the helper.

Keep the grammar in one named home. A second parser is a second set of
survivors, and the super-linear floor may not see a grammar that moved into a
dynamic constructor.

## Worked example

Illustrative — the super-linear shape first (rule-checked), then the data
fragment (policy, not a lint rule):

<!-- before: regexp/no-super-linear-backtracking -->

```ts
// before: the inner group can match the same text two ways, so a near-miss
// backtracks exponentially
export const REPEATED = /^(a+)+$/u;
```

<!-- after: regexp/no-super-linear-backtracking -->

```ts
// after: one quantifier owns the repetition; the match is linear
export const REPEATED = /^a+$/u;
```

```ts
// before: the captured name is spliced in as grammar
const pattern = new RegExp(`^${name}$`, "u");
```

```ts
// after: the name is data
import { identifierPattern } from "./regex-escape.mts";

const pattern = new RegExp(`^${identifierPattern(name)}$`, "u");
```

## Not the fix

- `// NOSONAR` or an ESLint disable: the shape still backtracks.
- A timeout or an input-length cap as the only change: it bounds the damage, not
  the ambiguity.
- Escaping the pattern source instead of the data, or wrapping a data fragment
  in a character class: either changes the language the pattern matches.

## Tested

- `runtime/core/regex-escape.test.mts` covers every metacharacter and the
  identifier boundary including `$` at the start, middle and end.
- The census self-audit test fails when a new unescaped shipping interpolation
  appears; the 2026-12-11 decision records the five site fixtures.
- This doc's nudges resolve through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
