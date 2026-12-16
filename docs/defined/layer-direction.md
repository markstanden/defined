---
Area: defined
Keywords: defined/layer-direction, layered architecture, dependency direction, purity.layers, rank, architecture, why-note
Summary: Run `defined explain defined/layer-direction` for the rule and its owner; this doc is the preferred way to break an up-rank import so the finding cannot arise.
---

# defined/layer-direction: point the dependency downward

> **Rule and owner:** run `defined explain defined/layer-direction`. This doc is
> the remedy, not the rule text.

## Facts

- A repository declares its ranks in `purity.layers`: each entry names a
  non-negative `rank` and the `selectors` for its files. Lower is more
  foundational. The architecture step reports an import from a lower rank into
  a higher rank, at the import line. The contract is
  [`standards/architecture.md`](../../standards/architecture.md).
- Only ranked files are judged; an unranked file has no direction to hold, and
  an import to a file outside the judged set is not an edge. Type-only imports
  erase at runtime and are never a violation.
- The only escape is a `// Why use layer-direction here: <reason>` note above
  the import, and it stays counted in the step notice.

## The preferred move

Move the piece the lower rank needs **down** into the lower rank: a type, a
constant, a pure helper. The upward import then disappears, and the lower rank
gains a name for a concept it already owned.

If the lower rank genuinely needs to call upward, invert the direction: pass
the behaviour in as a parameter or a callback, or have the higher rank
subscribe to an event the lower rank exposes. Neither rank imports the other.

## Worked example

Illustrative:

```ts
// before: the store (rank 0) imports the app shell (rank 1)
// lib/store.mts
import { run } from "../app/run.mts";
export const store = run;

// after: the shared predicate moves down, and the shell consumes it
// lib/store.mts
export const store = 1;
// app/run.mts
import { store } from "../lib/store.mts";
export const run = store + 1;
```

## When not to break it

A deliberate up-rank reference — a static catalogue the core must name, or a
registry assembled by the outer layer — carries the note:

```ts
// Why use layer-direction here: the catalogue is a static table that names
// the adapters it registers.
import { adapters } from "../app/adapters.mts";
```

Keep the note narrow and factual; the gate counts noted violations, so a pile
of notes is visible debt.

## Declaring the ranks

```jsonc
"purity": {
  "layers": [
    { "rank": 0, "selectors": ["src/core/**"] },
    { "rank": 1, "selectors": ["src/app/**"] }
  ]
}
```

A selector matching no file, or a file claimed by two ranks, is a policy error:
a check that judges nothing must not read green. The ranks travel through the
ratchet like the other purity policy lists, so a branch cannot drop one.
