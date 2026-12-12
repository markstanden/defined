---
Area: defined
Keywords: defined/import-boundary, import boundary, dependency direction, layering, core, infra, allow, deny, relative import, architecture
Summary: Run `defined explain defined/import-boundary` for the rule and its owner; this doc is the preferred way to state the dependency direction in the policy rather than patching imports.
---

# defined/import-boundary: state the direction, not the file list

> **Rule and owner:** run `defined explain defined/import-boundary`. This doc is
> the remedy, not the rule text.

## Facts

- A boundary rule names the importing files (`from`) and exactly one of `deny`
  or `allow`; every gated file outside an `allow` set is denied.
- Only relative specifiers are edges. A bare package or built-in has no
  direction to hold.
- Type-only imports and re-exports cross freely; a literal `import()` and
  `require()` are judged; a computed specifier is unread.
- The contract is [`standards/node-purity.md`](../../standards/node-purity.md) §
  Import boundaries.

## The preferred move

Write the architecture as a direction: **core never reaches infrastructure**.
Use `allow` when the set of legal targets is small and stable (the core's own
layer), and `deny` when naming the forbidden edge is clearer. The rule is a
statement about layers; a growing deny list is a sign the layers are not named.

When a lower layer needs behaviour from a higher one, invert it: pass the
behaviour in as an interface the lower layer owns, or raise the caller. Moving
the import to a file outside the `from` selector is not a boundary; it is a
selector that no longer describes the layer.

Every selector must match a tracked file. A `from` that matches nothing judges
nothing, and a `deny` or `allow` that matches nothing is a configuration error,
not a clean run.

## Worked example

Illustrative:

```jsonc
{
    "purity": {
        "boundaries": [
            { "from": ["src/core/**"], "deny": ["src/infra/**"] },
            { "from": ["src/ui/**"], "allow": ["src/ui/**", "src/core/**"] },
        ],
    },
}
```

```ts
// before: core reaches infrastructure
import { openStore } from "../infra/store.mts";

// after: core owns the port; the infra adapter implements it
import type { Store } from "./store-port.mts";
```

## Not the fix

- Widening `allow` until the breach is legal: that erases the architecture the
  rule exists to state.
- A computed `import()` or a re-export chain to dodge the literal check: the
  edge still exists, and the limits are not a licence.
- Excluding the file from `scope.include`: the scope is base-owned by the
  ratchet, and a branch cannot widen the hole.

## Tested

- The closed-set `allow` complement landed in PR #181; the rule is pinned by the
  purity fixtures.
- This doc's nudge resolves through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
