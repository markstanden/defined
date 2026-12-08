---
Area: issues
Keywords: architecture, development patterns, gate candidates, gap inventory, purity, banned effects, banned symbols, allow-list, import boundaries, layering, guidance ownership, sweep cost, needs decision
Summary: Inventory of the architecture and development-pattern checks the defined gate enforces today and the candidates it could add, each placed on the guidance-ownership ladder with its measured sweep cost in this repo, the unowned banned-symbols rule, and the recommended first slice: banned effects, then import boundaries, both in the purity step.
---

# Architecture and development-pattern checks: what the gate owns, what it could, and where each belongs

The gate already enforces more architecture than the prose suggests, and one
rule the doctrine cites as a worked example has no owner. No GitHub issue
exists yet; the open decisions below are the operator's call.

## Facts

- **Enforced today**: cyclomatic complexity ≤ 10 (`standards/eslint.config.mjs:44`);
  public-API docs (`standards/eslint.config.mjs:129-168`; C# `CS1591` at
  `standards/Directory.Build.props:40-48`); TypeScript identifiers
  (`standards/eslint.config.mjs:188-231`); super-linear regex
  (`standards/eslint.config.mjs:264-265`); purity and CQS for the files
  `.defined.json` declares (`standards/node-purity.md:14-39`; this repo declares
  one module, `.defined.json:35-37`); 43 test-hygiene rules
  (`standards/testing/test-review.md:58-116`); coverage minimums
  (`README.md:381-406`); .NET `AnalysisMode=All` and `TreatWarningsAsErrors`
  (`standards/Directory.Build.props:14,34`).
- **No run-plan step** (`README.md:308-311`) covers import boundaries, banned
  effects outside pure modules, the knowledge-doc convention (owned by the
  `docs` plugin, `standards/documentation.md:65-70`) or commit history.
- **An unowned rule**: `practices/architecture.md:31-33` cites "a banned symbol
  (wall-clock time, ambient randomness) is an analyser rule with a
  banned-symbols list" as a worked example of a rule's home. In TypeScript it
  exists only inside declared pure modules (`runtime/config/purity-rules.mjs:417-669`)
  and inside tests (`standards/testing/test-review.md:93-95`). Production code
  outside a declared pure module reads the clock or randomness ungated.
- **A documented blind spot**: a relative wrapper that imports a built-in is
  invisible to `defined/pure-module`; "an import-graph contract" is the named
  remedy (`standards/node-purity.md:74-76`).
- **Constraints that place the rest**: a graph-level rule breaks the content
  caches' file-local ceiling (`README.md:252-256`); typed rules need type
  information the baked config lacks (`standards/node-eslint.md:202-204`);
  `verify` judges a snapshot, never history (`README.md:323-327`); hooks are
  repo-owned and opt-in (`README.md:838-842`); a new rule ships with a one-time
  sweep of the corpus
  ([`../decisions/one-gate-test-hygiene.md`](../decisions/one-gate-test-hygiene.md));
  a rule that flags conforming code is a defect
  (`standards/node-eslint.md:46-48`); an inline package version in the
  gate-owned props collides with Central Package Management, `NU1008`
  (`standards/Directory.Build.props:19-22`).

## Inferred

The candidates, on the ladder in `practices/architecture.md:23-30` — the lowest
rung that holds the rule:

| #   | Candidate                                                                                                                  | Proves                                                                                                    | Home                                                                                                                                       | Sweep here                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| A1  | Banned effects outside an allow-list: `Date.now`, `new Date()`, `Math.random`, `process.env`, timers, `node:child_process` | An ambient effect lives only where declared                                                               | `purity` step                                                                                                                              | clock + random: 4 uses in 3 files; `child_process`: no edits; `process.env`: 7 files; `fs`: 24 files |
| A2  | Import boundaries: a `from` selector with allowed or denied selectors                                                      | Dependency direction; closes the pure-module blind spot                                                   | `purity` step, new rule                                                                                                                    | none when today's shape is declared                                                                  |
| A3  | .NET `BannedApiAnalyzers` and layering                                                                                     | `DateTime.UtcNow` and `Random` banned at compile; core has no I/O or vendor SDK                           | compiler rung; the recipe is drafted in the Personal lake (`doclake:testing/netarchtest-banned-api-and-timeprovider-recipe.md`)            | the work solution, not this repo                                                                     |
| B1  | File placement: kebab-case names, test colocation, one test file per module, the `*-test` discovery footgun                | Layout doctrine, which `standards/naming.md:54-59` leaves to a project command this repo does not declare | `naming` or `test-hygiene` step                                                                                                            | small; needs route-file exemptions (`rdd-astro`)                                                     |
| B2  | `max-params`, `max-lines`                                                                                                  | "Small everything"                                                                                        | house ESLint, an env-door like `complexityMax`                                                                                             | blunt: cannot see private helpers or fixture tables                                                  |
| C1  | Typed rules: `switch-exhaustiveness-check`, `no-floating-promises`                                                         | Exhaustiveness, the partner of string-literal unions                                                      | needs type information                                                                                                                     | slow; needs the consumer's tsconfig                                                                  |
| C2  | Import cycles, unused exports, mutation tests, API snapshots                                                               | Real architecture value                                                                                   | consumer `node.checks` task ([`../decisions/plugin-free-and-consumer-extensions.md`](../decisions/plugin-free-and-consumer-extensions.md)) | a new dependency                                                                                     |
| D1  | Commit grammar: subject-only, `adds X`, no type prefix                                                                     | The commit convention (`AGENTS.md:31`)                                                                    | a reference `commit-msg` hook beside `standards/githooks/pre-commit`                                                                       | small                                                                                                |
| D2  | "A change without its test is unfinished"                                                                                  | Changed code carries a test                                                                               | PR-range check: the consumer pipeline or Sonar new-code                                                                                    | outside the snapshot model                                                                           |

