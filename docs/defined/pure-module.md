---
Area: defined
Keywords: defined/pure-module, purity, pure module, ambient effect, clock, filesystem, process, randomness, built-in import, adapter, dependency boundary, transitive, import chain
Summary: Run `defined explain defined/pure-module` for the rule and its owner; this doc is the preferred way to keep a selected module dependency-pure, directly and through the helpers it imports, so the finding cannot arise.
---

# defined/pure-module: keep the calculation free of ambient effects

> **Rule and owner:** run `defined explain defined/pure-module`. This doc is the
> remedy, not the rule text.

## Facts

- The rule rejects a runtime edge to any Node built-in, a loader, and an
  ambient effect in a selected file. The contract is
  [`standards/node-purity.md`](../../standards/node-purity.md) § Pure modules.
- The rule is also judged transitively: a runtime chain of relative imports
  from the selected module to a `purity.effects.allow` adapter is a finding
  naming the whole chain. A wrapper one helper deeper carries the same
  dependency, so it is reported rather than hidden.

## The preferred move

Pass the effect in. The selected module takes the value, or a function that
returns it, as a parameter; an adapter outside the module performs the read.
The module becomes a calculation over its inputs: `stamp(rows, at)` rather than
`stamp(rows)` reaching for the clock.

Ask whether the caller can feed the input. If it can, the module stays pure. If
it cannot, the effect belongs in an adapter and the module's signature changes —
that signature change is the design work, not an inconvenience.

## Worked example

Illustrative:

```ts
// before: the calculation reaches for the clock
export function stamp(rows: Row[]): Row[] {
    return rows.map((row) => ({ ...row, at: new Date() }));
}

// after: the caller owns the instant; the calculation is total
export function stamp(rows: Row[], at: Date): Row[] {
    return rows.map((row) => ({ ...row, at }));
}
```

A deterministic built-in is no exception. `node:path` is rejected too, because
the contract is dependency purity, not effect purity. Put the `join` outside
the selected module.

## Not the fix

- **Suppression.** An `eslint-disable`, a config override or a path change hides
  the finding; it does not remove the edge.
- **Hiding the wrapper.** Moving the import one relative helper deeper leaves
  the dependency and now fails with the chain named. Moving the adapter itself
  into `purity.effects.allow` is no better: the finding says the pure module
  reached it.
- **A frontier allow entry.** `purity.effects.allow` declares an ambient effect
  for the effect frontier; it does not make a module dependency-pure. The two
  contracts answer different questions.

## Tested

- The rule is opt-in: `purity.pureModules` selects files that already meet the
  contract, so adoption is selecting one genuine pure module at a time, not
  staging a finding (`standards/node-purity.md` § Adoption).
- This doc's nudge and its term resolution are pinned by
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
