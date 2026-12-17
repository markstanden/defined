---
Area: defined
Keywords: defined/effect-adapter, defined/adapter-surface, effect frontier, adapter, ambient effect, pure export, private helper, thin wiring, injection, capability, adapter floor, ports and adapters, facade, console
Summary: Run `defined explain defined/effect-adapter` for the rule and its owner; this doc is the preferred way to keep effects at a thin, declared frontier so neither adapter finding arises, and it shows the canonical ports-and-adapters facade.
---

# defined/effect-frontier: keep each effect in a thin, declared adapter

> **Rule and owner:** run `defined explain defined/effect-adapter`, then
> `defined explain defined/adapter-surface`. This doc is the remedy, not the
> rule text.

## Facts

- `defined/effect-adapter` rejects an effect the file's `allow` entry does not
  name, a dynamic load, and a declared effect the file never uses.
- `defined/adapter-surface` rejects an exported function or private top-level
  helper that reaches none of its file's declared capabilities. A nested
  closure is part of the function holding it, not a separate declaration.
- The contract is [`standards/node-purity.md`](../../standards/node-purity.md) §
  The effect frontier and The adapter surface.
- The reference facade in this repository is
  `runtime/lib/adapters/{clock,console,env,fs,process}.mts`: one capability per
  file, each exporting its port interface beside its node adapter object.

## The preferred move

Move the **read** to the adapter and the **decision** to the core. An adapter
should be small, injectable wiring whose every top-level function reaches a
declared capability; a formatter, label or resolver sitting beside the effect is
behaviour hiding behind an adapter floor. Move it into its own module — the
move applies whether the helper is exported or private.

The test is the thin-wrapper question: can you name the one capability this
file owns? If the file is a large orchestrator, it is both an over-broad effect
owner and a file hiding behind a lowered adapter floor. Split it.

Declare only the effects used. A stale `allow` entry is dead policy; a declared
effect the file never exercises is a finding, not a harmless surplus. The
inverse is also deliberate: an undeclared effect in a scope file means the
frontier is wrong, not that the code is special.

## The canonical facade

### The clock adapter

The port and its adapter are co-located so the interface is imported with
`import type` (erased at runtime) while the adapter module still executes for
the coverage floor.

<!-- snippet: clock-adapter -->

```typescript
/** The wall-clock capability the gate depends on. */
export interface Clock {
    /** The current instant. */
    now(): Date;
    /** The current UTC calendar date as `YYYY-MM-DD`. */
    todayIso(): string;
}

/**
 * Read the wall clock once.
 *
 * @returns The current instant.
 */
export function now(): Date {
    return new Date();
}

/**
 * Format the current instant as its UTC calendar date.
 *
 * @returns The UTC date as `YYYY-MM-DD`.
 */
export function todayIso(): string {
    return now().toISOString().slice(0, 10);
}

/** The node-backed Clock adapter. */
export const nodeClock = { now, todayIso } satisfies Clock;
```

### The console adapter

Console output is its own capability, not a detail of another adapter. An app
that writes message lines adds `adapters/console.mts` with
`allow: ["console"]`; the port and adapter are co-located like the clock
adapter, and every function writes exactly one line. Deciding the text of a
line or formatting its fields stays in the core: the adapter is wiring only.
The process adapter's `writeStdoutLine`/`writeStderrLine` own raw process
streams, not console calls; pick one capability at the composition root rather
than nesting `console` inside `process`.

<!-- snippet: console-adapter -->

```typescript
/** The console capability the gate depends on. */
export interface ConsoleHost {
    /** Write one line to stdout. */
    log(input: { line: string }): void;
    /** Write one line to stderr. */
    error(input: { line: string }): void;
}

/**
 * Write one line to stdout.
 *
 * @param input The line to write.
 * @param input.line Line text without a trailing newline.
 */
export function log({ line }: { line: string }): void {
    console.log(line);
}

/**
 * Write one line to stderr.
 *
 * @param input The line to write.
 * @param input.line Line text without a trailing newline.
 */
export function error({ line }: { line: string }): void {
    console.error(line);
}

/** The console-backed ConsoleHost adapter. */
export const nodeConsole = { log, error } satisfies ConsoleHost;
```

### A pure core over an injected instant

The calculation takes the instant as an argument and imports no effect. It is a
pure module first: test it directly with a literal date.

<!-- snippet: pure-core -->

```typescript
/** Whether a subscription with `expiresAt` has expired at the injected instant. */
export function isExpired({
    expiresAt,
    now,
}: {
    expiresAt: Date;
    now: Date;
}): boolean {
    return expiresAt.getTime() <= now.getTime();
}
```

### A fake-port use-case test

The use case takes a port slice (`Pick<Clock, "now">`), so a test passes a plain
object fake and never touches the wall clock.

<!-- snippet: fake-port-use-case -->

```typescript
/** Whether a plan is active at the instant the injected clock reports. */
export function isPlanActive({
    expiresAt,
    clock,
}: {
    expiresAt: Date;
    clock: Pick<Clock, "now">;
}): boolean {
    return !isExpired({ expiresAt, now: clock.now() });
}

/** Example fake-port use-case test pinned by the guidance doc. */
export function fakePortUseCaseTest(): Promise<void> {
    return test("a plan is inactive when the fake clock is past expiry", () => {
        // Arrange
        const clock = { now: () => new Date("2026-12-18T00:00:00Z") };
        const expiresAt = new Date("2026-12-17T00:00:00Z");

        // Act
        const active = isPlanActive({ expiresAt, clock });

        // Assert
        assert.equal(active, false);
    });
}
```

