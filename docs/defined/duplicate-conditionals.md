---
Area: defined
Keywords: house/duplicate-conditionals, duplicate conditionals, composite condition, named predicate, isReady, repeated decision, shape rule
Summary: Run `defined explain house/duplicate-conditionals` for the rule and its owner; this doc is the preferred way to give a repeated composite condition one name.
---

# house/duplicate-conditionals: one decision, one name

> **Rule and owner:** run `defined explain house/duplicate-conditionals`. This
> doc is the remedy, not the rule text.

## Facts

- The rule reports a **composite** condition (one carrying `&&` or `||`) from
  its second occurrence in a file, when it occurs three or more times.
- A simple guard repeated across independent functions is ordinary code, and a
  literal loop test (`while (true)`) is an idiom; both stay silent.
- The contract is [`standards/node-eslint.md`](../../standards/node-eslint.md) §
  The code-shape floor.
- Real occurrence: the first pass without the composite-plus-three threshold
  found 206 findings in `defined`, almost all ordinary repeated parser guards.
  The calibrated threshold leaves three conditions in the codebase — the rule is
  a shape ratchet, not a duplication detector.

## The preferred move

The third occurrence is evidence the condition **already has a name**; the rule
reports from the second. Write the name down. Extract `isReady()`,
`hasExpired()` or `canRetry()` into a function whose body is the composite
condition, and call it from each site. The name is the contract and the test
asserts the name, not the expression.

When the repeated condition is a table of cases rather than a predicate, make
the table the single grammar and let the loop read it. The point is one home for
the decision, not one line of code.

## Worked example

Illustrative:

<!-- before: house/duplicate-conditionals -->

```ts
// before: the same composite decision three times
if (user.active && user.verified) grant(user);
if (user.active && user.verified) notify(user);
if (user.active && user.verified) audit(user);
```

<!-- after: house/duplicate-conditionals -->

```ts
// after: the decision has a name
function isEligible(user: User): boolean {
    return user.active && user.verified;
}

if (isEligible(user)) grant(user);
```

## Not the fix

- Hoisting the composite into a boolean variable (`const ready = a && b`): the
  same unnamed decision, now copied.
- A comment explaining the repetition.
- Raising the threshold or disabling the rule: the composite is still three
  decisions in one file. If the shape is genuinely not a decision, the rule's
  own staging path is a dated `legacyCodebase` migration, never a local
  exception.

## Tested

- The rule is pinned by `standards/duplicate-shapes.mjs` tests and the
  2026-12-10 calibration recorded above.
- This doc's nudge resolves through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
