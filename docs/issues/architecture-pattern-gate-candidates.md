---
Area: issues
Keywords: architecture, development patterns, gate candidates, gap inventory, purity, banned effects, effect frontier, effect-adapter, allow-list, import boundaries, layering, guidance ownership, sweep cost, needs decision
Summary: The effect frontier (A1) shipped as purity.effects and defined/effect-adapter, and import boundaries (A2) as purity.boundaries and defined/import-boundary; this repo adopts sixteen effect adapters and three direction rules, with the remaining architecture and pattern candidates and the shapes rejected during implementation.
---

# Architecture and development-pattern checks: what the gate owns, what it could, and where each belongs

The gate enforces more architecture than its prose suggests. Two candidates
shipped — the effect frontier (A1) as `purity.effects` and import boundaries
(A2) as `purity.boundaries`; the rest remain candidates, placed on the
guidance-ownership ladder with their measured sweep cost in this repo.

## Facts

- **Enforced today**: cyclomatic complexity ≤ 10 (`standards/eslint.config.mjs:44`);
  public-API docs (`standards/eslint.config.mjs:129-168`; C# `CS1591` at
  `standards/Directory.Build.props:40-48`); TypeScript identifiers
  (`standards/eslint.config.mjs:188-231`); super-linear regex
  (`standards/eslint.config.mjs:264-265`); purity and CQS for the files
  `.defined.json` declares (`standards/node-purity.md`); 44 test-hygiene rules
  (`standards/testing/test-review.md:58-116`); coverage minimums
  (`README.md:381-406`); .NET `AnalysisMode=All` and `TreatWarningsAsErrors`
  (`standards/Directory.Build.props:14,34`).
- **The effect frontier shipped** as `defined/effect-adapter` in
  `runtime/config/purity-rules.mjs`: inside `purity.effects.scope`, a file may
  use only the capabilities named for it in `purity.effects.allow`, and none if
  unlisted. Ten capabilities — clock, timer, random, console, env, process,
  fetch, fs, subprocess, network — replace a rule per effect.
- **This repo adopts it** over `lib/**` and `runtime/lib/**` with sixteen
  adapters (`.defined.json`): an inventory of where effects actually live, green
  in this change. `runtime/comply.mts` and `runtime/steps/**` are outside the
  frontier.
- **Import boundaries shipped** as `defined/import-boundary`: `purity.boundaries`
  rules name importing files (`from`) and the modules they may not reach
  (`deny`). Both lists resolve to exact repo files before the rule runs, so the
  finding names the target; type-only imports and re-exports cross freely, bare
  specifiers are not edges, and test files are exempt. This repo adopts three
  rules (`.defined.json`): `lib/**` may not reach `runtime/**`,
  `runtime/lib/**` may not reach `runtime/steps/**`, and `runtime/steps/**` and
  `runtime/lib/**` may not reach `runtime/comply.mts`.
- **Three duplicate bodies are measured in the dotfiles consumer**, a repo with two
  package roots (`package.json` and `dotfiles/opencode/package.json`): the
  `codepoint` helper in `lib/epub-scan.mts:465` is byte-identical to
  `decodeCodepoint` in `lib/epub-xml.mts:67`; `isMainModuleEntry`
  (`lib/main-module.mts:17`) is identical to `isMainEntry`
  (`dotfiles/opencode/lib/main-entry.mts:25`); and `findBin` is written three
  times — `dotfiles/opencode/lib/system-status-cli.mts:68`,
  `dotfiles/opencode/lib/pr-prep-git.mts:46` and `lib/tool-bin.mts:18`
  (`binPath`) — so this cluster crosses a root as well. The last two pairs each
  cross a root, so "cross-root" names the worst case, not the only one, and the
  same-root `codepoint` pair shows a package boundary is not the only place a
  copy hides.
- **The unowned-rule fact is now half closed**: the doctrine's worked example (a
  banned-symbols list for wall-clock time and ambient randomness,
  `practices/architecture.md:31-33`) is owned _inside a declared frontier_ and
  still unowned everywhere else — tests had it already
  (`standards/testing/test-review.md:93-95`).
- **A documented blind spot remains**: a relative wrapper that imports a built-in
  is invisible to `defined/pure-module`; a frontier closes it only for files
  inside the frontier, because the wrapper must then declare its effect
  (`standards/node-purity.md`, _The effect frontier_).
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

