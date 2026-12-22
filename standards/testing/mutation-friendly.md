# Mutation-friendly code and tests

How to write code and tests that a mutation audit can actually kill. Mutation
testing changes one operator at a time (a string, a conditional, a return) and
asks whether any test fails. A survivor is a behaviour nothing pins. The gate
cannot judge oracle quality, so this guide is the contract a reviewer and an
agent apply; `defined explain mutation-friendly` serves it offline.

## The five predictors

Mutation score follows the shape of the unit, not its line count. Size is a
shadow of these; splitting a function without changing them moves survivors
rather than removing them.

1. **Independent behaviours per assertion.** One assertion that checks five
   fields hides which field broke, and one mutant can satisfy several checks.
2. **Grammar and branch density.** Many operators on few lines (conditionals,
   regex alternatives, ternaries) create many mutants per test.
3. **Equivalent-mutant surface.** Defensive code, duplicated fallbacks and
   untestable wiring produce mutants that cannot be killed because the
   behaviour is identical.
4. **Harness reach (in-process).** A unit reached through a spawned process,
   network or real clock cannot be driven to the exact branch, so its mutants
   survive.
5. **Surface homogeneity.** A unit that mixes decisions, data, messages and
   wiring has several reasons to change and no single test shape that pins
   them.

Measured evidence (2026-12): four Node/TypeScript scans, 55k mutants. Every
survivor line was covered; the gap was assertion strength, not execution.
Coverage and mutation score do not track each other.

## Code rules

- **Functional core, imperative shell.** Decisions live in pure functions; the
  shell parses input, performs effects and prints. `purity.effects` and
  `purity.boundaries` enforce the frontier.
- **Total results.** Return a named result type for every outcome rather than
  `undefined`, a bare `{}` or an empty array. A total function has one place a
  caller reads, and one test per branch.
- **Decisions as data.** A table of cases beats a chain of `if`s: the table is
  the contract, the loop is one grammar, and a test can add a row.
- **One grammar home.** Parse a format (path, message, command line) in one
  module. A second parser is a second set of survivors.
- **Named predicates.** Extract `isX`/`hasX` when a condition has a name; the
  test asserts the name, not the expression. A composite condition repeated
  three or more times in one file has a name already — use it.
- **A dense regex is a named grammar.** Alternatives, optional groups and
  character classes belong in a named constant or a table, not inline in the
  decision that consumes them.
- **No boolean flags.** A boolean parameter that selects behaviour is two
  decisions with one name; branch at the caller or provide two named functions.
  A boolean stored as data is not a flag.
- **Presence as a Set.** Use a `Set` for membership and `Map` for lookup rather
  than scanning an array or a chain of `includes`.
- **One optional-spread helper.** Repeated
  `...(value !== undefined ? { value } : {})` is one decision copied many
  times; give it a name and test it once.
- **Messages are data.** Build user-facing messages from structured fields, not
  concatenated string literals buried in a branch. A message is a contract and
  gets one test per alternative.
- **Bounded loops.** A loop with a hidden bound or a mutate-while-iterating
  shape is a branch factory; make the bound explicit.
- **Thin wiring.** Keep adapters and composition roots free of decisions. Their
  mutants are wiring, not behaviour; cover them with one integration test and
  declare the effect with `purity.effects.allow`.
- **In-process test seams.** Accept a runner, clock or reader as a parameter so
  a test can drive the error and boundary paths without a host.
- **Data tables are contracts.** An exported literal table is a public shape:
  a table-shaped test pins every row and the boundary rows around it.
- **Test discovery parity.** Every tracked test file must be reached by a
  declared suite command. A file the suite never runs is not coverage.

### The extraction contract

Extract by **decision or grammar**, never by line count. After an extraction:

- the helper has a name that states the decision;
- its table or predicate is directly assertable;
- the caller test still owns the outcome; and
- a canary proves the extracted rule can fail.

If extraction only moves the same condition into a helper, the mutant set is
unchanged. Pair a complexity ratchet with duplicate-conditional detection so
the condition leaves, rather than relocating.

### What the gate checks today (2026-12-10)

Four rules are gated in the house ESLint config, not just advised:
`house/no-boolean-flag`, `house/duplicate-conditionals`,
`house/optional-spread-duplication` and `house/regex-density`.
`test-hygiene` gates `temp-cleanup-after` for a temp root whose only cleanup
is a file-level `after()`, and `temp-cleanup-missing` for a root with no
prompt cleanup at all (no removal in the body, no `t.after`, no removing
`afterEach`), tracing a direct call one hop into a same-file helper that
creates the root without cleaning it. Each has a `defined explain` entry and a pre-existing
finding can be staged only by a dated `legacyCodebase` migration; new code
meets the rule from day one. Non-total results, the CLI shell budget and the
data-table contract stay **review-only** until a decidable detector exists: a
lexical rule would flag legitimate void helpers, the gate's own 2,673-line CLI
has no safe budget yet, and no data-vs-behaviour classifier is shipped.

