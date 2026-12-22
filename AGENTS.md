# AGENTS.md

## What this repo is

A source of truth for **other projects'** configuration, delivered as one
container image — the `defined` gate. There is no application here: no solution,
no `package.json`. Verification is the gate's own suite (`node --test`) plus the
podman end-to-end gate; the gate is tested on the gate.

Where to look:

- **Consuming or adopting the gate** — [`README.md`](README.md): the contract,
  and the single home of the `.defined.json` examples.
- **House doctrine** — [`standards/`](standards/): naming, shell, YAML, tests.
  Read the relevant file when a task touches that area.
- **Working-style preferences** —
  [`practices/architecture.md`](practices/architecture.md).
- **Knowledge** — [`docs/`](docs/): the brief, area deep dives, decisions and
  issue analyses; [`docs/plans/`](docs/plans/) is scratch.

## Non-obvious structure

- Pure gate logic lives in `runtime/core/`, declared by `pureModules` with
  selectors `runtime/core/**` and closed by a `purity.boundaries` rule; new
  pure logic goes there, never into `runtime/lib/` or an adapter. `runtime/lib/`
  is the effectful shell; `runtime/lib/adapters/` owns one capability per file.
- `cli/defined` is the installed host launcher — bash, needs only git +
  podman/docker, carries no gate behaviour. `cli/install.sh` embeds its
  `LAUNCHER_SHA256`, so editing the launcher means updating the checksum (a test
  enforces the pair). Both are tested with fake engines/git/curl injected on
  `PATH`, so no real engine or network is needed.
  **Tag workflow:** a main push republishes `:latest`, the tool-pin tag and the
  12-char SHA tag; a semver tag push (`vMAJOR.MINOR.PATCH`, first `v3.0.0`)
  publishes only `:vX.Y.Z` and creates the GitHub Release, so the operator tags
  a release after the image lands. Existing pinned consumers are unaffected
  until they run `defined update`.
- Commit messages are subject-only (`adds X`, `fixes Y`) and the default
  verbosity is concise: `comply`/`verify` print one compact JSON line —
  `status` plus any `errors` — and `--full` adds the per-check `results` map
  (worth one contextual run, noise thereafter). Use `--full` when you need the
  plan; leave it off otherwise.
- `standards/workflows/defined--verify.yml` is the single source of truth for
  the managed gate workflow; `.github/workflows/defined--verify.yml` here is the
  installed copy. Its job skips this repo (the guard excludes
  `markstanden/defined`) because the baked standards would false-fail against a
  working tree mid-change — `defined--test.yml` covers this repo instead.
- `defined--publish.yml` builds and pushes the image on **every** main push, so
  every main commit carries a pullable tag; `defined--test.yml` runs the unit
  and broken-fixture suites plus the self-host gate.

## Working here

- **Inner loop.** `./runtime/comply.sh scan --files <paths>` narrows the eight
  content steps to the files you touched and runs the same rule set — measured
  at 27 s over three source files, against the full `comply`. The repo-wide
  steps (both coverage steps, `dotnet`, `naming`, `node-checks`, `typecheck`,
  `workflow`) still run, so it shortens the lint/format side, not the suite.
  Keep one full `./runtime/comply.sh` for the commit boundary; the gate owns
  formatting, so a hand-run prettier is not a substitute for it.
- Keep it green on both levels: `node --test` **and** `./runtime/comply.sh` (the
  internal source-development shim; `--check-only` is its read-only pass).
  Host-green does not mean gate-green.
- `runtime/` and shared `lib/` are TypeScript on Node strip-types; the module
  conventions are law in
  [`standards/testing/node-testing.md`](standards/testing/node-testing.md).
- The block below is **managed**: edit its source,
  [`runtime/config/agents-block.md`](runtime/config/agents-block.md), never the
  copy here. It is baked into the image, so a wording change reaches consumers
  on the next release.

**Concurrent sessions.** Two agents in one checkout race the same files, and a
container cannot follow a git worktree's `.git` pointer. For parallel work use
`git clone --no-local <repo> <path>`, never a shared checkout or a worktree, and
never edit a tree while a mutation run is copying it.

