# House import architecture

The default-on architecture check: import cycles are always judged, and a repo
may additionally declare ranked layers. There is no `.defined.json` key for the
cycle half: a repo with JS/TS files is judged. The check is read-only, so it
runs in the no-fix pass only. One finding per cycle, at the import that closes
it, with the cycle path in the message:

```text
lib/order.mts:12 import cycle: lib/order.mts → lib/cart.mts → lib/order.mts —
move the shared piece down, or record "Why use import-cycle here:" above the
import
```

## Where it runs

- The judged files are non-test JS/TS files in the content scope:
  `scope.include` when declared, or exactly the named files on
  `defined scan --files`. `scope.include` is base-owned by the ratchet, so a
  branch cannot narrow the judged set.
- The whole tracked inventory resolves targets, so an import to a file outside
  the selection is not an edge — the graph is over judged files only.
- Test files (`*.test.*`, `*.spec.*`) are exempt as nodes: a test may import
  the module it proves without closing a cycle.

## What is an edge

A runtime import whose specifier is relative (`./`, `../`):

- a static `import`, a re-export from a module, a literal `import()`, a literal
  `require()`, and a runtime `import x = require()`;
- the compiled spelling names the source module: `./store.mjs` is
  `store.mts`, `./a.js` is `a.ts`;
- a directory import (`./infra`) resolves its index module (`index.mts`,
  `index.ts`, …); a directory with no index is not an edge;
- type-only imports and re-exports are erased at runtime, so they are not
  edges — counting them manufactures cycles that cannot occur;
- a bare specifier is a package or a built-in and has no direction to hold;
- an extension-less file import (`./store`) does not resolve to `store.mts`:
  house law requires the extension, and the check states that limit rather than
  guessing.

A cycle is a strongly connected component with two or more files, or a file
that imports itself. Namespaces, conditionals and re-export chains are not
followed beyond the direct import: the cycle check proves the direct-edge graph,
not general reachability.

## The only escape

A note in the contiguous comment block above the closing import:

```ts
// Why use import-cycle here: the pair is one state machine; splitting it
// would duplicate the transition table.
import { next } from "./state.mts";
```

The finding is silent, but the step notice counts it (`1 noted cycle`). The
note sits on the import that would be reported; a note elsewhere in the file
does not apply.

## Ranked layers

Layers are the opt-in half, declared under `purity.layers` so a repo keeps one
architecture policy in one place:

```jsonc
"purity": {
  "layers": [
    { "rank": 0, "selectors": ["src/core/**"] },
    { "rank": 1, "selectors": ["src/app/**"] }
  ]
}
```

- **Lower is more foundational.** An import from a lower rank into a strictly
  higher rank is a finding at the import line:
  `layer direction: "src/core/store.mts" (rank 0) imports "src/app/run.mts" (rank 1) — move the dependency down, or record "Why use layer-direction here:" above the import`.
- **Same-rank and downward imports are free.** A rank is a direction, not a
  clique, and an unranked file has no direction to hold — the rule never
  guesses one.
- **Every rank is declared once**, and no file may sit in two ranks. A selector
  that matches no supported file, or a file claimed twice, is a policy error:
  a check that judges nothing must not read green. Test files are exempt, as
  they are from cycles, the frontier and boundaries.
- **The escape is the same shape** as the cycle note:
  `// Why use layer-direction here: <reason>` above the import, counted in the
  notice (`1 noted layer violation`).
- **Ranks travel through the ratchet** like the other purity policy lists, so a
  branch cannot drop one to dodge a finding.

The rule id is `defined/layer-direction`. Remedy and worked example:
[`docs/defined/layer-direction.md`](../docs/defined/layer-direction.md).

Ranks resolve against the whole tracked inventory, as the cycle step's targets
do: `scope.include` and `scan --files` narrow what is judged, not what a rank
may name, so a rank file outside the selection is simply not judged on that
run.

## Transitive purity for pure modules

A file declared in `purity.pureModules` promises dependency purity, and a
relative helper one import deeper is the same dependency. The step follows
runtime relative imports from each selected pure module and reports a chain
that reaches a file declared in `purity.effects.allow`:

```text
lib/pure.mts:1 pure module: "lib/pure.mts" reaches the effect adapter
"lib/adapter.mts": lib/pure.mts → lib/mid.mts → lib/adapter.mts — pass the
effect in, or move the calculation out of purity.pureModules
```

- One finding per pure module and reachable adapter, at the pure module's first
  import, naming a shortest chain. The rule id is `defined/pure-module`; remedy
  and worked example: [`docs/defined/pure-module.md`](../docs/defined/pure-module.md).
- Type-only imports are erased, so they never extend a chain — an erased type
  from a helper does not make the helper a dependency.
- Only pure modules are heads. A file in `purity.effects.scope` but not in
  `pureModules` is an orchestrator: it may call an adapter, so the search never
  starts there.
- **The `pureModules` selectors resolve over the whole tracked inventory**,
  like ranks above, and `effects.allow` names exact files: `scope.include` or
  `scan --files` narrows what is judged, never what a selector may name. The
  search is over judged modules, as the cycle graph is, so a narrowed run only
  reports chains whose helpers it judged.

## Limits

- One finding per component, not per cycle: a component holds every cycle
  between its files, and one repair usually breaks all of them.
- A locally declared `require` is indistinguishable from the ambient loader in
  the parsed source, so a shadowed `require("./x")` is read as an edge.
- The graph is file-level: a cycle that only exists through a re-export chain
  is reported at the imports that form it, not at the consumer two modules
  away.
- No cache in v1. The step parses every judged file on every run; the
  `--timings` sink names its cost.
