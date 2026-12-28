# Node testing and quality standards

House conventions for Node/TypeScript projects, mirroring
[`unit-testing.md`](unit-testing.md) for .NET. The test-hygiene rule ids, their
tiers and the suppression grammar live in
[`test-review.md`](test-review.md); this doc keeps the stack-specific
conventions.

## What the gate enforces

The `node` step activates on a tracked `package.json` or `*.md` file and formats
the repo with Oxfmt by default (or Prettier when `.defined.json` sets
`"formatter": "prettier"`; `.editorconfig` governs indentation).
`node-deps` restores the consumer's dependencies first, and `node-checks` then
runs the consumer's declared ESLint/`tsc`/tests from the package's own
`node_modules/.bin` — never the gate's global tools. Nested and monorepo
packages are supported; an absent declaration skips cleanly. A repo tracking
more than one `package.json` must declare which package each target is: a
target with no `dir` fails with `multiple package.json tracked (<paths>); set
"dir" or "packages"`, so the missing declaration is the finding, not the nested
manifest. The `.defined.json` `node` key and its examples are documented in the
[README](../../README.md).

## Keeping node checks fast

`node-checks` runs the declared commands one after another, inside each package
in turn, using the package's own `node_modules/.bin` — the gate deliberately
does not substitute its image tools. When `comply` spends its wall time there:

- **Let coverage own the test run.** If `coverage.node.command` runs the suite
  and `node.checks` also declares a test command, name that check in
  `coverage.node.satisfies` (see [`../coverage.md`](../coverage.md)); it is
  skipped rather than run twice.
- **Run a current compiler.** A local `typescript` devDependency is what
  `tsc --noEmit` resolves. TypeScript 7's native compiler is roughly an order
  of magnitude faster than 6.x on the same tsconfigs — measured on a consumer
  with two package typechecks, 8.1s (6.0.3) against 0.9s (7.1.2) — so upgrade
  the local pin before adding wrapper scripts that run compilers in parallel.
  The house `typecheck` step already uses the image's TypeScript 7; see
  [`../typecheck.md`](../typecheck.md).
- **Declare distinct work.** Checks run sequentially inside a package and
  packages run sequentially, so a repeated lint or typecheck over the same tree
  pays twice. Prefer one root program or one workspace command where the tool
  supports it.

## Testing stack (gate-internal, guidance)

These conventions apply to the `defined` runtime's own `*.test.mts` suite and
are a recommendation for consumer Node projects, not a mechanically enforced
rule:

- **Runner**: `node --test` (Node ≥ 26 strip-types) — zero dependencies keeps
  "drop in anywhere" honest; no vitest/jest required.
- **Assertions**: `node:assert/strict`.
- **Structure**: label the phases `// Arrange`, `// Act`, `// Assert` inside the
  test body, one behaviour per test — a failing test name should say what broke.
  A missing label is the `missing-structure` rule and fails the gate. Label
  new and changed tests as you write them; the gate keeps them labelled. Where
  one statement both exercises the unit
  and asserts on it, use the single label `// Act & Assert` rather than
  pretending the phases split. A body with no setup has no Arrange phase: omit
  the label rather than inventing one, and do not add ceremony to satisfy a
  scanner count.
- **"and" in a name is a flag, not a defect.** Read the test: split it when the
  halves sit on different code paths or different moments, so a red test would
  blame the wrong half — status plumbing versus cleanup, an arrange-time
  invariant versus an after-the-fact side effect, any two `Act` steps. Leave
  the commonplace pairing alone: one act with one outcome plus its echo.
- **Assertion helpers carry the verb**: name a helper `assertX(...)` (e.g.
  `assertLoadRejects`), never `rejectsLoad(...)`. The reader and the gate both
  look for the verb; without it a helper reads as "no assertions".
- **Colocation**: tests live next to the module as `<module>.test.mts`.
- **No test grab-bags**: one test file per module.
- **A table of cases is one test per row, not a loop inside one test.** Register
  the rows in an outer loop so each case is its own test and a failure names it:

    ```ts
    for (const row of CASES) {
        test(`formats ${row.label}`, () => {
            assert.equal(format(row.input), row.expected);
        });
    }
    ```

    Asserting every row inside a single `test(...)` hides which case broke, so an
    inner loop is a note (`// Why use assertion-in-loop here: ...`) at best, never
    the default.

The code and test shapes that let a mutation audit kill every reasonable
mutant — total results, one grammar home, one behaviour per assertion, exact
message contracts and boundary rows — are in
[`mutation-friendly.md`](mutation-friendly.md).

## Module conventions (gate-internal, law)

These are conventions for the gate's own `runtime/` and `lib/` TypeScript
modules, not enforced against consumer code:

- **No enums/namespaces**: bare string-literal unions (e.g. `"fix" | "no-fix"`).
- **Extensioned imports**: `./foo.mts`, never extensionless.
- **Zero dependencies** in modules: Node built-ins + `lib/` shared blocks only.
- **Object params**: public functions take one destructured object; positional
  params only for genuinely unary operations.
- **Runnable modules never end in `-test`**: Node's `*-test.*` discovery glob
  would execute them.
- **Injected runner**: modules that invoke binaries accept an optional
  `runner` param so tests need no host binaries.
- **Fixture repos pin their own git config**: a test that creates a temporary
  repository and commits must disable signing — repo-local
  `git config commit.gpgsign false`, or `git -c commit.gpgsign=false commit`.
  A host with `commit.gpgsign = true` otherwise turns the fixture's commit into
  a pinentry prompt that dies at the runner's timeout (60 s), and CI, where
  nothing is configured, never sees it. Diagnose such a hang with
  `GIT_CONFIG_GLOBAL=/dev/null node --test <file>` — that is a probe, not the
  fix: the fixture pins its own config.

## Test naming

TypeScript tests write a sentence carrying the same three slots as the C#
convention in `unit-testing.md` — function under test, scenario, expected
behaviour — in the runner's native style: `describe` names the unit and each
`it` states the scenario and behaviour plainly ("returns 400 when the payload
is incorrect"); without a `describe`, the unit leads the sentence (`parse
returns zero when the input is empty`). No `Given` or `With` opener. `node:test`
tables register one test per row, so each row still names its case.

## TDD

Write the failing test first, then the module. Keep changes small, testable,
one concept at a time.
