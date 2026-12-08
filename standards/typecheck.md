# House typecheck

The gate type-checks a repo's TypeScript as a first-class step, with the pinned
compiler in the image, so "does it type?" is batteries-included rather than a
per-repo `node.checks` entry. A repo opts in by installing the gate-owned
`tsconfig.json` (`.defined.json` `seed` names `tsconfig`) or by owning a
`tsconfig.json` of its own — seed and own are mutually exclusive.

## What the gate owns

- The **compiler** is the image's global TypeScript (pinned in
  `runtime/tool-versions.env`), the same way the house ESLint pass uses the
  image's ESLint. A repo's own `typescript` devDependency governs its editor and
  its own scripts, not the gate's verdict; a tsconfig option the pinned compiler
  rejects is a finding to fix, not a reason to run an older compiler.
- The **root project**: the step runs `<repo>/tsconfig.json` only, with
  `--noEmit --pretty false --incremental false`. A type program is
  whole-project — the tsconfig's `include`/`exclude` decide the file set, and a
  named-file selection cannot narrow it — so the step takes the whole git
  inventory and is classified with the whole-repo judges (`WHOLE_REPO_STEP_IDS`).
- The **seeded default** (2026-12-08): `standards/tsconfig.json`, installed as a
  gate-owned copy. Editing it in a repo is drift: `verify` reports it and
  `comply` restores it. A repo that needs `paths`, `jsx`, `types` additions or a
  bundler resolution owns the whole file instead.

    Seed `editorconfig` alongside `tsconfig`: the installed file is formatted by
    the house prettier like any tracked file, so a repo whose effective indent
    differs (no `.editorconfig`, or a repo-owned prettier config) reformats it and
    reports drift on every run — the same hazard as the managed workflow.

## The floor

The seeded `compilerOptions`, each entry earning its place:

- `strict` — the baseline;
- `noUncheckedIndexedAccess` — `items[i]` is `T | undefined`, so unchecked
  indexing has to be handled rather than assumed;
- `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch` —
  cheap, and each catches a silent-control-flow defect;
- `verbatimModuleSyntax` and `erasableSyntaxOnly` — the repo runs on Node's
  type stripping, which does not type-check and cannot compile enums, namespaces
  or parameter properties; these two make the compiler reject anything the
  runtime cannot run;
- `isolatedModules` — each file must be transpilable on its own, as the runtime
  does it;
- `module`/`moduleResolution` `nodenext`, `target`/`lib` `esnext` — the gate's
  Node line;
- `allowImportingTsExtensions` with `noEmit` — strip-types imports carry their
  `.mts`/`.ts` extension;
- `skipLibCheck` — a dependency's `.d.ts` is not the repo's to repair;
- `types: ["node"]` — TypeScript 7 no longer discovers `@types` implicitly, so
  the repo must declare `@types/node` in its dependencies (the lake records the
  migration: `quality/ts7-vite8-vitest5-migrations`). Missing types fail loudly.

Deliberately **not** set: `noUnusedLocals`/`noUnusedParameters` — the floor's
`@typescript-eslint/no-unused-vars` already owns unused bindings, and its `^_`
allowance would fight the compiler's check. **Deferred:** `exactOptionalPropertyTypes`
(2026-12-08 measurement: 65 of 140 findings on this repo are its optional-property
ceremony); it arrives as its own dated entry once the first sweep is routine.

## No cache

The ESLint step caches a verdict per file content hash because every rule in that
floor is file-local. A type verdict is not: changing an import can change an
unchanged caller's verdict, so a cached "clean" would be a false green. The step
therefore re-checks the whole program every pass. The native compiler makes that
cheap (measured 0.36s over this repo's 116 files); `tsc --incremental` and a
`tsbuildinfo` cache are a later optimisation, not a correctness shortcut.

## The door

`.defined.json` `"typecheck": { "disable": true }` switches the step off for a
repo that cannot adopt yet — a deliberate, temporary exception, like every other
house step. The step also skips cleanly when no root `tsconfig.json` is tracked:
the ecosystem is absent, not broken.

`tsc` exits **1** for both a type error and an invalid compiler option (measured
on 7.0.2), so the exit code is never the verdict: parsed
`path(line,col): error TSxxxx: …` diagnostics are findings; a diagnostic against
`tsconfig.json` is a configuration error; a non-zero exit with no diagnostic is
an execution error naming a bounded output tail.

## Ceilings

- A **solution-style** root tsconfig (`references` and an empty `files`) does
  nothing and would read green; project references and `tsc -b` are not part of
  the floor.
- **Nested projects** (a package subdirectory's own tsconfig) are not discovered
  in this phase; the root project's `include` covers the tree, and a monorepo
  that needs per-package projects owns its root config with references.
- A **composite** root project (`"composite": true`) cannot take the fixed
  `--incremental false`: `tsc` reports `TS6379` against the tsconfig — which the
  step surfaces as a configuration error — and still writes
  `tsconfig.tsbuildinfo`. That write lands in the no-fix scratch root, never the
  checkout; drop `composite` or disable the step rather than holding the floor
  back.
- Removed compiler options: a repo pinned to an older TypeScript whose tsconfig
  carries an option the pinned compiler no longer accepts fails loudly. Bring the
  repo into line; never hold the floor back.

## Adding a compiler option

Append to `standards/tsconfig.json`, dated in this doc and the commit message,
and bring the repos that seed it into line rather than holding the option back.
Measure the finding count on this repo first, as the 2026-12-08 entry did — a
tough flag with a large mechanical sweep waits for its own dated change.
