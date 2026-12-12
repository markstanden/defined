---
Area: defined
Keywords: defined/import-cycle, import cycle, circular dependency, architecture, module graph, dependency direction, why-note
Summary: Run `defined explain defined/import-cycle` for the rule and its owner; this doc is the preferred way to break a cycle so the finding cannot arise.
---

# defined/import-cycle: break the cycle by moving the shared piece down

> **Rule and owner:** run `defined explain defined/import-cycle`. This doc is the
> remedy, not the rule text.

## Facts

- The step reports one finding per strongly connected component of the
  direct-import graph, at the import that closes it, with the cycle path in the
  message. The contract is
  [`standards/architecture.md`](../../standards/architecture.md).
- Type-only imports, bare specifiers and an extension-less import that names no
  directory index are not edges; test files are exempt.
- The only escape is a `// Why use import-cycle here: <reason>` note above the
  closing import, and it stays counted in the step notice.

## The preferred move

Find the piece both modules need and move it **down** into a module that
imports neither: a type, a constant, a pure helper, an interface. The cycle then
becomes a one-directional DAG, and the moving is the design work — the two
modules had a shared concept without a name.

If the two modules genuinely collaborate at runtime (a state machine, a
parent/child protocol), invert one direction: the lower module receives the
upper module's action as a parameter or a callback, or exposes an event the
upper module subscribes to. Neither module then imports the other.

## Worked example

Illustrative:

```ts
// before: order imports cart, cart imports order
// order.mts
import { inCart } from "./cart.mts";
export function total(order: Order) {
    return inCart(order) ? order.value : 0;
}

// after: the shared predicate moves down
// order-shape.mts
export function inCart(order: Order) {
    return order.state === "cart";
}
```

## When not to break it

A deliberate mutual reference — a codec pair, a parser and its printer that
share a node type — is one module conceptually and may carry the note:

```ts
// Why use import-cycle here: the pair is one state machine; the transition
// table needs both directions.
```

Keep the note narrow and factual; the gate counts noted cycles, so a pile of
notes is visible debt.