| #   | Candidate                                                                                                                                                             | Proves                                                                                                    | Home                                                                                                                                                                                              | Sweep here                                                                                                                                                   |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A1  | Banned effects outside an allow-list                                                                                                                                  | An ambient effect lives only where declared, and an adapter holds wiring rather than behaviour            | **shipped**: `purity.effects` + `defined/effect-adapter` + `defined/adapter-surface`                                                                                                              | 16 adapters, green                                                                                                                                           |
| A2  | Import boundaries: a `from` selector with allowed or denied selectors                                                                                                 | Dependency direction                                                                                      | **shipped**: `purity.boundaries` + `defined/import-boundary`                                                                                                                                      | three rules, green                                                                                                                                           |
| A3  | .NET `BannedApiAnalyzers` and layering                                                                                                                                | `DateTime.UtcNow` and `Random` banned at compile; core has no I/O or vendor SDK                           | compiler rung; recipe in the knowledge lake (`doclake:testing/netarchtest-banned-api-and-timeprovider-recipe.md`)                                                                                 | the .NET solution, not this repo                                                                                                                             |
| A4  | Mutation-friendly design: functional core, total results, one grammar home, presence as a `Set`, named predicates                                                     | A unit has one decision home and an assertable result shape                                               | **shipped as guidance**: `standards/testing/mutation-friendly.md` + `defined explain mutation-friendly`                                                                                           | consumer adoption; no new gate surface                                                                                                                       |
| B1  | File placement: kebab-case names, test colocation, one test file per module, the `*-test` discovery footgun                                                           | Layout doctrine, which `standards/naming.md:54-59` leaves to a project command this repo does not declare | `naming` or `test-hygiene` step                                                                                                                                                                   | small; needs route-file exemptions (an Astro site's routes)                                                                                                  |
| B2  | `max-params`, `max-lines`                                                                                                                                             | "Small everything"                                                                                        | house ESLint, an env-door like `complexityMax`                                                                                                                                                    | blunt: cannot see private helpers or fixture tables                                                                                                          |
| B3  | Test discovery parity: a tracked test file no suite command reaches                                                                                                   | The suite actually runs every test it appears to own, .NET test projects included                         | **shipped**: `test-hygiene` (`test-discovery-parity`, `dotnet-test-discovery-parity`)                                                                                                             | green on this repo; .NET calibration measured 2026-12-12 on a .NET integration corpus — 1 of 27 test projects reached by a deliberately narrowed local suite |
| C1  | Typed rules: `switch-exhaustiveness-check`, `no-floating-promises`                                                                                                    | Exhaustiveness, the partner of string-literal unions                                                      | needs type information                                                                                                                                                                            | slow; needs the consumer's tsconfig                                                                                                                          |
| C2  | Import cycles, unused exports, mutation tests, API snapshots                                                                                                          | Real architecture value                                                                                   | consumer `node.checks` task ([../decisions/plugin-free-and-consumer-extensions.md](../decisions/plugin-free-and-consumer-extensions.md)); mutation tests are served by the on-demand audit recipe | a new dependency for the rest                                                                                                                                |
| C3  | Mutation-shape rules: duplicate conditionals, optional-spread duplication, regex density, non-total results, CLI budget, data-table contracts, `after()`-only cleanup | The survivors the audits found are prevented by a decidable shape, not a score                            | in-house ESLint rules (`house/no-boolean-flag` first) with a base-derived `legacyCodebase` migration per wave                                                                                     | measured by each rule's first base run                                                                                                                       |
| D1  | Commit grammar: subject-only, `adds X`, no type prefix                                                                                                                | The commit convention (`AGENTS.md:31`)                                                                    | a reference `commit-msg` hook beside `standards/githooks/pre-commit`                                                                                                                              | small                                                                                                                                                        |
| D2  | "A change without its test is unfinished"                                                                                                                             | Changed code carries a test                                                                               | PR-range check: the consumer pipeline or Sonar new-code                                                                                                                                           | outside the snapshot model                                                                                                                                   |

Left to review on purpose, because in the gate it becomes noise or gets gamed:
one change per commit, flat over nested, filename == purpose, whether a
contract is minimal, whether a docblock means anything.

### The shape that shipped, and the shapes rejected

- **A closed set per file, started at one.** An adapter may use only its
  declared capabilities; using another is a finding, and a declared capability
  it never uses is a finding too. Each entry starts with a single capability
  and a second is a visible config line.
- **Deterministic built-ins are not effects.** `node:path`, `node:url`,
  `node:crypto` and the rest stay legal everywhere; otherwise `lock.mts`'s
  `node:path` import would demand a declaration for something that cannot
  observe the world. This is the boundary that keeps the rule distinct from
  `pure-module`'s total built-in ban.
- **Test files are exempt**, matching the house ESLint floor: a test drives the
  effects it proves.
- **The frontier widens the run** to every file it covers, because "no file
  outside a declaration uses this" is the claim; a policy-only selection could
  never prove it.
- **Rejected: per-effect allow-lists** (`clock: [files…]`, `random: [files…]`).
  It states the same policy from the other side but duplicates the vocabulary
  and reads poorly for a file that needs two effects.
- **Rejected: strict single-capability-per-file.** Measured against this repo,
  `lock.mts` needs a store and a clock and `property-seed.mts` needs env,
  randomness and console: splitting either to satisfy a count hides the
  capability rather than naming it.
- **Rejected: a single-seam rule** (all uses in one function). It catches
  neither the big-module licence (`comply.mts` has one clock use) and fails
  `property-seed.mts`'s correct functional-core/imperative-shell shape.
- **Rejected: parameter-write rejection in the adapter rule.** It is not an
  effect; it fired on legitimate accumulators, and `defined/pure-module`
  already owns it for files that declare purity.
- **Rejected: cross-root duplicate bodies as a gate step.** The check needs one
  hash graph over the whole tree, and the content cache is file-local while
  ESLint runs one file at a time, so a gate step means a second whole-repo pass
  with its own cache invalidation. It is also not a defect: two contracts may
  share a body, and the remedy is a move into the module that owns the
  behaviour, not a suppression. It stays a review lead
  (`duplicate-body-across-roots` in `standards/testing/test-review.md`) with an
  on-demand audit recipe, so the finding stays a work item for the reviewer and
  never fails a conforming tree.

## Tested

- **Measured 2026-12-08 at `576064d3b148`**, clean tree, production `.mts` under
  `runtime`, `lib` and `cli` (`--glob '*.mts' --glob '!*.test.mts'
  --glob '!*test-helpers*'`; files from `rg -l`, matches from `rg -o`):

    | Pattern              | Files              | Matches |
    | -------------------- | ------------------ | ------- |
    | `Date\.now\(`        | 1                  | 1       |
    | `new Date\(\)`       | 2                  | 2       |
    | `Math\.random`       | 1                  | 1       |
    | `process\.env`       | 7                  | 9       |
    | `node:child_process` | 1 (`lib/proc.mts`) | 2       |
    | `node:fs";`          | 17                 | 17      |
    | `node:fs/promises";` | 16                 | 16      |

    The two `fs` patterns cover 24 distinct files together; no file in
    `lib/` imports another repo module at runtime, which is why the frontier
    could adopt the existing shape without a refactor.

- **Layering probe, no matches**: `lib/` importing `../runtime`;
  `runtime/lib/` importing `../steps/`; a step importing a sibling step.
- **The gate is green** on the adopted frontier, and
  `runtime/purity-fixture.test.mts` proves the rule end to end: a declared
  effect passes, a deterministic built-in needs no declaration, an imported
  effect module is the same capability as its global, an undeclared `fs`/`env`
  use reports once (nested member chains do not double-report), a computed key
  reports its static prefix, a dead declaration reports, a dynamic loader
  reports, a test file inside the frontier and an unlisted file outside it stay
  silent.

## Open questions

- **Should the frontier grow?** `runtime/steps/**` and `runtime/comply.mts` are
  the composition shell and are out of scope; adopting them would force the
  clock out of `acquireComplyLock`, which already takes a `deps` object. That
  is a real finding the frontier leaves for a later, deliberate widening.
- **Boundaries are direct-edge only**: no cycle detection, and no path reached
  two modules away. A graph rule would need the transitive closure, which the
  file-local model does not carry — that stays a consumer task.
- **.NET floor** (A3): does `Directory.Build.props` reference
  `BannedApiAnalyzers` itself, or does the gate seed `BannedSymbols.txt` and
  the `.editorconfig` severity while the repo adds the reference?
- **B1**: write the route-file exemption convention, or skip file-placement
  rules?
- **Resolved**: selector polarity (per-file closed set), type-only imports
  (allowed — erased at runtime, for both new contracts), and boundary
  direction (deny-lists, declared per importing selector).
