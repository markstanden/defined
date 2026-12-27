# House purity and CQS

Opt-in, image-owned checks for four independent contracts: a **pure module**
takes no runtime dependency, reads no enumerated ambient effect and does not
mutate its inputs; an **effect frontier** confines each ambient effect to the
adapters that declare it; an **import boundary** states which direction the
dependency graph may not cross; a **declared command** returns no value, and a
**declared query** writes no observable state. Nothing runs until
`.defined.json` opts in.

The checks reuse the pinned ESLint engine and TypeScript parser, but not the
consumer's ESLint setup: `eslint.disable`, a repo-owned `eslint.config.*`, its
`ignores`/rules, inline disable comments and restored dependencies do not affect
this step. Per-file verdicts are reused only under an identity of the tool pin,
the purity config and rule module, the resolved policy JSON and the gated JS/TS
inventory hash, so a policy, source or parser change is a new identity and
cannot replay a stale green.

## Enable it

The config example lives in the README (`purity` key); each list works alone.
The short version:

```json
{
    "purity": {
        "pureModules": ["lib/system-status.mts", "lib/derive/**/*.ts"],
        "commands": [{ "file": "lib/receipts.mts", "name": "saveReceipt" }],
        "queries": [{ "file": "lib/receipts.mts", "name": "readReceipt" }],
        "effects": {
            "scope": ["lib/**", "src/core/**"],
            "allow": {
                "lib/proc.mts": ["subprocess"],
                "lib/lock.mts": ["fs", "clock", "timer"]
            }
        },
        "boundaries": [
            { "from": ["src/core/**"], "deny": ["src/infra/**"] },
            { "from": ["src/ui/**"], "allow": ["src/ui/**", "src/core/**"] }
        ]
    }
}
```

- `pureModules` is a list of **positive** repo-relative paths or globs:
  `*` matches within one segment, `**` spans zero or more whole segments, `?`
  matches one non-separator character. Every selector must match at least one
  supported in-scope JS/TS file; overlap is deduped. Test files (`*.test.*`,
  `*.spec.*`) are never selected, so a directory glob may cover a folder of
  colocated tests; a selector matching only test files is a configuration
  error, not a silent pass.
- `commands`/`queries` name exact repo-relative JS/TS files and local top-level
  binding names. Both strings and the file extension are validated.
- Omission opts out. An empty object opts out. The same `file` + `name` cannot
  be both a command and a query.
- Selection is against the gate's normal git scope: tracked plus untracked,
  non-ignored files. An ignored file is outside the scope, so a selector for it
  matches nothing (a configuration error, not a pass).

## The rules