## Test rules

- **One row per alternative or precedence pair.** A parser test names each
  branch, including the fallback.
- **One whole-shape contract per result type**, including the empty and error
  branches, then one behaviour test per decision asserting the exact field it
  owns. A parameterised theory over the field is the expected shape; the ban is
  on one hand-written test per field, not on a parameterised single-field
  theory. Do not use `deepEqual` in every test: it pins fields the test does
  not mean to own.
- **Message contracts.** Assert the exact message for each alternative; a
  `toContain("error")` kills no string mutant.
- **Positive and negative per regex alternative.** A regex with `a|b` needs a
  matching and a non-matching case for both sides, plus the boundary between
  them.
- **Whitespace at every frame.** Test `""`, `" "`, `"\t"`, a leading/trailing
  space and a non-breaking space where the contract trims or preserves.
- **Boundaries.** Exercise limit, limit ± 1, empty, single, many, and null
  wherever the contract admits or rejects them. Name the boundary before asking
  for it.
- **Non-vacuity.** Apply the mutant by hand, or use a canary that fails when a
  clause is inverted. An assertion that cannot fail is not a test.
- **Import-closure selection.** Import the unit under test rather than
  reimplementing its decision; a test that duplicates the logic kills nothing.
- **In-process fakes.** Fake the runner, clock, network and filesystem at the
  seam; do not spawn a host process to test a decision.
- **Property-first for conditions.** Where the contract states a law (round
  trip, idempotence, ordering, bounds), write the property and keep named
  examples for the readable cases.
- **Discovery parity.** Keep the suite command's globs in step with the test
  files; an orphan test is silently unrun.

## Message contracts

User-facing text is the largest measured survivor family: 35–36% of survivors in
the two CLI/message-heavy repos were `StringLiteral` mutants. The recipe is a
table plus a grouped contract test, not a gate rule.

- **One table per module.** Export the stable messages as data
  (`MESSAGES = { refused: "…", empty: "…" }`), not as literals buried in
  branches. The table is the contract; the branch chooses a key.
- **One exact assertion per stable line.** A grouped test walks the table and
  asserts the exact text, with a separate row for each alternative the message
  has (empty, plural, refusal, success). `toContain("error")` kills no string
  mutant.
- **Only contracts.** A label with no consumer, an internal path fragment or a
  debug string is not a contract; leave it out. A table of every string in the
  module is a change detector, not a test.
- **Plural and empty branches are rows.** The branch that chooses a different
  message is the decision the test must pin, not just the default.
- **Audit, don't gate.** A scanner can list exported messages with no exact
  assertion; it is a work list. Do not add a rule that guesses which string is
  user-facing.

## Definition of done

A change is mutation-friendly when:

- each new decision has one test named for the outcome it owns;
- the empty, error and boundary rows are present, not just the happy path;
- a string or message contract is asserted exactly;
- an extracted helper has its own test and a failing canary;
- the suite command reaches every test file;
- a `legacyCodebase` migration, if used, names an owner, a ticket and a due
  date, and new code meets the target from day one.

### Code-review checklist

- Is this a decision or a line-count split? Split by decision.
- Does a result have one total shape?
- Is a boolean hiding two behaviours?
- Is a message or path grammar duplicated?
- Is an effect inside the core instead of the shell?
- Is wiring making a decision?

### Test-generation checklist

- Which alternative or precedence pair does this test name?
- Which exact field or message does it own?
- Which boundary is one past this one?
- Can the assertion fail for the right reason?
- Would a mutant of the condition be killed?
- Is the expected value contract-derived, not computed by the implementation?

## What not to conclude

- **No global mutation percentage.** A score is a survey; survivor clusters are
  the work list. Do not gate the percentage.
- **No line-count splitting.** Splitting one decision across files hides it.
- **No equivalence without an argument.** A survivor is equivalent only when
  the behaviour really is identical; record the argument.
- **Coverage is not mutation.** A line can be covered and its mutant survive.
- **No instruction prose or display labels as data.** A label with no consumer
  is not a contract; a table literal is not branch logic.
- **No CLI entry shell as a unit.** Argument parsing is a decision worth
  testing; process startup is wiring.