Left to review on purpose, because in the gate it becomes noise or gets
gamed: one change per commit, flat over nested, filename == purpose, whether a
contract is minimal, whether a docblock means anything.

- **Recommended first slice: A1 then A2, both in `purity`.** A1 is the inverse
  selector of `pureModules` — purity says these files may use nothing ambient;
  A1 says this effect may be used only in these files — and the step's engine
  already detects every effect on the list with scope-aware binding resolution
  (`runtime/config/purity-rules.mjs`). The step is also the path a repo-owned
  ESLint config or an inline disable cannot suppress
  (`runtime/steps/purity.mts:3-7`).
- **A2 closes the blind spot** when a boundary says a pure module may import
  only pure modules: the imported file is then judged by `defined/pure-module`
  itself.
- **Not raw `no-restricted-imports`.** Its patterns match the import specifier
  as written, so `lib/**` denying `runtime/**` needs a pattern per relative
  depth. A small rule that resolves the specifier against the importing file
  and reuses the documented glob (`README.md:612-614`) is cleaner. Inferred from
  the core rule's documented behaviour; not prototyped.

## Tested

Measured 2026-12-08 at `576064d3b148` on a clean tree, over production `.mts`
under `runtime`, `lib` and `cli` with `--glob '*.mts' --glob '!*.test.mts'
--glob '!*test-helpers*'`; files from `rg -l`, matches from `rg -o`.

| Pattern              | Files              | Matches |
| -------------------- | ------------------ | ------- |
| `Date\.now\(`        | 1                  | 1       |
| `new Date\(\)`       | 2                  | 2       |
| `Math\.random`       | 1                  | 1       |
| `process\.env`       | 7                  | 9       |
| `node:child_process` | 1 (`lib/proc.mts`) | 2       |
| `node:fs";`          | 17                 | 17      |
| `node:fs/promises";` | 16                 | 16      |

- The clock and random uses sit in `runtime/comply.mts`,
  `runtime/lib/lock.mts` and `runtime/lib/property-seed.mts`. The two `fs`
  patterns together cover 24 distinct files, 9 of them both.
- **Layering probe, no matches**: `lib/` importing `../runtime` or
  `../../runtime`; `runtime/lib/` importing `../steps/`; `runtime/steps/`
  importing a sibling `./<name>.mts`. A boundary declaring today's shape is
  therefore green.
- **Conditions**: string matches, so a mention in a comment counts; the `fs`
  patterns match only the double-quoted import form; the layering probe sees
  static relative `from "…"` specifiers (type-only included), not dynamic
  `import()`; `cli/` is bash. Nothing ran through the gate and no code changed.

## Open questions

`[NEEDS DECISION]`

1. **A1 selector polarity**: one allow-list per effect (`clock`, `random`,
   `spawn`, `env`, `fs`), or one "effects live here" list? Recommended start is
   clock + random + spawn, a four-use sweep; `fs` at 24 files is a project.
2. **A2 type-only imports**: may they cross a boundary? Recommended yes —
   erased at runtime, the reasoning `pure-module` already applies
   (`standards/node-purity.md:63-66`).
3. **.NET floor**: does `Directory.Build.props` reference `BannedApiAnalyzers`
   itself, or does the gate seed `BannedSymbols.txt` and the `.editorconfig`
   severity while the repo adds the reference?
4. **B1**: write the route-file exemption convention, or skip file-placement
   rules?
5. Which slice goes first is undecided.
