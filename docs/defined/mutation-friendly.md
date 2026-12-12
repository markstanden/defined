---
Area: defined
Keywords: mutation-friendly, mutation testing, survivor, predictor, functional core, total result, decisions as data, one grammar home, named predicate, in-process fake, oracle
Summary: Run `defined explain mutation-friendly` for the rule and its owner; this doc is the preferred way to design code and tests a mutation audit can kill.
---

# mutation-friendly: design the shape, not the line count

> **Rule and owner:** run `defined explain mutation-friendly`. This doc is the
> remedy, not the rule text.

## Facts

- Mutation score follows the shape of the unit, not its size. The five predictors
  are independent behaviours per assertion, grammar and branch density,
  equivalent-mutant surface, harness reach and surface homogeneity.
- Measured 2026-12: four Node/TypeScript scans, 55k mutants. Every survivor line
  was covered; the gap was assertion strength, not execution.
- The contract is
  [`standards/testing/mutation-friendly.md`](../../standards/testing/mutation-friendly.md).

## The preferred move

- **Functional core, imperative shell.** Decisions in pure functions; the shell
  parses, performs effects and prints.
- **Total results.** Return a named result per outcome, not `undefined`, `{}` or
  an empty array; one place a caller reads, one test per branch.
- **Decisions as data.** A table of cases beats a chain of `if`s; the table is
  the contract and a test can add a row.
- **One grammar home.** Parse a format once; a second parser is a second set of
  survivors.
- **Named predicates.** Extract `isX`/`hasX` when a condition already has a name.
- **One optional-spread helper**, one message table, thin wiring, bounded loops.
- **In-process seams.** Accept the runner, clock or reader so the test drives the
  error and boundary paths without a host.

The design test is the extraction contract: the helper names a decision, its
table or predicate is directly assertable, the caller test still owns the
outcome, and a canary proves the rule can fail. If extraction only moves the
same condition, the mutant set is unchanged.

## Worked example

Illustrative:

```ts
// before: a boolean flag and an untestable host read
function read(flag: boolean): string {
    return flag ? readFileSync("a") : readFileSync("b");
}

// after: the caller names the decision; the read is injected
type Source = { readonly file: string };
const PRIMARY: Source = { file: "a" };
const FALLBACK: Source = { file: "b" };

function read(source: Source, reader: (file: string) => string): string {
    return reader(source.file);
}

// no boolean parameter to branch on: the caller chooses
read(PRIMARY, readFileSync);
```

## Not the fix

- Chasing line count: splitting a function without changing the predictors moves
  survivors rather than removing them.
- Coverage as a proxy for oracle quality: a covered line with a weak assertion
  still survives.
- A test that reimplements the logic instead of importing the unit: it kills
  nothing.

## Tested

- The five predictors and the measured evidence are recorded in the standard; the
  gate's shape rules are the enforceable subset (2026-12-10).
- This doc's nudge resolves through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
