# Test hygiene: the rules and the why-note

Test-hygiene doctrine for the gate: which test faults are mechanical, which
need a recorded reason, and how a legitimate exception is written down. One
rule engine, one rule id, one wording, one gate — `verify`, `comply` and `scan`
report the same rule set. The review skills read this output instead of
carrying their own copy of the rules. Cite `PT<n>` for the convention behind a
rule (the canonical ids are in
[`property-testing-conventions.md`](property-testing-conventions.md)); a
stack-specific id such as `property-sampling-missing` names only the stack its
row says it covers.

## Where the rules run

The read-only `test-hygiene` step serves every surface, and the caller selects
scope, never rules:

| surface                         | scope                   | rules        | purpose                             |
| ------------------------------- | ----------------------- | ------------ | ----------------------------------- |
| `defined verify` / `comply`     | whole git inventory     | the full set | merge gate, CI                      |
| `defined scan`                  | whole git inventory     | the full set | install-less try-out, ungated repos |
| `defined scan --files <paths…>` | exactly the named files | the full set | a narrowed pass over changed files  |

- The rule set is the same everywhere. `--files` scopes the content steps; it
  never selects a rule or a class of rule. Discovery parity is repo-level: it
  compares the declared suite command with the whole git inventory even on a
  narrowed run, because an orphan test outside the selection is still unrun.
- `--files` is a run-wide content selection: the seven scoped steps (`node`,
  `eslint`, `purity`, `test-hygiene`, `shell`, `yaml`, `tofu`) receive exactly
  the resolved files — a named directory expands to every git-scope file
  beneath it — replacing `.defined.json` `scope.include` for that run. Every
  other step still judges the repository, so the report carries a `selection`
  notice naming the steps that were not narrowed, and the exit code keeps
  describing the whole repository, not the selection.
- Output is the same diagnostics shape as `verify`: rule id, file, line,
  message. Nothing parses prose.
- `--files` is a `scan` flag only. `verify` has no file list, so a reviewer
  cannot narrow the merge gate.
- A named file is authoritative: an untracked file is read from the working
  tree, a non-test file is checked (usually nothing applies), and a file outside
  `.defined.json` `scope.include` is scanned anyway. Three hard errors guard
  typos: `--files` with no values, a path that does not exist on disk and a path
  outside the git inventory (ignored, or not yet listed).
- There is no baseline, allowlist, history mode or "new findings only" filter.
  Scope is the only variable, and it is explicit.
- A rule added to this catalogue is a gate rule from the day it lands. Its
  one-time cost is a sweep of the existing corpus; after that the gate keeps it
  clean, so the labels and reasons are paid at creation, never in a later bulk
  refactor.

## Defect and rule

- A **defect** is a test that silently does not run, does not assert, or cannot
  fail for any input. Its cause and its fix are mechanical. It fails every
  surface, and it cannot be suppressed.
- A **rule** is a measurement that may have a legitimate shape. It also fails
  every surface, but a legitimate shape carries a why-note beside the test
  saying how the construct is controlled or why the rule does not apply (see
  Suppression). A quiet rule is not a verdict; the note is the record.

## Defects

