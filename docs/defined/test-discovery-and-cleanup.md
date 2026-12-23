---
Area: defined
Keywords: test-discovery-parity, dotnet-test-discovery-parity, temp-cleanup-after, temp-cleanup-missing, discovery, suite command, orphan test, temp directory, mkdtemp, cleanup
Summary: Run `defined explain test-discovery-parity` for the rule and its owner; this doc is the preferred way to keep every test reached by the suite and every temp cleaned inside its test.
---

# test-discovery-and-cleanup: no orphan tests, no leaked temps

> **Rule and owner:** run `defined explain test-discovery-parity`. This doc is
> the remedy, not the rule text.

## Facts

- `test-discovery-parity` compares the declared suite command with the whole git
  inventory: a tracked Node/TypeScript test file the suite never reaches is a
  finding, as is a selector that reaches no file.
- `dotnet-test-discovery-parity` does the same for a test project not reached by
  `coverage.dotnet.command`. Measured on a .NET integration corpus, 2026-12-12: a config declaring
  one suite against 27 test projects needed 26 project-file notes to pass, and
  `scan --files` does not avoid them (private lake calibration record).
  `dotnet.testProjects` is the declared-suite allowlist (`*.csproj` paths):
  listed test projects are still judged, while tracked test projects omitted
  from the list are reported as one selection notice instead of findings. The
  ratchet unions the list with the base, so a branch cannot remove a base entry.
- `temp-cleanup-after` reports a direct `mkdtemp`/`mkdtempSync`, or a direct
  call to a same-file top-level helper that creates a temp directory without
  cleaning it, cleaned only in a file-level `after()`/`afterAll()`;
  `temp-cleanup-missing` reports no prompt cleanup at all. The helper trace is
  one hop; imported and nested helpers, a helper whose return type contains an
  object-literal brace, and calls through an alias are unread. A temp root
  created through an imported helper or a same-file helper beyond the one-hop
  trace is the ceiling: record it with a why-note above the test.
- The contract is
  [`standards/testing/test-review.md`](../../standards/testing/test-review.md) §
  Rules with a why-note.
- Rules in this family: `defined explain dotnet-test-discovery-parity`,
  `defined explain temp-cleanup-after`,
  `defined explain temp-cleanup-missing`.

## The preferred move

- **Keep the suite globs in step with the files.** A test file the command does
  not select is not coverage. When a suite is deliberately separate, say so with
  a file-level `// Why use test-discovery-parity here: …` note in the test
  file's top comment block, or for .NET an `<!-- Why use
  dotnet-test-discovery-parity here: … -->` note in the project file.
- **Clean a temp inside the test that created it**: a `try/finally`, a `t.after`
  registered in the test, or an `afterEach` that removes the root. Prompt cleanup
  survives a failing test; a file-level `after()` runs too late and leaks until
  the suite ends. A suite-shared root is the exception: record it with a why-note.
  An imported helper or a same-file helper beyond the one-hop trace is the
  ceiling; record it with a why-note above the test.

## Worked example

Illustrative:

```ts
// before: a failing test leaks the directory until the suite ends
const root = await mkdtemp(join(tmpdir(), "defined-"));
after(() => rm(root, { recursive: true }));

// after: cleanup is prompt and local to the test
test("writes the report", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "defined-"));
    t.after(() => rm(root, { recursive: true }));
    // ...
});
```

## Not the fix

- A file-level `after()` as the only cleanup: that is the sibling `-after`
  finding, not a fix.
- A suite command that names every file by hand and drifts; an opaque command or
  a shell expansion the gate cannot read is unproven, never clean.
- A why-note that records nothing about control: the note must say how the
  shape is controlled or why the rule does not apply.

## Tested

- The discovery and temp pair are pinned by red-first engine tests; the 2026-12-10
  adoption shipped the temp pair with its sweep.
- This doc's nudges resolve through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