- **No temp cleanup by proxy.** A temp root created inside a helper is the same
  leak; the lexical read cannot see it, so the helper owns its own cleanup or a
  why-note above the test says why it need not. An imported helper or a
  same-file helper beyond the one-hop trace is the ceiling.

## Running the audit

The private `tools/mutation` package pins TypeScript and runs StrykerJS over
`git ls-files` test selection; the digest-pinned mutation-harness engine
orchestrates the audit in a container. It writes one gitignored
`.mutation-testing/` directory and supports `dry`, `force` and `incremental`.
Read survivor clusters per module and per operator family, never one
percentage: `StringLiteral` and `ConditionalExpression` usually lead in
CLI/report code, `Regex` in parsers, and
`ObjectLiteral`/`BlockStatement`/`ArrowFunction` defaults in wiring.

A survivor on a covered line means the test executed the line without pinning
its result. Classify it as a missing assertion, a boundary never crossed, an
equivalent mutant (with the argument) or wiring that belongs in an integration
test. Fix the test or delete the dead code; do not exclude the module.

Run the audit container so the summary can record the run's dry-run net time,
then diff two audits by survivor identity with the engine's `compare` command:

```bash
mutation-harness audit --foreground
mutation-harness compare before/survivors.csv .mutation-testing/summary/survivors.csv
```

### Reading a round

Compare module survivor counts and decision sites, not the percentage. A score
moves for reasons that have nothing to do with the tests: a timeout conversion,
a wider selection, a generated file.

- **Pin the timeout inputs.** A mutant timeout is
  `timeoutFactor * netTime + timeoutMS + overhead`, so `timeoutMS` and
  `timeoutFactor` are campaign pins: changing either makes two runs
  incomparable. Record the run's net time (the dry-run wall clock) with the
  totals, and report kills excluding timeouts alongside them; a timeout that
  becomes a survivor is a test-shape change, not a new gap.
- **Relocation is neutral; collapse is the lever.** Moving a decision into a
  helper keeps its mutants. Only a decision that stops existing — a table, a
  predicate, a named result — removes them.
- **Compare like with like.** Diff survivors per module by file, mutator and
  replacement text, not by line number: an insertion shifts every line. The
  compare command ignores line and column for exactly that reason, and counts
  duplicate identities rather than collapsing them.
- **The shape floor is a readability ratchet.** It proves a shape, never an
  oracle. A killed mutant proves the oracle; a green shape gate does not.
- **Decision sites need a caller graph.** Counting them is an audit measure,
  not a gate: the content cache is file-local.

A round earns its cost when the module table shows fewer survivors in the same
module and the same decision family — not when the total moves by a fraction of
a percent.

## Ratchets and staged migrations

A tightening applies immediately on the branch. A weakening is ignored: the
gate computes the strictest of the base revision and the working tree, so a
lowered floor or raised ceiling takes effect only after a reviewed merge to the
base. An agent cannot get green by weakening a check in the same pull request.

`legacyCodebase.migrations` stages a **raise** to a stricter standard; it never
points downward. It names the rule, `from` and `to`, an owner, a ticket and a
due date. The legacy set is derived from the base tree, so new code meets the
target from day one; pre-existing findings are grandfathered and counted on
every run until the due date. For a shape rule the identity is the source line
(`path:rule:<trimmed line>`, counted per key): an insertion or a re-indent above
a finding is free, while editing the finding's own line is the work. A finding
absent from the base is never grandfathered, a past-due migration fails, and a
stale one (no gap left) is a finding to remove.

The file coverage floor uses this shape. An absent `fileMinimums` defaults to
the house `100 / 100 / 100` for node coverage, so every file the per-file check
judges is fully covered; .NET keeps the line-only `min(80, aggregate line)`
default because a Cobertura report has no per-file function metric. A dated
migration stages the raise: its `from` grandfathers a base file, possibly below
the house default, while new files meet the target; a lower explicit floor is a
reviewed base-level exception, not a branch decision. The remediation is the work list:
list every file below the target, classify it (real test gap, effect adapter,
generated/vendored, dead code), fix the cause, raise the target, and remove the
migration when the gap is zero.

## Related guidance

- [`test-review.md`](test-review.md) — the mechanical test-hygiene rules and the
  why-note grammar.
- [`node-testing.md`](node-testing.md) — Node module and test conventions.
- [`property-testing.md`](property-testing.md) and
  [`property-testing-typescript.md`](property-testing-typescript.md) — the law,
  generator and canary shapes for property tests.
- [`coverage.md`](../coverage.md) — the coverage floors, report paths and the
  per-file default.