<!-- defined:start -->

This project is gated by Mark's portable defined gate. Run `defined comply` —
bootstrap, repair and verify in one pass. Run `comply` alone: never chain
`comply && scan` (or `&& verify`) — `comply` already ends with the same no-fix
verification pass, so the second read-only verb repeats every check and
doubles the CPU time for no new signal. (`defined verify` is the pipeline-only
read-only check; `defined scan` runs the static tier only — install-less,
read-only and never adopting — and skips tests, coverage, typecheck, the
.NET family, consumer naming commands and tofu module checks. Its `selection` notice
names every skipped step and tells you to run `comply` for the full verdict.)
A missing ecosystem skips; a missing tool fails loudly.

**Inner loop.** Use `defined scan --files` with `<paths>` as the fast inner
loop over the files you just changed; the `selection` notice names the skipped
steps, so it is never the full verdict.

**When to run it.** After a coherent set of edits, before committing or
handing work back, run `defined comply`. One run after a batch beats one per
file.

**Reading the result.** Every result verb prints one compact JSON line:
`status` and actionable `errors` — read the errors instead of re-running tools
by hand; `--full` adds the per-check `results` map on a first, contextual run.

**After a run.** `git diff`: repairs are real edits to your tree. Fix
findings, then rerun — do not repeat an unchanged failing command. If a check
could not run at all, report the failing step and its error rather than
retrying it as-is. Do not weaken or disable a check just to get green — fix
the finding or raise it upstream.

**What the gate owns.** Nothing is installed unless `.defined.json` `seed`
names it. A named artefact — `.editorconfig`, `.gitattributes`, the ESLint
config, `Directory.Build.props`, `tsconfig.json`, the CI workflow and this
block — is gate-owned:
`comply` keeps it at the gate's copy and `verify` reports a hand-edit as
drift. Everything else in the repo is yours. Keep project tightening in a
layer you own (for .NET, `Directory.Build.targets`) and raise changes to
gate-owned files upstream — never fork them locally.

**A gate-owned file has no consumer tests.** Exclude the seeded ESLint config
and its rule modules from Sonar **coverage** (`sonar.coverage.exclusions`), not
from analysis: a Sonar issue in a gate-owned file is a gate defect, and its
appearance across the estate is the signal that fixes it at the source. Report
it upstream; full `sonar.exclusions` is a temporary, ticket-referenced
exception, removed when the fix ships.

**Public APIs are documented.** Doc comments carry purpose, parameters,
returns, constraints — never name-restating filler; small, well-named private
helpers need no block. The gate proves the sections exist; reviewers prove
the words match (`defined explain jsdoc/require-jsdoc`).

**Knowledge is documented.** Sectioned docs under `docs/`:
`Area`/`Keywords`/`Summary` front-matter, `Date` derived from git, claims
grouped Facts / Inferred / Tested / Open questions. Convention and scrub
checklist: `standards/documentation.md`.

**Design mutation-friendly code and tests.** Design by decision, not line
count: total results, one grammar home, exact assertions and in-process
fakes. `defined explain mutation-friendly` serves the code and test rules.
Oracle checks before the first edit: the limit and limit ± 1; both ends of
`.trim()` (a prefix case is not a suffix case); ≥2-element collections with one
whole-shape `deepEqual`; a positive and negative per named regex alternative;
no untested `?.`/`??` fallback.

**Never weaken a ratchet.** `legacyCodebase` stages a raise to a stricter
standard, never a lowering; new code meets the target from day one. A
branch-local weakening is ignored, not honoured.

**Looking things up.** `defined explain <step-or-rule>` serves house guidance
from the pinned image — offline, no repo writes, matched to the revision that
gates you; prefer it over reading the upstream repository. House standards:
`standards/` (tests, naming, API documentation, shell, YAML) and
`practices/architecture.md`. Tighten the floor; don't fork it.
<!-- defined:end -->