| rule id                   | contract                                                                                                                                                                      | rejected                                                                                                                                                                                                                                                                                                                           | allowed                                                                                                                                                                                                                    |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defined/pure-module`     | a selected file takes no runtime Node built-in edge, no loader, no ambient effect, does not write a parameter's property, and reaches no declared effect adapter transitively | bare/`node:` built-in imports and re-exports, side-effect imports, empty `export {} from`, dynamic `import()`, ambient `require`, runtime `import x = require()`, the ambient globals below, `Date()`/`new Date()`/`Date.now`/`Math.random`, `input.count = 1`, a runtime relative chain reaching a `purity.effects.allow` adapter | type-only imports/exports, static imports of ordinary dependencies, relative pure helpers that reach no declared adapter, `Math.max`, `new Date(0)`, `Date.parse`, shadowed names, local accumulators                      |
| `defined/cqs-command`     | a declared command returns no value                                                                                                                                           | `return value`, expression-bodied arrows, async payloads, `return undefined` where `undefined` is shadowed                                                                                                                                                                                                                         | fallthrough, bare `return`, unshadowed `return undefined`, `return void call()`; returns inside nested callbacks                                                                                                           |
| `defined/cqs-query`       | a declared query writes no parameter property, captured binding or ambient global                                                                                             | `input.count = 1`, `state = value` on an outer/module binding, `delete`, `++`, `for…of` assignment to an outer binding                                                                                                                                                                                                             | reading external state, local accumulators, returning a calculated value                                                                                                                                                   |
| `defined/cqs-targets`     | every declared symbol resolves to a supported, implemented top-level declaration                                                                                              | missing symbol, overload signatures without an implementation, methods, generators, `let`/`var`-bound functions, non-callable values                                                                                                                                                                                               | top-level function declarations, const-bound arrows/function expressions, exported or private, async                                                                                                                       |
| `defined/effect-adapter`  | a frontier file uses no effect its `allow` entry does not name, and loads nothing dynamically unless the enclosing statement carries a `Why use dynamic-import here:` note    | an undeclared effect (an effect built-in import, an ambient global, `Date()`/`now`, `Math.random`, a timer), an unnoted `import()`, `require()`, a declared effect the file never uses                                                                                                                                             | a declared effect, deterministic built-ins (`node:path`, `node:url`, `node:crypto`), static relative helpers, types, a colocated test file, a noted dynamic-import seam                                                    |
| `defined/adapter-surface` | every function of an allow-listed adapter, exported or private top-level, reaches one of that file's capabilities, directly or through a local function it calls              | a pure exported function, private top-level helper or public class method that reaches no declared effect                                                                                                                                                                                                                          | an export or helper that reaches a declared effect, one-hop forwarding to an effectful local, a call into another declared adapter, a nested closure, exported constants and types, a `Why use adapter-surface here:` note |
| `defined/import-boundary` | a file matched by a boundary rule does not import a target the rule denies                                                                                                    | a static import, a re-export, a literal `import()` or `require()` of a denied relative target, and any target outside the rule's `allow` set                                                                                                                                                                                       | type-only imports and re-exports, bare package and built-in specifiers, an allowed target or a direction no rule names                                                                                                     |

The rules are deliberately distinct: an effect frontier confines an effect to
its named adapters without judging a module's dependency direction, while a
pure module rejects every built-in. A clock read in a declared query passes
CQS and fails if its file is also declared pure. A command that atomically
returns a receipt is outside the strict command list unless the owner elects to
change that contract — never drop an externally required return to satisfy the
gate.

## The effect frontier

`purity.effects` answers one question: **where may an ambient effect live?**
`scope` is the code the answer is about (repo-relative paths or globs);
`allow` names the file that owns each effect. Every other file inside the
scope may use none, so an effect cannot drift into a module that happens to
need it.

The frontier is the thin-wrapper check. An allow-list entry that names a large
orchestrator is the failure mode it exists to catch: the file may use its
declared effect, and nothing else. When a module needs an effect to compute
something, move the read to an adapter and pass the value in — the same remedy
`defined/pure-module` gives.

- **Coverage follows the same shape.** A declared adapter faces
  `coverage.node.adapterMinimums` when declared (line required, every metric at
  least 80) and `fileMinimums` otherwise. The branches an adapter cannot reach
  are the effect boundary itself, so a thin adapter declares the lower floor it
  needs and nothing is lowered implicitly. That makes a large orchestrator
  declared as an adapter doubly wrong — it gains an effect it should not have
  and hides behind the adapter floor — so keep adapters small and injectable.
  The aggregate floor still counts the file.

- **Vocabulary.** `clock` (`Date()`, `new Date()`, `Date.now`,
  `performance.now`, `node:perf_hooks`), `timer`
  (`setTimeout`/`setInterval`/`setImmediate`, `Atomics.wait`,
  `Atomics.waitAsync`, `Atomics.notify`, `node:timers`), `random`
  (`Math.random`, ambient `crypto.randomUUID` and the other `crypto.random*`
  members), `console` (`console.*`, `node:console`), `env` (`process.env`,
  `import.meta.env`, `node:os`),
  `process` (any other `process.*`, `node:process`), `fetch`,
  `fs` (`node:fs`, `node:fs/promises`, `node:sqlite`, any subpath),
  `subprocess` (`node:child_process`, `node:worker_threads`, `node:cluster`),
  `network` (`node:http`, `https`, `http2`, `net`, `dns`, `tls`, `dgram`).
- **An unlisted built-in is treated as deterministic.** `node:path`,
  `node:url`, `node:crypto`, `node:util`, `node:assert` and the rest need no
  declaration. That is the gate's default, not a proof about every module: the
  table is the contract, and one that gains an effect upstream is a table
  update. This is the difference from `defined/pure-module`, which bans every
  built-in because its contract is dependency purity, not effect purity.
- **Imported `node:crypto` random members are unread.** A named import such as
  `import { randomUUID } from "node:crypto"` is neither recorded as `random` nor
  rejected as one, so it cannot count towards a `random` declaration. To make
  the effect visible and judged, call the ambient
  `globalThis.crypto.randomUUID()` (or another ambient `crypto.random*` member)
  from a `random` adapter, or inject a random function through a port.
- **A deliberate dynamic-import seam carries a note.** A `// Why use dynamic-import here: <reason>` comment directly above the enclosing statement records why a runtime path load is inherent; without it any dynamic import is a finding. Static imports remain the default.
- **A scope file with no `allow` entry is a pure-by-default participant.** Its
  effect use is a finding, and the message names the config key to add.
