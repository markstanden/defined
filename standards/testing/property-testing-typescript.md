# Property-based tests (TypeScript / fast-check)

This is the shape to write when a TypeScript contract states a law. It mirrors
the [C#/FsCheck page](property-testing.md) for `node:test` and
[fast-check](https://fast-check.dev/): the intent is shared, the canonical ids
are PT1–PT17 on the
[shared conventions page](property-testing-conventions.md), and the seed
channel is the same idea in a smaller frame. The worked example is
the gate's own mask test, `runtime/core/test-review/mask.property.test.mts`:
every marked snippet below appears there verbatim, so this page cannot drift
from a working test.

> One law per test; the generator is named at module scope; the seed is routed
> through the package channel; a shared clause names the property; a canary
> matrix proves the law can fail; named examples stay beside the law. The rest
> of this page says why.

## Why a property test

An example test says: for this input, this output. A table says: for these N
inputs, these outputs. A property says: for every input the contract allows,
this relationship holds.

That buys two things:

- **the long tail** — generated inputs reach combinations nobody typed into a
  table;
- **the smallest counterexample** — when one fails, fast-check shrinks the
  input to the simplest case that still fails, which is usually the boundary
  the contract cares about.

It costs one thing: a property is only as good as its generator. A property
over inputs the contract never promised proves nothing, and a law copied from
the implementation proves only that the implementation agrees with itself. The
law and the generator come from the documented contract, not from the code
under test.

## What fast-check does

`fc.assert(fc.property(arbitrary, predicate), options)` is the test:

1. it generates a value from `arbitrary` for each case (100 by default);
2. it calls `predicate` once per generated case, and treats a thrown assertion
   or a `false` return as a falsification;
3. a failure ends the run and fast-check shrinks the input to the smallest
   failing case;
4. the failure prints the seed and the shrunk case, so the run can be repeated
   exactly.

The generated value is the arrangement. That is why the readable law has no
`// Arrange` block: there is no setup for the reader to follow.

## The rules

The canonical ids are PT1–PT17 on the
[shared conventions page](property-testing-conventions.md); the TS labels below
are this page's aliases. Cite the PT id when a finding must be read across
stacks, and the TS id when teaching the TypeScript shape.

| Rule | PT        | What it asks                                                                                                                                                            |
| ---- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TS1  | PT1, PT2  | State a law the documented contract makes, not one inferred from the implementation.                                                                                    |
| TS2  | PT3       | One law per test, and one `fc.assert` per test.                                                                                                                         |
| TS3  | PT5       | Build the valid generator from the documented viable set; don't filter a wider one. Keep an invalid generator separate; the gate reports `filtered-property-generator`. |
| TS4  | PT7       | Prove the generator reaches the documented boundaries with a sampling test.                                                                                             |
| TS5  | PT6       | Name the generator at module scope so the domain is visible.                                                                                                            |
| TS6  | PT11      | Name a shared clause `is*`, `has*` or `composesToIdentity*`, qualified by the recovering step.                                                                          |
| TS7  | PT4, PT12 | Write a canary matrix with the control row first, one mutant per clause.                                                                                                |
| TS8  | PT8       | Route every assert through the package seed channel; a missing seed or a numeric literal is a finding.                                                                  |
| TS9  | PT9       | Promote the shrunk counterexample to a named example and record the seed in the ledger.                                                                                 |
| TS10 | PT10      | Keep the readable examples beside the law for the cases a reader scans.                                                                                                 |
| TS11 | PT10      | Leave a why-not note when a four-plus-row table has no property; the gate reports `property-trigger-unmet`.                                                             |
| TS12 | PT13      | Keep the law pure and fast; inject effects and never sleep or touch the network.                                                                                        |
| TS13 | PT14      | Docblock the law, the clause, the generator and each canary mutant.                                                                                                     |
| TS14 | PT15      | Put a fast-check law in `<module>.property.test.mts`; the gate reports a law in any other file.                                                                         |

## The law

Read the shape below as a sentence: for any source the mask admits, masking
keeps the text the same length and keeps every newline at its original index.
The law body is a bool predicate, so the property and the canary run the same
clause.

<!-- snippet: law -->

```typescript
/**
 * The documented offset law: masking keeps the source's length and every
 * newline at its original index.
 */
test("maskTestSource_ForAnySource_PreservesOffsets", () => {
    // Act & Assert
    fc.assert(
        fc.property(sourceArbitrary, (original) => {
            // Act
            const masked = maskTestSource(original);

            // Assert
            return hasAlignedOffsets({ original, masked });
        }),
        { seed: PROPERTY_SEED },
    );
});
```

Every part earns its place:

- `maskTestSource_ForAnySource_PreservesOffsets` names the operation, the
  domain and the law. A failure in CI names the contract before anyone opens
  the file.
- `sourceArbitrary` is visible at the call site. The reader does not have to
  infer the domain from an inline `fc.integer()`.
- The property is one `fc.assert`, one `fc.property` and one clause call.
  Options are the second argument of `fc.assert`. An async law awaits
  `fc.assert(fc.asyncProperty(...), options)` with the same seed option.
- The `// Act & Assert` label is honest: the `fc.assert` call exercises the
  law and asserts on it. The inner `// Act` and `// Assert` keep the property
  body readable.
- There is no seed literal, no inline generator and no `fc.configureGlobal`
  in the body. Those are infrastructure; the law is the only thing the reader
  should have to hold in their head.

## The shared clause

<!-- snippet: clause -->

```typescript
function hasAlignedOffsets({
    original,
    masked,
}: {
    original: string;
    masked: string;
}): boolean {
    if (masked.length !== original.length) {
        return false;
    }
    for (let index = 0; index < original.length; index += 1) {
        if ((masked[index] === "\n") !== (original[index] === "\n")) {
            return false;
        }
    }
    return true;
}
```

- The clause returns the verdict; it does not assert. That lets the property,
  the canary and any replay call the same body, and it keeps the failure
  message in the test that knows the domain.
- The C# vocabulary is `Is*`, `Has*` and `ComposesToIdentity*`. TypeScript
  functions are camelCase under the house naming rule, so the TypeScript
  spelling is `is*`, `has*` and `composesToIdentity*`; the intent is identical.
- Qualify a clause that could name more than one property in the file, as the
  C# page does.
- A TypeScript clause is a module-scope `function` returning `boolean`. A
  fixture builder with another return type and a mutant `const` are not
  clauses, so they stay out of the vocabulary and coverage rules.
- A service whose call cannot be substituted uses the value the law asserts
  over as the seam: the property passes the real result, the canary passes a
  corrupted copy.

## The generator

<!-- snippet: generator -->

```typescript
const sourceArbitrary = fc.oneof(
    fc.constant(""),
    fc.string({ maxLength: 80 }),
    fc.constant('const a = "x";\n// note\nconst re = /a[/]b/;\n'),
);
```

- `sourceArbitrary` is a module-scope constant with a name. A reader sees the
  documented domain without opening another file, and the law, the sampling
  test and the canary can all reference it.
- `fc.oneof` puts the empty source and the constructs the module names —
  strings, comments and regexes — in front of the arbitrary text. The plain
  `fc.string` sweep is the long tail; the constants are the edges the contract
  cares about most.
- Build the valid generator from the documented viable set. Where the contract
  also documents rejected values, a separate invalid generator sits beside it
  and the test that expects rejection names that domain. Never generate the
  invalid set inside the valid one.
- Construct the viable set; do not filter a wider one.
  `fc.integer({ max: 100 }).filter((n) => n > 0)` reports
  `filtered-property-generator`: `fc.integer({ min: 1, max: 100 })` constructs
  the domain, while the filter samples past it and discards rejections, so a
  documented boundary may never be generated. A filter is legitimate only when
  the contract's domain cannot be expressed by construction, and then a
  why-note above the call says why. `fc.pre` inside a law is a precondition,
  not a generator filter, and is not reported; an array `.filter` is silent
  because the rule keys on an `fc`-rooted chain.
- A generator with one consumer lives in the law file below the clause. A
  domain shared by more than one test file moves to a domain-named module
  beside the tests, not to a convenience grab-bag.
- Name every generator, even a one-primitive one. A deliberate inline
  generator carries a why-note; the name is what makes the domain reviewable.

A generator that never reaches the boundary is a vacuous property. The sampling
test is the cheap proof:

```typescript
test("sourceArbitrary_reachesTheDocumentedConstructs", () => {
    // Act
    const samples = fc.sample(sourceArbitrary, {
        seed: PROPERTY_SEED,
        numRuns: 200,
    });

    // Assert
    assert.equal(samples.includes(""), true, "the empty source is reached");
    assert.equal(
        samples.some((sample) => sample.includes("\n")),
        true,
        "a newline is reached",
    );
    assert.equal(
        samples.some((sample) => sample.includes('"')),
        true,
        "a quote is reached",
    );
});
```

`fc.sample` takes the channel seed too, so the sampling proof is
deterministic on CI and still rotates locally. A generator that samples only
one shape is the red test: narrow the generator on purpose and the sampling
test must fail. This is PT7, and `property-sampling-missing` gates it: a
`.property.test` file with a law and no `fc.sample` reports. One sample in the
file satisfies every law, and a why-note above the first law records a
generator with no documented edge to inspect.

## The seed

The seed is how a failing run is reproduced. It is routing, not evidence, and
it never appears in the law.

One policy, two mechanics: this page routes every assert through
`PROPERTY_SEED`, while the C# page records the printed pair in a per-class
ledger and replays it. Both ban the frozen literal — here a numeric `seed:`,
there a `Replay = "…"`. The canonical id is PT8 on the
[shared conventions page](property-testing-conventions.md).

One helper per package owns the decision: `PROPERTY_PIN` is the one constant a
seed change touches; `resolveSeed({ env, random })` honours a `PROPERTY_SEED`
override, then the CI pin when `CI` or `TF_BUILD` is set, then a fresh random
seed so local runs keep exploring. The resolved `PROPERTY_SEED` is what every
assert uses:

<!-- snippet: seed-channel -->

```typescript
export const PROPERTY_SEED = resolveSeed({
    env: all(),
    random,
});

error({ line: `property seed: ${PROPERTY_SEED}` });

// Backstop: a property that forgets its explicit seed still inherits the
// channel instead of flaking CI on a fresh seed.
fc.configureGlobal({ seed: PROPERTY_SEED });
```

The gate's shell composes the adapter imports (`all` from `adapters/env.mts`,
`random` from `adapters/random.mts`, `error` from `adapters/console.mts`); a
consumer without those adapters uses the equivalent `process.env`,
`Math.random` and `console.error`.

- Call sites stay visible: `import { PROPERTY_SEED } from ".../property-seed.mts"`
  and `{ seed: PROPERTY_SEED }` at each `fc.assert` or `fc.sample`. The
  global configure is a backstop, never a substitute for the explicit option.
- An empty `PROPERTY_SEED` is malformed and throws; so do `abc`, `-1` and
  `1.5`. Only a non-negative integer is an override.
- Log the seed to stderr through the console adapter's `error`, never stdout:
  the gate's stdout contract stays clean, and the seed is still in the job log.
- `unrouted-property-seed` reports an `fc.assert` with no readable `seed`
  option, and a numeric seed literal. Route it with
  `{ seed: PROPERTY_SEED }`; a non-literal options value, a spread or a
  computed key is unread.
- The channel is not a deliverable of its own. A seed channel with no property
  is not a test; when the contract is a list of cases, leave the why-not note
  instead of building one.
- The gate's own helper is `runtime/lib/property-seed.mts` (adapter-backed); a
  consumer puts the same shape in `lib/property-seed.mts` and imports it from
  the tests.

Because the local seed is fresh on every run, a branch reached only for some
generated inputs makes the per-file coverage floor flake. Coverage must not
depend on generated input: cover every branch the floor requires with a named
example or the canary's fixed rows. A single-file branch miss on unchanged code
is the symptom — rerun the coverage command once before editing source, then
make the branch deterministic rather than pinning `PROPERTY_SEED`.

## The canary

A property can pass without being able to fail: a law written against the
implementation, a clause that is always true, or a predicate that ignores its
input. The canary proves the law can fail, and it is one test over a mutation
matrix.

The matrix's row carries the judgement, the verdict it must return and the
reason, so the runner names each case:

<!-- snippet: canary -->

```typescript
/** One row of the canary matrix: a judgement and the verdict it must return. */
interface MutationCase {
    readonly because: string;
    readonly expected: boolean;
    readonly judge: () => boolean;
}

const CANARY_SOURCE = 'const a = "x";\n// note\nconst b = 2;\n';

const MUTATIONS: MutationCase[] = [
    {
        because: "control: the real mask preserves every offset",
        expected: true,
        judge: () =>
            hasAlignedOffsets({
                original: CANARY_SOURCE,
                masked: maskTestSource(CANARY_SOURCE),
            }),
    },
    {
        because:
            "trimEnd drops the trailing newline, so the length clause must reject it",
        expected: false,
        judge: () =>
            hasAlignedOffsets({
                original: CANARY_SOURCE,
                masked: maskTestSource(CANARY_SOURCE).trimEnd(),
            }),
    },
    {
        because:
            "a newline replaced by a space moves the line, so the newline clause must reject it",
        expected: false,
        judge: () =>
            hasAlignedOffsets({
                original: CANARY_SOURCE,
                masked: maskTestSource(CANARY_SOURCE).replace(/\n/gu, " "),
            }),
    },
    {
        because:
            "slice(1) drops the first character, so the length clause must reject it",
        expected: false,
        judge: () =>
            hasAlignedOffsets({
                original: CANARY_SOURCE,
                masked: maskTestSource(CANARY_SOURCE).slice(1),
            }),
    },
];

test("maskTestSource_WhenTheImplementationIsMutated_IsFalsified", () => {
    // Act
    const failed = MUTATIONS.filter(
        ({ expected, judge }) => judge() !== expected,
    ).map(({ because }) => because);

    // Assert
    assert.deepEqual(failed, []);
});
```

- The control comes first: the real implementation must satisfy the law before
  a mutant is judged. An always-false law passes a canary that only asserts
  its mutants fail.
- One mutant per clause whose bite you want proven. More mutants than clauses
  add runtime without proving another rule.
- Compute the `failed` rows and make one `assert.deepEqual(failed, [])`. A
  per-row `test()` with a computed title trips `computed-title`; a loop of
  assertions trips `assertion-in-loop`. The aggregate also reports every
  failed row with its `because`.
- Fixed, readable inputs only. Generated inputs make the canary
  non-deterministic and duplicate the property's job.
- The canary sits beside the laws, is named
  `<Family>_WhenTheImplementationIsMutated_IsFalsified`, and docblocks each
  mutant with the clause it proves. A canary that passes against a mutant
  means the law is vacuous.
- The shared rule reads the name and the matrix; whether a mutant targets
  the right clause stays with the reviewer.

## The promoted case

A failed run prints the seed and the shrunk case. Rerun exactly with
`PROPERTY_SEED=<seed> node --test <file>`; the channel honours the override.

Then triage by contract:

- a contract-true invariant means the case is a defect — fix the code;
- a case outside the documented viable set means the generator or the law
  overclaims — fix the test;
- a boundary nobody has settled is `[NEEDS DECISION]`, never a silent edit.

Promote the shrunk case into a plain named example in `<module>.test.mts`.
That example is readable without fast-check, fails against the pre-fix code,
and does not depend on a generator or a seed. Record the seed that found it in
the commit or the ticket; the override is the replay handle, and the named
example is the durable regression.

Unlike FsCheck, fast-check takes the seed at the assert, so there is no
`(seed, gamma)` pair and no separate replay theory. The recorded seed and the
promoted example are the TypeScript ledger: the override replays the run, and
the example keeps the case.

## Where the files live

```text
lib/
  property-seed.mts              the package seed channel
  <module>.mts                   the module under test
  <module>.test.mts              named examples, including promoted cases
  <module>.property.test.mts     laws, shared clause, generator, sampling test, canary
```

- Co-locate one test file per module as `<module>.test.mts`. A fast-check law
  lives in `<module>.property.test.mts` beside it; the gate reports a law in any
  other file (`misplaced-property`). `.property.test.ts` is accepted too, so a
  vitest consumer keeps its extension. A why-note above the law records a
  deliberate exception.
- One subject per property file, and one contract level. Do not mix a pure
  rule with a whole-service transform in one file; a failure must name which
  contract broke.
- Order inside the law file: shared clause, generator, law, sampling test,
  canary. The named examples stay in the example file.

## Docblocks

The smallest addition with the biggest read: a reviewer should not have to open
the implementation to understand the law, the domain or the canary.
`property-docblock` gates the law and the module-scope generator passed to a law
or sampling test; the clause and mutant docblocks remain discipline.

- **Each law**: one short summary stating the law and the domain. Never
  restate the test name.
- **Each clause**: the property it names, not the journey.
- **Each generator**: the documented domain and why the boundary sits there. A
  magic spread becomes a named constant, because a reader cannot tell a range
  from a bug. A generator declared inside one test body is documented with that
  law; the gate reads module-scope declarations only.
- **Each canary mutant**: the clause it proves. The row's `because` carries the
  same sentence into the runner.

The worked shapes above show the law and clause summaries and the canary row
reasons.

## Eliminate overlapping and weak properties (PT16)

Two laws that always fail together prove one thing, and a weak law that a
stronger one subsumes adds runtime without covering another contract.

- Before adding a law, name the one clause it alone settles. If the answer is
  the same clause as an existing law, strengthen that law instead.
- Delete a law when a stronger law in the same file implies it. A round-trip
  law already covers "parse accepts rendered output", and an idempotence law
  subsumes "the second call does not throw".
- Overlap shows in the canary too: if one mutant trips two laws, they measure
  the same clause. Keep the one whose name states the contract.
- The review test: remove one law and one of its mutants; the suite should lose
  exactly one distinct failure, not the same failure twice.
- This is review-only. The gate can count laws and canaries, not their
  distinctness.

## Use a model for multi-step or stateful behaviour (PT17)

A sequence of operations is not one law, and ad-hoc invariants over generated
sequences miss the contract's order. Model-based testing is the strong shape: a
simplified model of the documented state, commands that check a precondition
and update the model, and a postcondition comparing the real result with the
model.

- Model the smallest state the contract promises — an array for a list, a set
  for uniqueness — never the implementation's internals.
- One command per documented operation, with its precondition and its model
  update. A precondition that rejects most sequences is the vacuity trap; keep
  the reachable states honest.
- fast-check provides `fc.commands` and `fc.modelRun`; the C# page's P11 is the
  same rule.
- This is review-only. Whether the model matches the contract is a judgement,
  not a shape the gate can see.

## When a property is the right tool

Reach for a property when the contract states a law rather than a list:

- the contract says **always**, **never**, **every**, **no more than**,
  **round trip**, **sorted**, **unique**, or **reconciles**;
- a format/parse, serialise/deserialise, or encode/decode pair both appear —
  that pair gets a round-trip property;
- two example tests differ only in their data;
- an example table would need four or more rows to cover the range.

A finite documented domain can be enumerated exhaustively without fast-check —
every port, every status pair. Completeness is the property there, so you do
not need shrinking.

Keep named examples where the contract is a list of cases: permissions, status
transitions, error mapping. If a trigger fires and a property is not the right
instrument, leave a why-not note immediately above the test declaration — the
gate reads only the contiguous comment block above it:

```typescript
// Why not use property here: the contract is a fixed list of status transitions
```

Silence is the failure mode; the note is the decision. The gate reports a
table of four or more static rows with no property marker or why-note above
the table (or the loop declaration) (`property-trigger-unmet`); the note is
the escape.

A law that exists only in the implementation is `[NEEDS DECISION]`, not a
property. Surface it to the owner; do not let a generated test settle it.

## Where this is enforced

- This page is the creation shape; [`test-review.md`](test-review.md) is the
  rule catalogue. The C# page covers the same laws in FsCheck.
- The marked snippets above are guarded by
  `runtime/lib/property-testing-typescript-snippets.test.mts`: a marked block
  that drifts from its shipping test fails the gate.
- `unrouted-property-seed` reports a missing seed or a numeric fast-check seed
  literal on every gate surface (`verify`, `comply` and `scan`);
  `{ seed: PROPERTY_SEED }` and the channel helper are silent.
- `unnamed-property-generator` reports an inline `fc.*` generator in the first
  argument of `fc.property`/`fc.asyncProperty`; a named generator is silent.
- `filtered-property-generator` reports a `.filter(` call on an `fc`-rooted
  generator chain; construct the viable set instead, or put a why-note above
  the call.
- `property-one-law` reports a TypeScript law declaration with more than one
  `fc.assert`; a why-note above the declaration records a deliberate
  multi-assert test.
- `property-docblock` reports a TypeScript law, or a module-scope generator it
  passes to `fc.property`/`fc.asyncProperty`/`fc.sample`, with no JSDoc block
  directly above it; the clause and mutant docblocks stay a review lead.
- `property-canary-missing` reports a TypeScript law family with no canary in
  the same file; the canary name takes the law's first `_` or whitespace token,
  so rename a law whose first word is not a whole subject.
  `property-canary-shape` reports a TypeScript canary with no mutation matrix;
  `property-canary-control-row` reports a matrix with no literal
  `expected: true`.
- `property-clause-name` reports a TypeScript clause outside
  `is*`/`has*`/`composesToIdentity*`; `property-canary-clause-coverage` reports
  a clause the family canary rows never call.
- `property-trigger-unmet` reports a four-plus-row static table with no
  property marker or house why-note above the table (or the loop declaration);
  a computed or dynamic table is unread.
- `property-sampling-missing` reports a `.property.test` file with a law and
  no `fc.sample`; the sampling test must use the law's generator and assert
  its documented boundary values are reachable, not only that sampled values
  stay in range. A why-note above the first law records a generator with no
  documented edge. PT16's overlap judgement and PT17's model fit stay review
  leads. The survivor families a mutation audit finds, and the test shape that
  kills them, are in [`mutation-friendly.md`](mutation-friendly.md).
- `fc.assert` contains `assert(`, so it counts as an assertion for
  `no-assertions`; no exemption is needed for a property test.

The expected complete property-file shape is one documented law (docblock), a
named module-scope generator, a sampling test and a same-file canary. The first
`property-docblock`, `property-sampling-missing` or `property-one-law` finding
in a file names that shape once, so a new file does not discover one rule at a
time.