### An adapter round-trip test

The adapter owns the one real read; its test pins the platform clock with mock
timers, so the round trip is deterministic.

<!-- snippet: adapter-round-trip -->

```typescript
test("now returns the current instant", (t) => {
    // Arrange
    t.mock.timers.enable({
        apis: ["Date"],
        now: new Date("2026-01-02T03:04:05Z"),
    });

    // Act
    const instant = now();

    // Assert
    assert.equal(instant.toISOString(), "2026-01-02T03:04:05.000Z");
});
```

## The port surface

Each port exports named functions taking one object and a `node*` object that
satisfies the interface (`nodeFs`, `nodeClock`, `nodeConsole`, `nodeEnv`,
`nodeProcess`). The
filesystem surface is the whole set the gate's steps use:

| port operation                                       | node adapter body                                                                            |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `readText({ path })`                                 | `readFile(path, "utf8")`                                                                     |
| `readTextSync({ path })`                             | `readFileSync(path, "utf8")`                                                                 |
| `writeText({ path, text })`                          | `writeFile(path, text)`                                                                      |
| `writeTextSync({ path, text })`                      | `writeFileSync(path, text)`                                                                  |
| `existsSync({ path })`                               | `existsSync(path)`                                                                           |
| `isFileSync({ path })`                               | `existsSync(path) && statSync(path).isFile()`                                                |
| `list({ path })`                                     | `readdir(path, { withFileTypes: true })`, mapped to `DirEntry { name, isDirectory, isFile }` |
| `makeTempDir({ parent, prefix })`, `makeTempDirSync` | `mkdtemp`/`mkdtempSync` on `join(parent, prefix)`                                            |
| `removeTree({ path })`, `removeTreeSync`             | `rm`/`rmSync(path, { recursive: true, force: true })`                                        |
| `copyTreeSync({ from, to })`                         | `cpSync(from, to, { recursive: true, verbatimSymlinks: true })`                              |

`Clock` is `{ now(), todayIso() }`, `ConsoleHost` is
`{ log({ line }), error({ line }) }`, `Environment` is
`{ read({ name }), all(), tmpdir(), homedir() }`, and `ProcessHost` is
`{ writeStderrLine({ line }), writeStdoutLine({ line }), cwd(), argv(), pid(),
setExitCode({ code }), onSignal({ signal, listener }), offSignal({ signal,
listener }) }`.

## The one-capability rule

One adapter owns one capability. A file needs its capability's single
`allow` entry, not a grab-bag: when a step needs both the temp directory and a
filesystem write, it composes the ports rather than widening one file, so
`env.tmpdir()` feeds `fs.makeTempDir({ parent: env.tmpdir(), prefix })`. The
same capability is named `fs`, `clock`, `console`, `env` or `process` in every
repo; an app that needs console output adds `adapters/console.mts` with
`allow: ["console"]`, because console is documented separately from process
streams.

## Existing adopters and the ratchet

A branch may remove an adapter entry or narrow its capability set, and may add
an entry for a path absent from the base revision's file inventory — so a new
adapter lands in the same PR as its `allow` entry. A new exemption or
capability for a path already in the base is ignored until it lands on the base.
An unavailable base inventory fails closed and ignores working-only entries.

## Anti-patterns

- **A multi-capability adapter:** `env.tmpdir()` inside the filesystem adapter
  widens the frontier and muddies the single capability the file owns. Pass the
  parent directory in.
- **A policy-first forwarder:** a file that only calls another declared adapter
  cannot hold a new `allow` entry — `effect-adapter` sees no direct effect and
  reports the declaration as unused. Declare the file that owns the effect.
- **A console wrapper inside another adapter:** `console.log` belongs to
  `console`, not `process` or `fs`; add `adapters/console.mts` with
  `allow: ["console"]` and pass the line in from the core. The process
  adapter's stream writes own raw process output, not console calls.
- **A formatter in the console adapter:** the adapter writes the injected line;
  deciding its text or fields belongs in the core, where a fake console test
  pins the exact message.
- **Adding the caller, a large orchestrator, to `allow`:** the effect widens
  with the file and the whole file hides behind a lowered adapter floor.
- **A `Why use adapter-surface here:` note for ordinary behaviour:** the note
  records a genuine seam (a default argument that references an effectful
  local), not a pure formatter.
- **Reaching an effect through a helper the lexical read cannot see:** the
  rule's limits are not a design.

## Tested

- The frontier rules are adopted whole and staged only by a dated
  `legacyCodebase` migration. The calibration in
  [`docs/issues/adapter-surface-calibration.md`](../issues/adapter-surface-calibration.md)
  records the reach-model corrections that took 58 findings to 31 to 16.
- This doc's nudges resolve through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts),
  and every TypeScript block above is pinned verbatim to its source by
  [`runtime/lib/effect-frontier-snippets.test.mts`](../../runtime/lib/effect-frontier-snippets.test.mts).
