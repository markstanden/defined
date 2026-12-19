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
  contract; keep the table and a why-note above the table (or the loop
  declaration) when they are.
- **The complete property-file shape**: a documented law (docblock), a named
  module-scope generator, a sampling test and a same-file canary (C# sampling
  stays review-only). The first `property-docblock`,
  `property-sampling-missing` or `property-one-law` finding in a file names
  this shape once, so a new file does not discover one rule at a time.

## Worked example

Illustrative — the canonical TypeScript shape: one law, one named generator,
the seed channel, a sampling proof and a canary matrix.

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { reverse } from "./reverse.mts";
import { PROPERTY_SEED } from "../property-seed.mts";

/** Any string: empty, astral and combining marks included. */
const anyString = fc.string();

/** Reversing twice is the identity. */
function isReversalIdentity(
    reverse: (value: string) => string,
    value: string,
): boolean {
    return reverse(reverse(value)) === value;
}

/** The identity law: reversing twice restores the input. */
test("reverse_ForAnyString_IsItsOwnInverse", () => {
    // Act & Assert
    fc.assert(
        fc.property(anyString, (value) => isReversalIdentity(reverse, value)),
        { seed: PROPERTY_SEED },
    );
});

test("anyString_reachesTheEmptyString", () => {
    // Act
    const samples = fc.sample(anyString, {
        seed: PROPERTY_SEED,
        numRuns: 200,
    });

    // Assert
    assert.equal(samples.includes(""), true, "the empty string is reached");
});

/** One row of the canary matrix: a judgement and the verdict it must return. */
interface MutationCase {
    readonly because: string;
    readonly expected: boolean;
    readonly judge: () => boolean;
}

const dropLast = (value: string): string => value.slice(0, -1);

const MUTATIONS: MutationCase[] = [
    {
        because: "control: the real reverse is its own inverse",
        expected: true,
        judge: () => isReversalIdentity(reverse, "abc"),
    },
    {
        because:
            "drop-last cannot restore the input, so the identity clause must reject it",
        expected: false,
        judge: () => isReversalIdentity(dropLast, "abc"),
    },
];

/** The canary: every mutant is falsified and the control row passes. */
test("reverse_WhenTheImplementationIsMutated_IsFalsified", () => {
    // Act
    const failed = MUTATIONS.filter(
        ({ expected, judge }) => judge() !== expected,
    ).map(({ because }) => because);

    // Assert
    assert.deepEqual(failed, []);
});
```

The control row comes first: the real implementation must satisfy the law
before a mutant is judged, or an always-false law would pass a canary that only
checks its mutants. One aggregate assertion reports every failed row.

## Not the fix

- A why-note for a law with no canary where the law does have a SUT: the canary is
  the proof, not ceremony.
- A generator `.filter(...)` because the domain is hard to construct: construct
  it.
- Splitting the law into named examples and calling it property testing.

## Tested

- The rule set is pinned by the engine's property fixtures; the law, generator,
  seed channel, sampling proof and canary matrix above follow
  [`standards/testing/property-testing-typescript.md`](../../standards/testing/property-testing-typescript.md).
- This doc's nudges resolve through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
