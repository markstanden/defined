---
Area: defined
Keywords: house/no-boolean-flag, boolean flag, boolean parameter, caller branch, named function, two decisions, shape rule, mutation survivor
Summary: Run `defined explain house/no-boolean-flag` for the rule and its owner; this doc is the preferred way to remove the second decision behind one boolean name.
---

# house/no-boolean-flag: give each decision its own name

> **Rule and owner:** run `defined explain house/no-boolean-flag`. This doc is
> the remedy, not the rule text.

## Facts

- The rule reports a boolean parameter, typed `boolean` or defaulting to a
  boolean literal, that is read in a condition (`if`, ternary, `!`, `&&`/`||`,
  a loop test).
- A boolean only stored or forwarded is data and stays silent. A literal
  assignment such as `this.stopped = true` is lifecycle state, not a flag.
- The contract is [`standards/node-eslint.md`](../../standards/node-eslint.md) §
  The code-shape floor.
- Real occurrence: the 2026-12-10 shape-rule adoption found six in `defined`.
  Four were refactored at the caller (`bootstrapCheck`, `timings`,
  `eslintEnabled`, `repoWritable`); two were test-scaffolding flags in
  `runtime/test-helpers.mts`, exempt by the test-support pattern.

## The preferred move

A boolean that selects behaviour is **two functions wearing one name**. Branch
at the caller, or provide two named functions. The name is the design: `parse`
and `parseStrict` say what happens; `parse(input, strict)` makes every caller
decide at run time and makes the function's tests branch twice.

When the flag selects a **whole-document shape or options object**, translate
that shape at the boundary and pass the translated value inward: the boundary
is the one place with the caller's context, so translating there beats
threading a flag through every internal function. A boolean already stored as
data in a pre-existing options or schema record stays out of scope (see below).

If the boolean is genuinely data — a field stored for later, a flag the caller
sets without selecting a branch — it is not a finding. Do not contort data into
a flag shape to satisfy the rule; the rule only reports a boolean read in a
condition.

## Worked example

Illustrative:

<!-- before: house/no-boolean-flag -->

```ts
// before: one function, two decisions
function parse(input: string, strict: boolean): Output {
    return strict ? parseStrict(input) : parseLenient(input);
}

parse("input", true);
```

<!-- after: house/no-boolean-flag -->

```ts
// after: the caller names the decision
parseStrict(input);
parseLenient(input);
```

For a class method that stores the flag on `this` and reads it in a condition,
the same move applies: pass a collaborator or split the walker into two
strategies, rather than threading `this.recursive` through every method.

## Not the fix

- Renaming `strict` to `isStrict`: still one name for two decisions.
- A tri-state `boolean | undefined`: the third branch is another hidden
  decision, not an escape.
- A boolean field stored on a pre-existing public options or schema record: the
  rule reads a parameter, not a property, and changing a persisted schema or a
  CLI contract is a product decision, not a lint error. That is a documented
  ceiling, not a workaround — a property is out of scope, not exempt — so do not
  rename, nest or spread the field to dodge the syntax the rule happens to
  check.
- A `// eslint-disable-next-line house/no-boolean-flag` without a design change.
  The only sanctioned exception for a pre-existing finding is a dated
  `legacyCodebase` migration; new code meets the rule from day one.

## Tested

- The rule is pinned by `standards/no-boolean-flag.mjs` tests and the
  2026-12-10 adoption, which recorded six findings in `defined` at `209274e`.
- This doc's nudge resolves through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