| rule id                     | defect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `focused-test`              | `.only` on a test: the rest of the suite silently does not run.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `focused-suite`             | `.only` on a suite: every other suite silently does not run.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `theory-without-data`       | a `[Theory]`/`[DataTestMethod]` with no `InlineData`/`MemberData`/`ClassData`/`DataRow`, a same-file `[MemberData]` member that returns an empty table, or an `it.each([])` table: the runner executes zero cases and reports green.                                                                                                                                                                                                                                                                              |
| `unawaited-async-assertion` | an async assertion (`Assert.ThrowsAsync`, `ThrowAsync`, Jest `.rejects`) neither awaited nor returned: the assertion never executes. Expression-arrow bodies return it implicitly. Exempt: a `ThrowsAsync`/`ThrowAsync` chained to a Moq `Setup`/`SetupSet`/`SetupSequence` call is mock configuration, not an assertion.                                                                                                                                                                                         |
| `no-assertions`             | no recognised assertion call in the delimited body. An assertion helper counts when named with the verb (`assertX`, `expectY`, `shouldZ`), and a helper type ending in `Assert` counts by its member call (`TestAssert.CustomerXml(...)`). A skipped declaration is left to `skipped-test`: a parked skip may carry no assertion until its ticket lands. A `[Property]` method returning `Property` is exempt: FsCheck.Xunit evaluates the law and throws on a falsified case, so the framework is the assertion. |
| `literal-tautology`         | a comparison of a literal with itself, or an expression with itself: it cannot fail for any input.                                                                                                                                                                                                                                                                                                                                                                                                                |
| `commented-out-assertion`   | an assertion commented out instead of deleted: the test asserts nothing at that point. Exempt: a phase label such as `// Assert (logging)`, where the space before the bracket names the phase rather than a call.                                                                                                                                                                                                                                                                                                |
| `swallowed-exception`       | a `catch` block that neither asserts nor rethrows: any exception passes, including the wrong one. Exempt: set a flag in the catch and assert it afterwards.                                                                                                                                                                                                                                                                                                                                                       |
| `skipped-test`              | a skip that cites no ticket reference (in its own line or the contiguous comment above) and carries no annotation reason where the framework records one (C# `Skip = "…"`, PHPUnit `markTestSkipped("…")`): the unskip work is untracked. A plain comment is not a reason.                                                                                                                                                                                                                                        |
| `no-tests`                  | an OpenCollection request declaring neither runtime assertions nor a test script: nothing checks the response.                                                                                                                                                                                                                                                                                                                                                                                                    |
| `hardcoded-host`            | a literal scheme and host in a request URL instead of a variable.                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `plaintext-credential`      | a literal credential in a request auth block.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `unlabelled-secret-var`     | a credential-named environment variable holding a literal value and not marked secret.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `suppression-note`          | a why-note that names a defect, an unknown or wrong-case id, or gives a vacuous reason: it suppresses nothing.                                                                                                                                                                                                                                                                                                                                                                                                    |

The three secrets rules are bounded to test-collection hygiene — test files and
OpenCollection requests/environments — and are never a repo-wide secrets sweep.

## Rules with a why-note

These fail every surface until they are fixed or the legitimate shape carries a
why-note (see Suppression). Before creating or editing a property law or canary,
read the stack's creation shape with `defined explain property-testing-typescript`
(TypeScript/fast-check) or `defined explain property-testing` (C#/FsCheck); the
shared convention ids are in
[`property-testing-conventions.md`](property-testing-conventions.md).

| rule id                           | rule to read                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `missing-structure`               | the phase labels do not cover the body's phases: `Act` and `Assert` labelled separately or as `// Act & Assert`; `Arrange` only when statements precede the first label. Confirm the labels are absent; a single-expression arrow body and a statement-free body are exempt.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `multi-statement-act`             | the act region, from its label to the next label or the body's end, holds more than one depth-0 statement: two outcomes pinned, or an act and an assert sharing a label. A mutable call under `// Act & Assert` splits into `// Act` for the call and `// Assert` for its assertions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `compound-assertion`              | one assertion joins two conditions (`Assert.True(a && b)`): the failure message cannot say which broke. Usually two assertions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `conditional-assertion`           | an assertion inside an `if`/`else` or a braceless guard: it may never run, let alone fail. A branch the test itself controls can be fine; a branch decided by the code under test is the rule.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `assertion-in-loop`               | an assertion inside a `for`/`foreach`/`while` body or a `.forEach` callback: several cases reported as one test, with only the first failure visible. Split independent cases into separate tests; looping one returned collection to assert each element is one behaviour, which carries a why-note.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `else-branch-assertion`           | an `else` branch that asserts: both branches asserting is two tests in one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `ambient-clock`                   | a read of the wall clock: the result depends on when the test ran. The reads are `new Date()` with no argument, `Date.now()` and `performance.now()`; a date built from a literal, a template literal, `Date.parse` or a variable pins its instant and passes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `sleep`                           | a sleep or delay: the test races the clock instead of controlling it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `randomness`                      | a random value or identifier: the input is not reproducible.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `ambient-environment`             | an environment variable, working directory or machine name read.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `ambient-locale`                  | the current culture or locale read.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `real-network`                    | a real network client: the test needs a reachable peer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `real-filesystem`                 | real file, directory or temp-path access: the test needs a writable host.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `process-spawn`                   | a child process started: the test needs the host's binaries.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `debug-output`                    | console or debug output left in a test.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `unrouted-property-seed`          | a property seed that freezes the run or is missing: an `fc.assert` with no readable `seed` option, a numeric `seed:` literal in its options object, a C# `Replay = "<literal>"` with no `$` interpolation, or a C# replay gamma that is even (FsCheck rejects an even gamma and crashes the test host). A non-literal options value, a spread or a computed key is unread.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `property-canary-missing`         | a class holds `[Property]` laws but no `<Family>_WhenTheImplementationIsMutated_IsFalsified` fact or theory, or a TypeScript law family has no `<family>_WhenTheImplementationIsMutated_IsFalsified` canary in the same file: nothing proves the law can fail. The canary name takes the law's first `_` or whitespace token; rename the law when that subject is not a whole word. A generator-domain property, or a law with no SUT canary, carries a why-note.                                                                                                                                                                                                                                                                                                                                                   |
| `property-canary-shape`           | a canary named `<Family>_WhenTheImplementationIsMutated_IsFalsified` in a `<Subject>PropertyTests` class is declared `[Fact]`/`[Test]`/`[TestMethod]`, or a TypeScript canary has no mutation matrix: the standard's canary is a table over mutants, so each mutant is its own named case. A why-note above the method records a canary that must stay a single case.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `property-canary-clause-coverage` | a `private static bool` clause a `[Property]` law calls is not called from the class's canary rows (a readable same-file `[MemberData]` member's `MutationCase` rows; the attributes and body otherwise), or a TypeScript module-scope boolean clause a law calls is not called from the family canary's readable matrix rows: the matrix proves only the clauses it exercises. A why-note above the clause records a clause the matrix deliberately leaves alone.                                                                                                                                                                                                                                                                                                                                                  |
| `property-canary-control-row`     | a readable same-file `TheoryData<MutationCase>` canary holds no row whose `Expected` verdict is the literal `true`, or a TypeScript matrix holds no literal `expected: true` row: the matrix proves the mutants are rejected but never that the real implementation passes. A why-note above the canary records a matrix that deliberately carries no control.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `property-clause-name`            | a `private static bool` clause a `[Property]` law calls is not named `Is*`, `Has*` or `ComposesToIdentity*`, or a TypeScript module-scope boolean function called from a law is not named `is*`, `has*` or `composesToIdentity*`: one vocabulary, so a clause name says what it proves. A why-note above the clause records a name the vocabulary cannot express.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `misplaced-property`              | a property law outside its law file: a C# `[Property]` in a class not named `<Subject>PropertyTests`, or a TypeScript/JavaScript fast-check law in a file not named `<module>.property.test.<ext>`. Laws and named examples are the pair, so the law belongs beside the examples.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `unregistered-property-arbitrary` | a law that registers no `Arbitrary` at the method or its class, builds its generator in the body (`Prop.ForAll`), or inherits an assembly-level `Properties` registration: FsCheck's invented inputs are not the documented domain.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `unnamed-property-generator`      | a fast-check law's `fc.property`/`fc.asyncProperty` takes an inline `fc.*` generator as its first argument instead of a named generator: the documented domain is hidden in the law. A generator wrapped in another call or a non-literal generator is unread; a why-note records a deliberate one-primitive case.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `filtered-property-generator`     | a fast-check generator chain roots at `fc` and calls `.filter(`: a wider domain is sampled and its cases discarded, so a documented boundary may never be generated. Construct the viable set instead (`fc.integer({ min: 1, max: 100 })`), or put a why-note above the call for a domain that cannot be expressed by construction. An array `.filter`, a commented or quoted filter, and `fc.pre` are unread; C# FsCheck filtering stays review-only.                                                                                                                                                                                                                                                                                                                                                              |
| `property-one-law`                | more than one `fc.assert` in one TypeScript test declaration: two laws share a test name, so a failure cannot say which contract broke. Split the declaration, or put a why-note above it recording a test whose asserts are one contract.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `property-docblock`               | a TypeScript property law, or a module-scope named generator passed to a law or sampling test, has no JSDoc block directly above it: state the law and its domain, or the generator's domain and the boundary it reaches, for the reader; or put a why-note above the declaration. A C# property law needs a contiguous `///` block containing `<summary>` above its `[Property]` attribute; a class docblock, a blank line, or a line comment does not count. A wrapped `[Property(...)]` attribute is read as one block.                                                                                                                                                                                                                                                                                          |
| `property-sampling-missing`       | a `.property.test` file holds a fast-check law but no `fc.sample` call: sample the law's generator and assert its documented boundary values are reachable, not only that sampled values stay in range, or put a why-note above the first law. C# sampling stays review-only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `property-trigger-unmet`          | a parameterised declaration has four or more static data rows, no `fc.assert`/`fast-check`/`[Property]` marker anywhere in the file, and no why-note above the table (or loop) line: convert the rows to a property, or record why they are distinct cases. A computed/missing/duplicate/transformed table and an unbraced loop are unread; a literal loop table reports at its loop line, a same-file named const array table at its table line.                                                                                                                                                                                                                                                                                                                                                                   |
| `test-discovery-parity`           | a tracked Node/TypeScript test file that no declared suite command reaches, or a suite selector that reaches no tracked file. The suite is the coverage command or a `node.checks` entry named `test`/`tests`; when it names a tracked script, the script's selectors are read. An opaque command, a shell expansion or an unread script is unproven, never clean. A deliberately separate suite carries a file-level `// Why use test-discovery-parity here: …` note in the test file's top comment block.                                                                                                                                                                                                                                                                                                         |
| `dotnet-test-discovery-parity`    | a tracked `.csproj` that declares a test SDK or framework (Microsoft.NET.Test.Sdk, xUnit, NUnit, MSTest, Microsoft.Testing.Platform, or `<IsTestProject>true</IsTestProject>`) and is not reached by `coverage.dotnet.command`. A target is a project, a solution whose project list is read, a directory, or empty when the root holds exactly one solution or project; under MTP it may also be the value of `--project` or `--solution` (separate or `=`-attached), which wins over a positional target and stops at `--`. An opaque command, a shell expansion, an unread solution or an ambiguous root is unproven, never clean; a target naming no tracked project is a finding. A deliberately excluded project carries an `<!-- Why use dotnet-test-discovery-parity here: … -->` note in the project file. |
| `temp-cleanup-after`              | a temp directory created directly in a test (`mkdtemp`/`mkdtempSync`), or through a direct call to a same-file top-level helper that creates it without cleaning it, and cleaned only in a file-level `after()`/`afterAll()` hook: a failing test leaks it until the suite ends. A try/finally, a `t.after` registered inside the test, or an `afterEach` is prompt and silent; so is a suite-shared root recorded with a why-note, an imported or nested helper, a helper whose return type contains an object-literal brace, an aliased call, and a helper that cleans up itself. The helper trace is one hop.                                                                                                                                                                                                    |
| `temp-cleanup-missing`            | the same direct or one-hop helper temp creation with no prompt cleanup anywhere: no removal in the test body, no `t.after` registered inside the test, and no `afterEach` that removes the root. A failing test leaks it until the process ends. A file-level `after()` cleanup is the rarer `temp-cleanup-after` shape and keeps this rule silent; a suite-shared root carries a why-note, and the same single-hop helper trace applies. An imported helper or a same-file helper beyond the one-hop trace is the ceiling and carries a why-note above the test. The read is file-scoped: an `afterEach` nested in another `describe` is still read as prompt.                                                                                                                                                     |

A determinism rule is legitimate when the effect is the subject: a clock
boundary, a serialisation test over a real temporary file, a launcher spawned
because the spawn is the behaviour. Control it and say so with a why-note, or
inject the effect.

## Leads the gate does not own

These stay with the review pass; they need the contract, the intent or the
reader, so the engine never emits them and they never fail a gate surface.

| rule id                       | why it is a measurement, not a defect                                                                                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `identical-body-shape`        | normalised bodies collide, and two contracts can share a shape. Similarity is never a deletion finding.                                                                                   |
| `single-row-parameterised`    | a one-row table can be ceremony, or the one boundary case that matters.                                                                                                                   |
| `literal-expectation`         | a bare literal can be idiomatic arithmetic or a business value that lost its name.                                                                                                        |
| `computed-expectation`        | the expectation can derive from the contract or copy the implementation's own formula; ask where it came from.                                                                            |
| `computed-title`              | a call or template title can resolve to one stable, descriptive name; a title built at run time is invisible to name search. No suppression.                                              |
| `single-line-summary`         | a one-line C# `<summary>` can restate the member or say something useful; judge the text, not the length.                                                                                 |
| `status-only-tests`           | an endpoint whose whole contract is the status code is legitimately status-only.                                                                                                          |
| `legacy-bru-present`          | a legacy `.bru` file beside an OpenCollection collection is a migration fact, not a broken test.                                                                                          |
| `data-table-unpinned`         | an exported literal table with no table-shaped test: no data-vs-behaviour classifier ships, so a lexical rule finds almost nothing (37 of 38 installer specs already had a sibling test). |
| `duplicate-body-across-roots` | the same body in two files, often across package roots: finding it needs a graph across files, which breaks the content cache's file-local ceiling; two contracts can also share a shape. |

### Finding a cross-root duplicate

The audit is a hash over named function bodies, run when a package root is split
or a helper looks familiar. It is textual, so it is a lead and never a verdict:
it strips whitespace inside each body and compares only bodies it can delimit,
so arrows, class methods and a copy that renames a local stay unread.

Save as `tools/duplicate-bodies.mjs` and run it from the repo root, or declare it
as a consumer check (`.defined.json`, `node.checks`) so it runs with the gate:

```jsonc
"node": { "checks": { "duplicate-bodies": "node tools/duplicate-bodies.mjs" } }
```

```js
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";

const files = execSync("git ls-files '*.mts' '*.ts' '*.mjs' '*.js'", {
    encoding: "utf8",
})
    .split("\n")
    .filter((path) => path && !/\.(test|spec)\./u.test(path));

const DECL =
    /(?:^|\n)[^\S\n]*(?:export\s+)?(?:async\s+)?(?:function\s+[A-Za-z_$][\w$]*|(?:const|let)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?(?:function\s*)?\()/gu;

/** The balanced `{…}` starting at or after `from`, or null when unterminated. */
function bodyAt(text, from) {
    const open = text.indexOf("{", from);
    if (open === -1) return null;
    let depth = 0;
    for (let i = open; i < text.length; i += 1) {
        if (text[i] === "{") depth += 1;
        else if (text[i] === "}") {
            depth -= 1;
            if (depth === 0) return text.slice(open, i + 1);
        }
    }
    return null;
}

const seen = new Map();
for (const path of files) {
    const text = readFileSync(path, "utf8");
    for (const match of text.matchAll(DECL)) {
        const body = bodyAt(text, match.index + match[0].length);
        if (body === null || body.length < 40) continue;
        const key = createHash("sha256")
            .update(body.replace(/\s+/gu, ""))
            .digest("hex")
            .slice(0, 10);
        const line = text.slice(0, match.index + 1).split("\n").length;
        if (!seen.has(key)) seen.set(key, []);
        seen.get(key).push(`${path}:${line}`);
    }
}

let found = 0;
for (const [key, sites] of seen) {
    const distinct = [...new Set(sites.map((site) => site.split(":")[0]))];
    if (distinct.length < 2) continue;
    found += 1;
    console.log(`DUPLICATE ${key} ${sites.join(" ")}`);
}
console.log(`${found} duplicate bodies across ${files.length} files`);
```

Each `DUPLICATE` line is a site pair or group to read, not a finding to fix
blindly: two contracts may legitimately share a body. The remedy for a copy is
the move into the module that owns the behaviour; for a genuine twin, a
why-note beside the second copy says so.

Judgement the gate never owns: the behaviour inventory, contract authority,
oracle independence, boundary and null/whitespace coverage, parameterisation and
shared-setup decisions, test naming, AND/WITH reading, property-test
judgement, coverage interpretation and the report shape. Those belong to the
review skills and your project's own testing guide. The creation shape for a
property — law,
generator, shrinker, seed, canary and promoted example — is
[`property-testing.md`](property-testing.md) for C#/FsCheck and
[`property-testing-typescript.md`](property-testing-typescript.md) for
TypeScript/fast-check; their canonical ids are PT1–PT17 in
[`property-testing-conventions.md`](property-testing-conventions.md). A missing
shrinker and an
unrecorded failing seed are review-only: no gate rule can see them. The gate
reports an absent canary, and whether a canary proves the law stays with the
reviewer.

Owned elsewhere, pointed at rather than restated: coverage minimums and
evidence (`node-coverage`, `dotnet-coverage`), formatting (prettier), lint and
complexity (`eslint`), module purity and CQS (`purity`), identifier naming
(`naming`), shell and YAML. `defined explain <topic>` serves each offline.

## Suppression

A rule with a legitimate shape is silenced by a note beside the test, in one
grammar. A defect has no escape even though the note parses.

```text
// Why use <rule-id> here: <reason>
// Why not use <rule-id> here: <reason>
```

```ts
// Why use ambient-clock here: the test pins the formatter's clock boundary
// Why not use property here: rows are fixed boundary cases, not a law
```

- **Rules only.** A defect cannot be suppressed; the attempt is itself a
  finding (`suppression-note`). `computed-title` has no escape at all.
- **Placement.** The note sits in the contiguous comment block immediately above
  the test declaration, with no blank line between. A note further up the file,
  or above an unrelated declaration, does not apply. The one exception:
  `unrouted-property-seed` also reads the block above the finding's own line,
  because a C# replay sits in an attribute or a constructor that is not a test
  declaration.
- **Exact id.** The token is the rule id, case-sensitive. A misspelt id
  suppresses nothing and is reported as an unknown suppression. `property` is the
  one accepted alias for `property-trigger-unmet`; there are no other aliases.
  A note naming an intent lead the gate does not own (`computed-title`, …) is
  accepted and inert: it records the reviewer's reason without silencing a gate
  rule, so `computed-title` still has no escape.
- **Reason mandatory.** The reason must say how the construct is controlled, or
  why the rule does not apply. Empty, `legitimate`, `intentional`, `required`
  and similar restatements are vacuous, and a vacuous note is a finding.
- `here` is accepted and ignored.
- One note suppresses one rule for one declaration. No wildcards, no
  file-wide or repo-wide notes.

## Adding a rule

- A new rule lands in the gate, not in a side pass. The change includes the
  one-time sweep of the existing corpus: every file is fixed or carries its
  why-note before the rule ships. The corpus is clean afterwards.
- Consequence: historical structure debt is not allowed to accumulate behind a
  pass that CI never runs. What the gate does not run, nobody fixes, and the
  debt becomes a future bulk refactor.
- A rule that cannot be decided mechanically, or whose legitimate and defective
  shapes are indistinguishable without the contract, joins "Leads the gate does
  not own" instead — never a second gating surface.

## Limits

- Rules read source after strings and comments are masked, so a code fragment
  quoted in a string never fires, and a tautology on two identical string
  literals is not detected.
- Semicolonless stacks (Python, Go) count zero statements in the act region.
- A single-expression arrow body is never reported for structure, and a computed
  title is not inventoried.
- An alias or an indirect call can hide an effect from a pattern rule. The gate
  proves the shapes it names, not the absence of everything else.
- A vacuous reason is a pinned stop-list, not a judgement: empty, `legitimate`,
  `intentional`, `required`, `by design` and their siblings report. A reason
  outside the list always passes, even a bad one.
- Notes are read in the contiguous comment block above a test declaration, and
  for `unrouted-property-seed` above the finding's own line (an attribute or a
  constructor replay). A note above unrelated production code, a suite or a
  file is neither applied nor reported.
- `unrouted-property-seed` reads a missing seed only inside a fast-check
  property declaration, and only from a readable options argument. A
  non-literal options value, a spread, a computed key, or a bare `fc.assert`
  outside a property is unread. A quoted `seed` key is read from the raw slice
  so it is not reported as missing; a quoted numeric seed literal remains
  unread.
- `unnamed-property-generator` reads the first argument of
  `fc.property`/`fc.asyncProperty`. A generator wrapped in another call
  (`resolve(fc.integer())`) or a non-literal generator is unread; a named
  generator, including a local one, is silent.
- `filtered-property-generator` reads a `.filter(` call whose masked member
  chain roots at `fc`; calls are walked back through their arguments, so
  `fc.integer(...).map(...).filter(...)` and a multiline chain report at the
  filter line. An array `.filter`, a commented or quoted filter, and `fc.pre`
  are silent. A destructured fast-check import (`integer(...).filter`) or a
  receiver the scan cannot root is unread; a filter on the array `fc.sample`
  returns shares the `fc` root and reports, and the why-note is the escape. C#
  filtering is unread: the fluent `.Where` overlaps LINQ `Where`, so it waits
  for the .NET integration measurement.
- `property-one-law` counts `fc.assert` calls in a property declaration's
  masked body. An alias, a bare `fc.assert` outside a property declaration, or
  a law in a module-scope helper is unread; a why-note above the declaration
  records a deliberate multi-assert test.
- `property-docblock` reads a contiguous JSDoc block ending directly above the
  declaration. A line comment, a blank-separated block, a non-JSDoc block, or a
  docblock on a helper is unread. The generator branch reads a module-scope
  `const` (optionally `export`) passed as the first argument of
  `fc.property`/`fc.asyncProperty`/`fc.sample`; a generator declared inside a
  test body, an imported or destructured generator, and an inline `fc.*`
  expression are unread (the inline shape belongs to
  `unnamed-property-generator`). The C# branch reads a contiguous `///` block
  containing `<summary>` ending directly above the `[Property]` attribute
  block; a blank line, a line comment, a class docblock, or a docblock
  separated from the attribute breaks it. A wrapped `[Property(...)]` attribute
  is read as one block; a preprocessor directive between the summary and the
  attribute breaks it, and a remarks-only block is not a summary. An
  expression-bodied law is read the same as a block-bodied one.
- `property-sampling-missing` is file-level: one `fc.sample` satisfies every law
  in the file, a sample in a comment or string is unread, and a why-note above
  the first law escapes. C# sampling is unread and stays a review lead.
- The property rules read one file at a time: a class split across files
  (`partial`), a twin example file in another folder and a ledger replayed
  elsewhere are judged only from the file named. A class head the lexical
  scanner misses — attributes on the class's own line — is not judged.
  `property-clause-name` reads `private static bool` in that modifier order and
  only a direct call in the law's body; a clause reached through another helper
  is not seen. `property-canary-clause-coverage` reads the same direct call and
  the canary's same-file rows (a readable member's `MutationCase` rows, or the
  attributes and body otherwise): a `MemberType`, `ClassData` or `DynamicData`
  source, a member in another file, or rows built indirectly are not read, and
  a single-case canary is left to `property-canary-shape`.
  `property-canary-control-row` reads only a `new MutationCase(...)` row whose
  `Expected` verdict is a literal (named or second positional); a computed
  verdict, a bare `new(...)` row or a matrix built indirectly is unread, and the
  gate cannot prove that an `Expected: true` row runs the real implementation.
  `property-canary-shape` reads the attribute block above a canary
  in a `*PropertyTests` class: a `[Theory]` whose data yields no rows is not
  seen, and a canary-named `[Fact]` outside a property class is not judged.
- The TypeScript canary branch reads a `MutationCase` array literal with an
  `expected:` row, inline or as a same-file `const` the canary body names. A
  matrix imported from another file, built by a call, or declared with a
  multi-line type annotation is unread. `property-canary-missing` uses the law
  name's first `_` or whitespace token as the family and checks the same file;
  one finding per family. `property-canary-control-row` requires a literal
  `expected: true`; a computed verdict reports.
- The TypeScript clause branch reads a module-scope `function` returning
  `boolean` and called directly from a law body. An arrow-function const, an
  imported helper, a nested function, or a fixture builder with another return
  type is not a clause. Coverage reads the family canary's readable matrix rows
  only; a clause called only in the canary body reports, and a missing canary
  or unreadable matrix is left to those rules.
- `misplaced-property` keys on the file name for TypeScript/JavaScript: a law
  in a file ending `.property.test.mts`/`.ts` (or the JS extensions) is silent;
  any other path reports. It judges only a declaration the scanner read as a
  property, so a law whose body is not a readable `fc.assert` over
  `fc.property` is not seen.
- `property-trigger-unmet` reads static rows only: a JavaScript `it.each` array
  literal, a brace-bodied `for (... of [...])` literal table, a same-file named
  `const` array table iterated by a `for (... of NAME)` loop, and C#
  `[InlineData]`/`[DataRow]`. `MemberData`/`ClassData`/`DynamicData`, a
  computed, missing, duplicate or transformed table, a builder, and an unbraced
  loop are unread. The marker is file-level; a literal loop table reports and
  suppresses at its loop line, a named const array table at its table line.
- `theory-without-data` reads a JavaScript array-literal table only: a named,
  computed, type-asserted (`[] as const`) or tagged-template table is not read.
  A C# `[MemberData]` member in another file, or one whose rows are built
  indirectly, is not read either.
- The engine never measures coverage and never estimates it.

## Related guidance

The assertion-strength rules behind non-vacuity, one behaviour per test and
exact message contracts are in
[`mutation-friendly.md`](mutation-friendly.md). This document owns the
mechanical rule ids; that guide owns the design judgement.