- **Allow entries ratchet by path.** A branch may remove an entry or narrow its
  capabilities, and may declare an adapter for a path absent from the base
  revision or outside the base frontier's scope; a new exemption or capability
  for a path already inside the base frontier is ignored. The notice names the
  base-tracked path and its base versus working capabilities: a base-tracked
  path inside the base scope keeps base capabilities, while a new adapter file
  path or a path outside the base scope takes the new capability on the branch.
  An unavailable base inventory ignores every working-only entry.
- **A scope of only declared adapters is a policy error.** The repo would have
  opted into the frontier and exempted every file it judges, so the run fails
  naming the widening: cover the code you own (for example the
  `coverage.node.source` selectors).
- **Test files are exempt**, like the house ESLint floor: a test drives the
  effects it proves. `*.test.*` and `*.spec.*` are never part of the frontier.
- **A declaration the file never exercises is a finding.** An allow-list entry
  is a claim about the code; a stale one is dead policy and rots silently
  otherwise. The same goes for a `scope` selector that matches nothing — that
  is a configuration error, not a clean run.
- **Judged scope.** A declared frontier widens a whole-repository run to every
  file the scope covers, because "no file outside a declaration uses this" is
  the contract. A `scan --files` run judges the named files instead, as for
  every other content step.

Limits: detection is by named form. An alias (`const p = process`), a computed
specifier (`import(name)`), an effect reached through a helper, a random member
imported from `node:crypto` (`randomUUID`), and `require` bound by
`createRequire` are unread. A computed key is read where its static prefix names
the capability — `process.env[name]` is `env` — and its outermost static chain
reports once. Grouping is deliberately coarse within a category —
`process.cwd()` and `process.kill()` are both `process*` — so the declaration
states the capability, not every call site.

## The adapter surface

An allow-listed file is wiring, so every function it declares at the top level,
exported or private, must reach one of the capabilities declared for it —
directly (an effect site anywhere in the function, parameter defaults included),
or through a local function it calls, transitively within the file. Any runtime
import from another declared adapter counts as reaching those capabilities too,
including an imported utility that is itself pure.

- **An import from a declared adapter is reach, even for a pure utility.** Every
  runtime binding imported from another declared adapter counts as reaching
  that adapter's capabilities. A shared pure helper such as `isRecord` placed in
  an fs adapter is therefore still a pure helper inside an adapter, and its
  importers are marked as reaching fs, masking pure helpers in the importer.
  Keep shared pure helpers in a pure module (for example `validate-pure.ts`)
  and import them from there.
- **A pure export or private helper is the finding.** A formatter, a label or a
  resolver sitting in an adapter is behaviour behind the adapter's declared
  coverage floor, whether or not it is exported; move it into its own module.
  Exported constants and types are not behaviour and are exempt. Moving a pure
  export out can expose caller findings: a function in another declared adapter
  that relied on importing the moved symbol for reach now reaches nothing and
  becomes an `adapter-surface` finding, so clean up those callers in the same
  change rather than restoring the helper.
- **Tests prove the observable effect, not shape.** An adapter or facade test
  asserts what the effect did — the instant returned, the line written, the
  bytes round-tripped — not exported names, object keys or `typeof` shape. A
  shape-only test passes a broken adapter and merely inflates coverage.
- **A nested closure is not a declaration.** A callback or arrow inside a
  function body is part of that function, so only top-level declarations are
  judged — an effectful export may hold a pure inner helper without a second
  finding.
- **A deliberate seam carries a note.** `Why use adapter-surface here:` above
  the export records a genuine seam instead of contorting the code. A default
  argument that _references_ an effectful local without calling it
  (`sink = writeToStderr`) is unread, and the note is the honest remedy.
- **The rule follows reach, not declaration.** An effect the file reaches but
  never declares is `defined/effect-adapter`'s finding, reported once there.

