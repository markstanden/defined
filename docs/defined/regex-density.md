---
Area: defined
Keywords: house/regex-density, regex, dense literal, grammar home, named constant, alternation, optional quantifier, character class, shape rule
Summary: Run `defined explain house/regex-density` for the rule and its owner; this doc is the preferred way to keep a dense grammar in a named home rather than inline in a decision.
---

# house/regex-density: a dense grammar belongs in a named home

> **Rule and owner:** run `defined explain house/regex-density`. This doc is the
> remedy, not the rule text.

## Facts

- Alternatives (`|`), optional quantifiers and character classes each score one;
  an inline literal over the budget (6) reports.
- A dense literal bound to a named constant, class property or array table is a
  grammar home and is exempt. Only an **inline** dense literal reports.
- A string passed to `new RegExp(...)` is not read.
- The contract is [`standards/node-eslint.md`](../../standards/node-eslint.md) §
  The code-shape floor.
- Real occurrence: all nine dense literals in `defined` were named parser
  grammars, so the inline-only rule cleared the gate without changing them.

## The preferred move

Move the grammar out of the decision that consumes it and into a **name that
states the language it matches**. A constant such as
`const HTTP_METHOD = /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE)$/u;` is
the home; the call site reads as `HTTP_METHOD.test(value)`. When several
related literals form one language, a table of named cases is better than one
giant pattern, because each row is assertable and a test can add a boundary
row.

The exemption is for a grammar **read in more than one place**. Hoisting a
single-use literal into a named constant does silence the rule — a named home is
exempt — but it is documentation, not a win: the design is a grammar with more
than one reader.

A named grammar is still a grammar under test: a pattern with several named
alternatives needs a positive and a negative case per alternative, or the
mutation audit finds exactly the branch the naming hid.

## Worked example

Illustrative:

<!-- before: house/regex-density -->

```ts
// before: seven alternatives score 7, over the budget of 6, so this reports
if (/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE)$/.test(method)) {
    handle(method);
}
```

<!-- after: house/regex-density -->

```ts
// after: one named grammar, one test
const HTTP_METHOD = /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE)$/u;

if (HTTP_METHOD.test(method)) {
    handle(method);
}
```

## Not the fix

- Building the pattern with `new RegExp("...")` to hide it from the rule: the
  grammar is now dynamic and less readable, not less dense.
- A named constant for a one-off literal: it changes location, not the design.
- Raising the budget or disabling the rule. A pre-existing finding is staged by
  a dated `legacyCodebase` migration; new code meets it.

## Tested

- The rule is pinned by `standards/regex-density.mjs` tests and the 2026-12-10
  adoption, where all nine dense literals in `defined` were named grammars.
- This doc's nudge resolves through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
