---
Area: defined
Keywords: house/optional-spread-duplication, optional spread, spread helper, undefined, object spread, shape rule, helper
Summary: Run `defined explain house/optional-spread-duplication` for the rule and its owner; this doc is the preferred way to give the optional-spread idiom one tested home.
---

# house/optional-spread-duplication: one helper for one idiom

> **Rule and owner:** run `defined explain house/optional-spread-duplication`.
> This doc is the remedy, not the rule text.

## Facts

- The rule reports the shape `...(x !== undefined ? { x } : {})` from its second
  occurrence in a file.
- The consequent must be a single shorthand object for the tested name and the
  alternate an empty object; anything else is a different expression.
- The contract is [`standards/node-eslint.md`](../../standards/node-eslint.md) §
  The code-shape floor.

## The preferred move

The first occurrence is an idiom; the second is a missing helper. Write one
small function that expresses the decision — for example `withDefined(target,
key, value)` returning a new object — and call it from every site. Test it once
at the boundary that matters: `undefined` is absent, while `null`, `0`, `""` and
`false` are present values (the idiom tests `!== undefined`), so the callers no
longer each carry a branch.

If the sites differ in a way the helper cannot express, they are not the same
decision; keep them apart and say why. Do not force two genuinely different
shapes into one helper to silence a count.

## Worked example

Illustrative:

<!-- before: house/optional-spread-duplication -->

```ts
// before: the same optional spread twice
export const query = { ...base, ...(limit !== undefined ? { limit } : {}) };
export const page = { ...base, ...(limit !== undefined ? { limit } : {}) };
```

<!-- after: house/optional-spread-duplication -->

```ts
// after: one named decision
function withDefined<T extends object, K extends string, V>(
    target: T,
    key: K,
    value: V | undefined,
): T & Partial<Record<K, V>> {
    return value === undefined ? target : { ...target, [key]: value };
}

export const query = withDefined(base, "limit", limit);
```

## Not the fix

- Inlining a second ternary variant, or `Object.assign(result, value === undefined ? {} : { limit: value })`:
  the duplicated decision is still in the caller.
- A comment beside the second occurrence.
- Suppressing the rule. A pre-existing finding is grandfathered only by a dated
  `legacyCodebase` migration; new code meets it.

## Tested

- The rule is pinned by `standards/duplicate-shapes.mjs` tests and the
  2026-12-10 adoption.
- This doc's nudge resolves through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