Limits: a call through a variable, a property or a cross-file function is
unread — only a direct call to a local function, a local function handed to a
call by reference (`mounts.flatMap(mountEntryProblems)`), or a name imported
from a declared adapter forwards. A parameter that shadows a local name is a
different binding and is not followed; a local variable or nested closure that
rebinds one is still read by name, which is the model's ceiling. An overload
signature carries no body, so only the implemented declaration is judged. An
exported class is judged by its public methods; a binding re-exported from
another module and an expression-bodied default export are unread, because the
first is owned and measured where it is declared and the second carries no name
to report.

## Import boundaries

`purity.boundaries` states which direction the dependency graph may not cross.
Each rule names the importing files (`from`) and exactly one of two target
lists: `deny` names the modules they may not reach, while `allow` names the only
modules they may reach, so every gated file outside the set is denied to them.
A rule declares one of the two, never both and never neither; every direction no
rule names stays legal.

- **Selectors resolve before the rule runs.** The step expands the lists
  against the git inventory, so the baked rule compares one resolved relative
  specifier against an exact path set and never carries the glob dialect.
- **`allow` compiles to a deny set.** The step resolves the allowed files and
  denies each `from` file every supported file outside the set, so one flattened
  policy shape reaches the rule and `allow` and `deny` cannot disagree about a
  target.
- **Only relative specifiers are edges.** A bare name is a package or a
  built-in and has no direction to hold, so boundaries say nothing about it.
  That is also why this contract composes with the effect frontier rather than
  replacing it.
- **Type-only imports and re-exports cross freely** — they erase at runtime,
  the same reasoning `defined/pure-module` applies.
- **A literal `import()`, `require()` and a runtime `import x = require()` are
  judged**; a computed specifier is unread, like every other file-local rule.
- **Both spellings of a module count.** A source file compiles to a different
  extension, so `../store.mjs` names `../store.mts` in an emitting repository;
  the deny list matches either. A directory import (`../infra`) is a breach when
  the index module it resolves to is denied; a directory that merely contains a
  denied one is not.
- **Every selector must match a file.** A `from` selector that matches nothing
  judges nothing, and a `deny` or `allow` selector that matches nothing is a
  configuration error, not a clean run.
- **A boundary-only policy judges its `from` files.** The step widens the run to
  every file the policy constrains, so the rule needs no separate selection.
- **Test files are exempt as importers**, as from the frontier: a test may
  legitimately reach across the boundary it proves. A test file is still an
  ordinary target for an `allow` complement, so name it in the allowed set if a
  source file legitimately imports it.

Limits: this is a direct-edge check, not a graph analysis. It does not detect
cycles, a dependency reached two modules away, or a target imported through a
re-export chain. House law requires extensioned relative imports, so `./a` does
not resolve to `./a.mts` here either. An `allow` rule closes the set over the
**gated content scope** (`scope.include`), not the whole inventory: a target
outside the scope is never judged, and `scope.include` is base-owned by the
ratchet, so a branch cannot widen the hole. The flattened policy travels through
a temporary JSON file staged by the step, not one environment string, so an
`allow` complement is carried intact however large it grows. The file is
removed when the run returns.

## Ranked layers

`purity.layers` states the repository's ranks so the architecture step can
enforce dependency direction: each entry names a non-negative `rank` and the
`selectors` for the files that belong to it. Lower is more foundational, and a
runtime import from a lower rank into a higher rank is a finding. Ranks are
declared under `purity` for one policy home, but the step that judges them is
`architecture`, which owns the import graph; the rule id is
`defined/layer-direction`.

- **Only ranked files are judged.** An unranked file has no direction to hold,
  and the rule does not guess a rank for it.
- **Same-rank and downward imports are free.** A rank states a direction, not a
  clique: files in one rank may import each other.
- **A file claimed by two ranks is a policy error**, as is a selector matching
  no supported file: a check that judges nothing must not read green.
- **Test files are exempt**, as from the frontier and boundaries.
- **Type-only imports cross freely**, because they erase at runtime.
- **A layers-only `purity` object does not start the purity step.** It declares
  nothing this step judges, so the step skips with a notice naming the
  architecture step; otherwise an architecture-only policy would fail as an
  empty purity selection.

