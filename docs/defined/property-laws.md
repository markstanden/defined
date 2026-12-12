---
Area: defined
Keywords: property-canary-missing, property-canary-shape, property-canary-clause-coverage, property-canary-control-row, property-clause-name, misplaced-property, unregistered-property-arbitrary, unnamed-property-generator, filtered-property-generator, property-one-law, property-docblock, property-sampling-missing, property-trigger-unmet, unrouted-property-seed, property testing, law, generator, canary, fast-check, FsCheck
Summary: Run `defined explain property-canary-missing` for the rule and its owner; this doc is the preferred way to write a law, a named generator and a canary that proves the law can fail.
---

# property-laws: a law, a named domain and a canary that can fail

> **Rule and owner:** run `defined explain property-canary-missing`. This doc is
> the remedy, not the rule text.

## Facts

- A property is a **law**, a **named generator** for its domain, and a **canary**
  that fails when the implementation is mutated. Law, generator and canary are
  one unit; a law without a canary proves nothing.
- The canonical conventions are PT1–PT17 in
  [`standards/testing/property-testing-conventions.md`](../../standards/testing/property-testing-conventions.md);
  the stack shapes are
  [`property-testing.md`](../../standards/testing/property-testing.md) (C#) and
  [`property-testing-typescript.md`](../../standards/testing/property-testing-typescript.md).
- Rules in this family: `defined explain property-canary-missing`,
  `defined explain property-canary-shape`,
  `defined explain property-canary-clause-coverage`,
  `defined explain property-canary-control-row`,
  `defined explain property-clause-name`,
  `defined explain misplaced-property`,
  `defined explain unregistered-property-arbitrary`,
  `defined explain unnamed-property-generator`,
  `defined explain filtered-property-generator`,
  `defined explain property-one-law`, `defined explain property-docblock`,
  `defined explain property-sampling-missing`,
  `defined explain property-trigger-unmet`,
  `defined explain unrouted-property-seed`.

## The preferred move

- **Place the law beside its named examples**: a C# `[Property]` in a
  `<Subject>PropertyTests` class, a TypeScript law in
  `<module>.property.test.<ext>`.
- **Name the generator and the domain.** `fc.property(inlineGenerator, ...)`
  hides the domain in the law; build the viable set (`fc.integer({ min: 1, max:
100 })`) instead of filtering a wider one. A filtered generator discards cases
  and may never reach the boundary you documented.
- **Prove the law can fail.** A canary table over mutants, with a control row
  whose `expected` is `true`; a clause the law calls is exercised by the canary
  rows, and its name says what it proves (`is*`, `has*`,
  `composesToIdentity*`).
- **One law per test declaration.** Two `fc.assert` calls share a test name, so a
  failure cannot say which contract broke.
- **Document the law and its domain**, and sample the generator at its edges.
- **Route the seed.** A frozen numeric seed or a C# replay with an even gamma
  makes the run unreproducible or crashes the host; use the generator/variable
  route.
- **Turn four or more static rows into a property** when no row is a distinct
  contract; keep the table and a why-note when they are.

## Worked example

Illustrative:

```ts
/** Reversing twice is the identity for every string. */
const reversible = fc.string();

test("reverse_reverse_isIdentity", () => {
    fc.assert(
        fc.property(reversible, (value) => {
            expect(reverse(reverse(value))).toBe(value);
        }),
        { seed: seedFromEnvironment() },
    );
});

test("reverse_WhenTheImplementationIsMutated_IsFalsified", () => {
    // canary table: each mutant must be falsified; the control row passes
});
```

## Not the fix

- A why-note for a law with no canary where the law does have a SUT: the canary is
  the proof, not ceremony.
- A generator `.filter(...)` because the domain is hard to construct: construct
  it.
- Splitting the law into named examples and calling it property testing.

## Tested

- The rule set is pinned by the engine's property fixtures; the 2026-12-10
  adoption recorded the canary and cleanup rules in
  [`docs/decisions/mutation-shape-rules-shipped-the-per-finding-eslint-migration.md`](../decisions/mutation-shape-rules-shipped-the-per-finding-eslint-migration.md).
- This doc's nudges resolve through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
