---
Area: defined
Keywords: jsdoc/require-jsdoc, jsdoc/check-param-names, jsdoc/require-param-description, jsdoc/require-returns-description, jsdoc/require-description, public API, doc comment, contract, filler, enableFixer
Summary: Run `defined explain jsdoc/require-jsdoc` for the rule and its owner; this doc is the preferred way to document a public contract rather than satisfy a linter.
---

# public-api-docs: describe the contract, not the name

> **Rule and owner:** run `defined explain jsdoc/require-jsdoc`, then
> `defined explain jsdoc/check-param-names` and the description rules. This doc
> is the remedy, not the rule text.

## Facts

- The floor requires a JSDoc block with a real summary on exported functions,
  exported class members and interface members; a recorded `@param` or
  `@returns` must have a description and names must match the signature.
- Every fixer runs with `enableFixer: false`: the gate never manufactures a
  docblock.
- Deliberately outside the floor: `jsdoc/require-param` and
  `jsdoc/require-returns` (tag presence). The 2026-10-03 audit priced the
  destructured `@param root0` boilerplate at roughly 500 entries in this repo
  alone.
- The contract is
  [`standards/documentation.md`](../../standards/documentation.md).
- Rules in this family: `defined explain jsdoc/check-param-names`,
  `defined explain jsdoc/require-param-description`,
  `defined explain jsdoc/require-param-name`,
  `defined explain jsdoc/require-returns-description`,
  `defined explain jsdoc/require-description`.

## The preferred move

Write what a caller cannot see from the signature: purpose, accepted ranges,
defaults, null/empty behaviour where it differs from "invalid", thrown failures
and important side effects. Describe a parameter when the description changes
how it is used; a parameter whose name already says everything needs no
ceremony. The summary is the contract in one sentence.

If a public surface is genuinely internal, ask whether it should be public at
all. Removing an export is a design change; it is not a way to dodge the floor.

## Worked example

Illustrative:

```ts
/**
 * Parses one recorded rule id, accepting both the bare and the namespaced
 * form. Throws `SyntaxError` when the id is empty; returns `undefined` for an
 * unknown id so the caller can treat forward compatibility as data.
 * @param raw The rule id as written in a diagnostic.
 * @returns The parsed id, or undefined when the id is unknown.
 */
export function parseRuleId(raw: string): RuleId | undefined {
    // ...
}
```

## Not the fix

- `/** silence */` or a name-restating sentence: `require-description` passes a
  junk summary, and prose quality is review work.
- Auto-filled `@param root0` stubs: the floor's fixers are off precisely because
  a stub is worse than no docblock.
- `// @ts-expect-error` or removing the export marker to make the symbol
  invisible to `publicOnly`.
- A `jsdoc/...` disable for an exported member: the member is public surface.

## Tested

- The rule set and its oracle notes are in
  [`standards/node-eslint.md`](../../standards/node-eslint.md) § The public-API
  documentation floor.
- This doc's nudges resolve through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
