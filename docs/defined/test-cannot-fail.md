---
Area: defined
Keywords: no-assertions, literal-tautology, commented-out-assertion, swallowed-exception, unawaited-async-assertion, theory-without-data, focused-test, focused-suite, skipped-test, test hygiene, defect, vacuous test
Summary: Run `defined explain no-assertions` for the rule and its owner; this doc is the preferred way to make every test run, assert and fail, so the defect family cannot arise.
---

# test-cannot-fail: every test runs, asserts and can fail

> **Rule and owner:** run `defined explain no-assertions`. This doc is the
> remedy, not the rule text.

## Facts

- These are **defects**: the cause and the fix are mechanical, and no why-note
  can suppress them.
- Rules in this family: `defined explain focused-test`,
  `defined explain focused-suite`, `defined explain theory-without-data`,
  `defined explain skipped-test`, `defined explain literal-tautology`,
  `defined explain commented-out-assertion`, `defined explain no-assertions`,
  `defined explain unawaited-async-assertion`, `defined explain swallowed-exception`.
- The contract is
  [`standards/testing/test-review.md`](../../standards/testing/test-review.md) §
  Defects.

## The preferred move

One test, one behaviour, one assertion that can fail. The design moves:

- **Delete `.only`** and run the suite. A focused test is a debugging residue;
  committing it silently un-runs every sibling.
- **Await or return an async assertion.** An expression-arrow body returns it
  implicitly; a statement body needs the `await`.
- **Give a theory data.** A parameterised declaration with no rows executes zero
  cases and reports green; remove the parameterisation or add the rows.
- **Assert something the implementation controls.** A literal tautology
  (`value === value`, `expect(true)`) cannot fail for any input; assert the
  observed contract instead.
- **Delete a commented-out assertion.** It is not documentation; if the case
  matters, keep it as a test.
- **Rethrow or assert in a `catch`.** A swallowed exception accepts the wrong
  error, including none.
- **Cite a ticket on a skip**, in the declaration's own line or the contiguous
  comment above. A plain comment is not a reason.

## Worked example

Illustrative:

```ts
// before: the assertion never runs, and the catch hides the failure
it("rejects bad input", async () => {
    expect(parse("bad")).rejects.toThrow();
});

// after: the assertion is awaited and the failure is specific
it("rejects bad input", async () => {
    await expect(parse("bad")).rejects.toThrow(SyntaxError);
});
```

## Not the fix

- Adding a tautological assertion to a test that has none: it now "asserts" and
  still cannot fail.
- A why-note. Defects have no escape; `suppression-note` reports the attempt.
- Commenting out the test to silence it, or deleting the assertion and keeping
  the name.

## Tested

- Each defect is pinned by a red-first engine test in
  `runtime/lib/test-review/`; the 2026-12-10 temp-cleanup pair is an example of
  a rule added with its sweep.
- This doc's nudges resolve through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
