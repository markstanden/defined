---
Area: defined
Keywords: defined/effect-adapter, defined/adapter-surface, effect frontier, adapter, ambient effect, pure export, private helper, thin wiring, injection, capability, adapter floor
Summary: Run `defined explain defined/effect-adapter` for the rule and its owner; this doc is the preferred way to keep effects at a thin, declared frontier so neither adapter finding arises.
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

## Worked example

Illustrative:

```ts
// adapter: one declared capability, thin wiring
// .defined.json: "effects": { "allow": { "lib/clock.mts": ["clock"] } }
export function now(): Date {
    return new Date();
}

// core: a calculation over the injected value, no effect
export function isExpired(expiresAt: Date, now: Date): boolean {
    return expiresAt.getTime() <= now.getTime();
}
```

## Not the fix

- Adding the caller, a large orchestrator, to `allow`: the effect widens with
  the file and the whole file hides behind a lowered adapter floor.
- A `Why use adapter-surface here:` note for ordinary behaviour: the note records
  a genuine seam (a default argument that references an effectful local), not a
  pure formatter.
- Reaching an effect through a helper the lexical read cannot see: the rule's
  limits are not a design.

## Tested

- The frontier rules are adopted whole and staged only by a dated
  `legacyCodebase` migration. The calibration in
  [`docs/issues/adapter-surface-calibration.md`](../issues/adapter-surface-calibration.md)
  records the reach-model corrections that took 58 findings to 31 to 16.
- This doc's nudges resolve through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
