---
Area: defined
Keywords: naming-convention, TypeScript naming, camelCase, PascalCase, SCREAMING_SNAKE, kebab-case, import selector, requiresQuotes, wire key, identifier
Summary: Run `defined explain @typescript-eslint/naming-convention` for the rule and its owner; this doc is the preferred way to name an identifier to the house table rather than alias around the rule.
---

# naming: one vocabulary, one table

> **Rule and owner:** run `defined explain @typescript-eslint/naming-convention`.
> This doc is the remedy, not the rule text.

## Facts

- Functions and variables are camelCase; types, interfaces and classes are
  PascalCase; module constants are SCREAMING_SNAKE; files are kebab-case
  lowercase.
- The `import` selector accepts camelCase or PascalCase, because an import names a
  value or a type.
- A quoted property/object-literal key is **data** — a path literal or a wire
  event name — and the `requiresQuotes` selector formats it as `null`.
- The contract is
  [`standards/naming/typescript.md`](../../standards/naming/typescript.md); the
  selectors and oracle notes are in
  [`standards/node-eslint.md`](../../standards/node-eslint.md) § The naming
  floor.
- Real occurrences: the 2026-10-12 oracle run found 29 false positives in an
  Astro site, all correct PascalCase class imports, because the `import`
  selector was missing; the dotfiles consumer had three wire event names that
  needed the `requiresQuotes` selector. Both were **rule defects fixed in the
  config**, not code to rename.

## The preferred move

Rename the identifier to the table. The table is the vocabulary: a function is a
verb phrase, an interface is a noun, a constant is a named value. When the name
cannot be expressed — a framework's ambient declaration, a tool config's keys —
the exemption belongs in the house config with an oracle note, not in a local
alias.

If the failing symbol is a wire key, it is data; quote it and let
`requiresQuotes` exempt it. Do not rename a protocol field.

## Worked example

Illustrative:

```ts
// before: the function is named like a value
const Parse_Input = (raw: string): Input => JSON.parse(raw);

// after: the table's shape
function parseInput(raw: string): Input {
    return JSON.parse(raw);
}
```

## Not the fix

- A local alias (`const parse_input = parseInput`) to dodge the selector.
- `// eslint-disable-next-line @typescript-eslint/naming-convention` for a
  genuine violation; the name is the contract.
- Widening the config for a real identifier. A false positive is a rule defect
  fixed upstream with an oracle note; a deliberate exception is a config change
  with the same evidence.

## Tested

- The selectors are oracle-verified on the pinned ESLint and typescript-eslint
  versions; the 2026-10-12 run recorded the two config fixes above.
- This doc's nudge resolves through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