The escape is a `// Why use layer-direction here: <reason>` note above the
import; the notice still counts it. Contract and worked remedy:
[`architecture.md`](architecture.md) and the `defined explain
layer-direction` remedy doc.

## Staging a pre-existing violation

`defined/effect-adapter` and `defined/adapter-surface` are adopted whole, so an
existing violation is staged by a dated `legacyCodebase` entry rather than by
narrowing the rule or exempting a file:

```jsonc
"legacyCodebase": {
    "migrations": [
        {
            "rule": "defined/effect-adapter",
            "from": "off",
            "to": "on",
            "owner": "mark",
            "ticket": "#123",
            "due": "2027-01-01"
        }
    ]
}
```

- The step lints the base tree with the same resolved policy and keys each
  finding by `path:rule:<trimmed source line>`. A base key is grandfathered up
  to its count; a new key fails from the first commit. An insertion above the
  finding keeps its identity; editing the finding's own line does not.
- **New lines in a legacy-migrated file are never grandfathered.** Grandfathering
  is per base finding key, not per file: a new violation added anywhere in a
  migrated file has no base key and fails immediately, even though the file
  already carries a migration.
- At the due date grandfathering stops: the finding fails and the run says it
  is past due.
- A migration with no base finding left is stale and must be removed, and an
  expired migration grandfathers nothing.
- With no base revision to compare, nothing is grandfathered — a migration
  never exempts code it has no evidence for.
- Under `scan --files`, only the base side is judged for staleness; the
  working side is the selection.

## Pure modules: the dependency boundary

`defined/pure-module` rejects a **runtime** edge to any Node built-in, detected
with the pinned runtime's `module.isBuiltin` plus the `node:` namespace. That is
intentionally conservative: even deterministic built-ins such as `node:path`
are excluded. Put a small adapter outside the selected module and pass its
result in.

- Erased declarations are allowed: `import type …`, `export type …`, and an
  import/export whose every specifier is `type`. Oracle-verified on the pinned
  TypeScript 7.0.2 (2026-11-19): the emitted JavaScript contains no runtime
  import for any of them.
- A side-effect-only `import "node:fs"` and an empty `export {} from "node:fs"`
  are runtime edges. TypeScript may elide the latter today; JavaScript does not,
  so the check stays conservative and rejects it.
- Mixed declarations are not exempted: one value specifier keeps the whole
  declaration a runtime edge.
