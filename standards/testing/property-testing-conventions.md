# Property-testing conventions (PT1–PT17)

These are the canonical conventions behind both property-testing pages. The
stack pages keep the teaching and their local labels — P1–P12 for C#/FsCheck and
TS1–TS14 for TypeScript/fast-check — as aliases of the ids below. Cite `PT<n>`
in a commit, a review finding or a suppression note: a label that changes
meaning per stack cannot be cited without naming the stack, and the alias
already names it.

| PT   | Convention                                                  | C# alias     | TS alias       | Enforced by                                                                                                                                                     |
| ---- | ----------------------------------------------------------- | ------------ | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PT1  | Strongest law the contract supports                         | P1           | TS1            | review                                                                                                                                                          |
| PT2  | Oracle independent of the implementation                    | P4           | TS1            | review                                                                                                                                                          |
| PT3  | One law per test                                            | P2           | TS2            | `compound-assertion` (C#); `property-one-law` (TS)                                                                                                              |
| PT4  | The law must be able to fail                                | P3           | TS7            | `property-canary-missing`                                                                                                                                       |
| PT5  | Valid inputs by construction                                | P5           | TS3            | `unregistered-property-arbitrary` (C# registration); `unnamed-property-generator` (TS naming); `filtered-property-generator` (TS construction); validity review |
| PT6  | Name the generator and state its domain                     | —            | TS5            | same as PT5                                                                                                                                                     |
| PT7  | Inspect the distribution with a sampling test               | P6           | TS4            | `property-sampling-missing` (TS); C# review                                                                                                                     |
| PT8  | Route the seed through the channel; never freeze it         | seed policy  | TS8            | `unrouted-property-seed`                                                                                                                                        |
| PT9  | Promote the shrunk counterexample                           | P12          | TS9            | review; the seed replay is PT8                                                                                                                                  |
| PT10 | Keep decision boundaries as named examples, with a why-note | P9           | TS10, TS11     | `property-trigger-unmet`                                                                                                                                        |
| PT11 | Name a shared clause `is*`/`has*`/`composesToIdentity*`     | clause rule  | TS6            | `property-clause-name`                                                                                                                                          |
| PT12 | Prove each clause from the canary matrix                    | canary rules | TS7            | `property-canary-shape` / `-control-row` / `-clause-coverage`                                                                                                   |
| PT13 | Keep properties fast, pure and module-level                 | P7           | TS12           | determinism family (effects); performance review                                                                                                                |
| PT14 | Docblock the law, clause, generator and mutant              | P8           | TS13           | `property-docblock` (TS law and module-scope generator; C# law)                                                                                                 |
| PT15 | Pair the law file with the examples file                    | layout note  | TS14           | `misplaced-property`                                                                                                                                            |
| PT16 | Eliminate overlapping and weak properties                   | P10          | — (TS section) | review                                                                                                                                                          |
| PT17 | Use a model for multi-step or stateful behaviour            | P11          | — (TS section) | review                                                                                                                                                          |

## How to read the table

- **PT1–PT4 — the law.** State the strongest relationship the contract supports,
  with an oracle that does not share the implementation's bugs, one law per
  test, and a canary that proves it can fail. A passing property nobody has
  tried to falsify is decoration.
- **PT5–PT7 — the generator.** Generate the documented valid set by
  construction, name the generator so its domain is visible, and sample it to
  prove it reaches the boundaries the contract cares about. A generator that
  filters a wider domain (`fc.integer().filter(...)`) reports
  `filtered-property-generator`: build the viable set instead. A filter is
  legitimate only for a domain that cannot be expressed by construction, and it
  carries a why-note; `fc.pre` is a law precondition, not a generator filter.
  One `fc.sample` per
  property file is the TypeScript gate's deliberate ceiling — a pair alias and a
  rejection-only generator are not separate domains; add a second sample for a
  genuinely separate domain, not to satisfy the rule twice.
- **PT8–PT9 — the seed and the counterexample.** The seed reproduces a failure;
  it is routing, not evidence. The durable regression is the promoted named
  example, and the recorded seed is what replays the failing run.
- **PT10–PT12 — boundaries and clauses.** Business thresholds stay readable as
  named examples with a why-note; a shared clause says what it proves; the
  canary matrix exercises every clause the law calls.
- **PT13–PT15 — the working shape.** Fast and pure, documented where the reader
  needs it, and paired with the named-example file beside it.
- **PT16–PT17 — the remaining judgement.** Delete laws that prove the same
  thing or are subsumed by a stronger one, and model a stateful contract as
  commands over a simplified model rather than ad-hoc invariants.

## Enforcement status

- **Shipped gate rules**: `compound-assertion` (C#), `property-one-law` (TS),
  `property-docblock` (TS and C#), `property-sampling-missing` (TS),
  `property-canary-missing`, `property-canary-shape`,
  `property-canary-control-row`, `property-canary-clause-coverage`,
  `property-clause-name`, `property-trigger-unmet`, `misplaced-property`,
  `unregistered-property-arbitrary`, `unnamed-property-generator` and
  `unrouted-property-seed`.
- **Planned**: none.
- **Review-only**: law strength and oracle independence (PT1–PT2), the promoted
  example (PT9), the performance half of PT13, the validity half of PT5–PT6,
  C# sampling (PT7), and PT16–PT17. No gate rule can see whether a law is the
  strongest one or whether a model matches the contract.

The complete property-file shape is a documented law (docblock), a named
generator, a sampling test (TypeScript; C# review-only) and a same-file canary;
the first property-shape finding in a file names that shape once.

Cite the convention, not the implementation: use `PT7` in a review, a commit or
a suppression note, and name a gate id such as `property-sampling-missing` only
when you mean the TypeScript gate. Rule ids are stack-specific where the
mechanics differ, so a TypeScript-only id is not a promise about C#; read the
enforcement status above for the stack in front of you.

## The seed is one policy in two mechanics

A suite never freezes a property run. The seed is how a failure is reproduced,
and a failure is investigated rather than pinned green.

- **C#/FsCheck** records the printed `(seed, gamma)` pair in a per-class ledger
  and replays it through the same law body in a separate theory. A property
  carries no `Replay` literal.
- **TypeScript/fast-check** routes every `fc.assert` through the package
  `PROPERTY_SEED` channel, which honours an override, the CI pin and a fresh
  local seed in that order. The seed never appears as a numeric literal.

Both stacks promote the shrunk counterexample to a named example, which is the
durable regression; the seed is only the replay handle.

Because both stacks rotate seeds, coverage must not depend on generated input.
Cover every branch the per-file floor requires with a deterministic named
example or fixed canary row; a single-file branch miss on unchanged code is the
symptom. Rerun the coverage command once before editing source, then move that
branch to a deterministic case rather than pinning `PROPERTY_SEED` or a
`Replay` literal.

## Where the shapes live

- [`property-testing.md`](property-testing.md) — the C#/FsCheck shape: law,
  generator and shrinker, seed ledger, sampling test, canary and layout.
- [`property-testing-typescript.md`](property-testing-typescript.md) — the
  TypeScript/fast-check shape: law, generator, seed channel, sampling test,
  canary and layout.
- [`test-review.md`](test-review.md) — the gate's rule catalogue and the
  why-note grammar.

`defined explain property-testing-conventions` serves this page from the pinned
image, offline.
