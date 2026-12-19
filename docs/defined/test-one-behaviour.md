---
Area: defined
Keywords: missing-structure, multi-statement-act, compound-assertion, conditional-assertion, assertion-in-loop, else-branch-assertion, one behaviour, arrange act assert, test structure
Summary: Run `defined explain missing-structure` for the rule and its owner; this doc is the preferred way to keep one behaviour per test so the structure findings cannot arise.
---

# test-one-behaviour: one test, one observable behaviour

> **Rule and owner:** run `defined explain missing-structure`. This doc is the
> remedy, not the rule text.

## Facts

- These rules have a legitimate shape, so a real exception carries a why-note;
  the default is one behaviour per test.
- Rules in this family: `defined explain missing-structure`,
  `defined explain multi-statement-act`,
  `defined explain compound-assertion`,
  `defined explain conditional-assertion`,
  `defined explain assertion-in-loop`, `defined explain else-branch-assertion`.
- The contract is
  [`standards/testing/test-review.md`](../../standards/testing/test-review.md) §
  Rules with a why-note.

## The preferred move

Name the behaviour, then prove exactly it:

- **Label the phases.** `// Arrange`, `// Act`, `// Assert`; `Act & Assert` is
  one label only when the act is the assertion call. A single-expression arrow
  body needs no labels.
- **One act.** The act region is one depth-0 statement. Two outcomes pinned is
  two tests. A mutable call under `// Act & Assert` splits into `// Act` for
  the call and `// Assert` for its assertions.
- **One condition per assertion.** `Assert.True(a && b)` cannot say which broke;
  split it, or name the composite predicate and assert the name.
- **No conditional assertions.** An assertion inside an `if` may never run. A
  branch the test itself controls can be fine; a branch decided by the code under
  test is the rule.
- **One case per test.** A loop over cases reports the first failure and hides
  the rest. Split independent cases; looping one returned collection to assert
  each element is one behaviour and carries a why-note.

## Worked example

Illustrative:

```ts
// before: two outcomes, and a conditional assertion
it("formats and validates", () => {
    const out = format(input);
    if (strict) expect(out).toBe("ok");
    expect(validate(out)).toBe(true);
});

// after: one behaviour, named by the test
it("formats a value with surrounding whitespace", () => {
    const out = format("  ok  ");
    expect(out).toBe("ok");
});
```

## A table of cases is not one behaviour

A table of inputs is one behaviour per row, so register each row as its own
test. Asserting the whole table inside one test reports the first failing row
and hides the rest:

```ts
// before: one test walks every case, so a failure names no row
it("formats every case", () => {
    for (const row of CASES) expect(format(row.input)).toBe(row.expected);
});

// after: each case is its own test, named by its row
for (const row of CASES) {
    it(`formats ${row.label}`, () => {
        expect(format(row.input)).toBe(row.expected);
    });
}
```

## Not the fix

- A why-note over a genuinely combined test. The note records a legitimate shape
  (one collection asserted in a loop, a test whose ostensible two steps are one
  atomic behaviour), not a shortcut.
- Keeping the second assertion but moving it under a comment.
- Splitting the test by line count without naming the behaviour each half owns.

## Tested

- The structure rules are pinned by the engine's fixtures, including the
  phase-label and single-expression exemptions.
- This doc's nudges resolve through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