- Static imports of ordinary (non-built-in) dependencies remain possible.
- A relative wrapper that imports a built-in is **not** visible to this rule
  (it sees one file's AST), but it is not a free pass: the architecture step
  follows runtime relative imports from every selected pure module to a
  declared `purity.effects.allow` adapter, so the wrapper fails
  `defined/pure-module` with the whole chain named. That check is the
  import-graph half of the same contract; the direct rule stays the fast,
  single-file judge.

- **The dependency chain is judged transitively by the architecture step.**
  Each selected pure module is the head of a search over runtime relative
  imports; reaching a declared adapter is a finding at the pure module's first
  import, naming the whole chain
  (`lib/pure.mts → lib/mid.mts → lib/adapter.mts`). Type-only imports are
  erased and never extend a chain. Only `purity.pureModules` files start a
  chain: a file in `purity.effects.scope` but not in `pureModules` is an
  orchestrator and may call an adapter. The walk sees judged modules, as the
  cycle graph does, so a `scan --files` selection judges the chains it can
  resolve.

Loaders are rejected wholesale in a pure module: every runtime `import()`
(literal or computed), the ambient CommonJS `require()`, and a runtime
TypeScript `import x = require(...)`. Locally bound identifiers named `require`
are left alone; type-only import-equals is erased and allowed.

## Ambient effects

Rejected when unresolved (or a parser-lib global with no local definition):

| effect                    | examples                                                                      |
| ------------------------- | ----------------------------------------------------------------------------- |
| process/console/fetch     | `process.env`, `import.meta.env`, `console.log`, `fetch(url)`                 |
| timers                    | `setTimeout`, `setInterval`, `setImmediate`, `Atomics.wait`, `Atomics.notify` |
| clock                     | `Date()`, `Date(1)`, `new Date()`, `Date.now`                                 |
| randomness                | `Math.random`                                                                 |
| direct `globalThis` forms | `globalThis.process`, `globalThis["console"]`, `globalThis.Date.now()`        |

Allowed: `Math.max`, `new Date(0)` and any `new Date(instant)`, `Date.parse`,
and any lexically shadowed name — a parameter named `process`, a destructured
local `Date`, or a local `Math` object. Binding resolution is scope-aware, so a
shadowed name is not an ambient read.

Limits: aliases (`const p = process`), indirect access (computed non-literal
keys, `eval`, `Function`), browser APIs beyond the list, and arbitrary helper
effects are not detected. This is not proof of purity.

## Writes and CQS

A **pure module** rejects direct property assignments, updates and deletes
rooted in a function parameter (`input.count = 1`, `input.count++`,
`delete input.count`, including destructuring assignment targets). Reassigning
the parameter binding itself and mutating a newly allocated local accumulator
are allowed: this is a check on caller-visible writes, not a ban on `let` or
loops.

A **query** additionally rejects a direct assignment, update or delete of a
captured binding — including a module-level `let` — or a property chain rooted
in it. Reads of external state, local accumulators and returning a calculated
value are fine.

Unchecked by design, and review work: writes through an alias
(`const alias = outer; alias.x = 1`), mutating method calls
(`input.items.push(x)`), `this`, module-state changes from a method call, and
an injected repository's own effects. A query calling `repo.read()` cannot be
proven read-only by syntax; the check only proves the specified subset of
observable writes.

A **command** rejects a value-bearing return, including an expression-bodied
arrow's implicit result and an async payload. A bare `return`,
`return undefined` (only when `undefined` is the unshadowed global) and
`return void expression` are accepted. Returns inside nested callbacks are that
callback's own returns and are excluded. This is a syntax contract: forwarding
an apparently void helper needs `return` replaced by a statement call, and the
appropriate `await` in async code. The gate never rewrites it for you.

Callers' contextual `void` types, explicit `void`/`Promise<void>` annotations
and `readonly` parameters are useful complements, not proof — a contextually
void callback can still return a value, and `readonly` is shallow.

## Supported grammar

- Top-level `function` declarations and `const`-bound arrow/function
  expressions, exported or private. `async` is supported. Binding names are
  ASCII JavaScript identifiers (`.defined.json` validation).
- Every advertised extension (`js`, `mjs`, `cjs`, `jsx`, `ts`, `mts`, `cts`,
  `tsx`) is configured explicitly; JSX/TSX are parsed by the pinned TypeScript
  parser, never a second syntax path.
- Overload signatures are resolved to their implemented declaration; a
  signature-only symbol is reported as never checked.
- Rejected in v1: class/object methods, generators, `let`/`var`-bound
  functions, and values that are not callable. `defined/cqs-targets` names the
  symbol and the supported forms rather than passing silently.

## How the step runs

The `purity` step is read-only and image-owned. It runs in the authoritative
no-fix pass used by both `comply` and `verify`; repair skips it. It selects the
git scope, invokes the baked ESLint over the selected files not served by the
per-file cache with `--no-config-lookup`, an explicit `--config`, and
`--no-inline-config`, and reports one diagnostic per finding with the stable
rule id, file, line, column and remedy. Parse errors, ignored selected files and
tool failures are execution errors, never a pass.

## Adoption

1. Select a **published** image SHA that contains this feature and pin it in
   `.defined.json` (`version`); merging the feature alone does not change a
   consumer pinned elsewhere.
2. Add the `purity` policy. Start with one genuine pure module, not a whole
   directory: pick the calculation the caller can feed. For the effect
   frontier, start with the directories where the discipline matters (a core
   package, not the whole repo) and list the adapters that already exist —
   the sweep is an inventory of where effects actually live, so it should
   come out small and honest rather than aspirational. The facade shape and a
   worked example live in
   [`docs/defined/effect-frontier.md`](../docs/defined/effect-frontier.md).
   Once the frontier is
   declared, `coverage.node.fileMinimums` can be turned on: declared adapters
   take `adapterMinimums` (or the file floor), so the strict default applies to
   the pure code you own.
3. Run `defined comply` (repair, then verification) and fix the remedy the
   diagnostic names — usually by moving the read to the caller or turning a
   query write into a command.
4. `defined explain defined/pure-module` (or `purity`, `defined/cqs-command`,
   `defined/effect-adapter`, `defined/import-boundary`) serves this document
   offline from the pinned image.

A GitHub Release for the image is optional for this mechanism; a SHA-tagged
image published from `main` is sufficient.
