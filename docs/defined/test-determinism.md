---
Area: defined
Keywords: ambient-clock, sleep, randomness, ambient-environment, ambient-locale, real-network, real-filesystem, process-spawn, debug-output, determinism, injection, in-process fake, why-note
Summary: Run `defined explain ambient-clock` for the rule and its owner; this doc is the preferred way to inject an effect at its seam so the test is deterministic by construction.
---

# test-determinism: control the effect, do not race it

> **Rule and owner:** run `defined explain ambient-clock`. This doc is the remedy,
> not the rule text.

## Facts

- Each rule names one uncontrolled input: the wall clock, a sleep, randomness,
  environment (including `process.argv` and `import.meta.env`), locale, a real
  network, the filesystem, a child process, or debug output left in the test.
- The contract is
  [`standards/testing/test-review.md`](../../standards/testing/test-review.md) §
  Rules with a why-note.
- Rules in this family: `defined explain ambient-clock`,
  `defined explain sleep`, `defined explain randomness`,
  `defined explain ambient-environment`, `defined explain ambient-locale`,
  `defined explain real-network`, `defined explain real-filesystem`,
  `defined explain process-spawn`, `defined explain debug-output`.

## The preferred move

Inject the effect at the seam the code already has, and pin the value in the
test. A clock is a parameter; a network client is a fake; a filesystem read is a
reader function; a runner is an argument. The test then drives the exact branch
without a host, a sleep or a lucky moment.

A date built from a literal, a template literal, `Date.parse` or a variable pins
its instant. A temp directory created for a test is cleaned in that test (see
`test-discovery-and-cleanup`). Debug output is removed, or asserted through the
code's message table, not printed.

When the effect **is** the subject — a clock boundary, a serialisation test over
a real temporary file, a launcher spawned because the spawn is the behaviour, a
test that pins a controlled process-vector default — control it and record why
with `// Why use <rule-id> here: <how it is controlled>`.

## Worked example

Illustrative:

```ts
// before: the result depends on when the test ran
it("expires the token", () => {
    expect(isExpired(issuedAt)).toBe(true);
});

// after: the test owns the instant
it("expires a token one second past its lifetime", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    expect(isExpired(issuedAt, now)).toBe(true);
});
```

## Not the fix

- A sleep long enough "to make it pass": the race is still there, now slower.
- A why-note when the effect is not the subject: the note records control, not
  avoidance.
- Seeding a random input without asserting the law; a fixed seed still hides the
  domain the test claims to cover.

## Tested

- The determinism rules are pinned by the engine's fixtures, including the
  literal-date and ambient-read boundaries.
- This doc's nudges resolve through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
