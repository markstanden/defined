---
Area: issues
Keywords: dotnet, mutation testing, stryker.net, fscheck, .NET integration, pilot, survivor classes, gate evidence, measured 2026-12-12
Summary: The .NET mutation pilot brief and its measured result: the 2026-12-12 integration-corpus run (Stryker.NET 5.2.0, 831 mutants tested, 69.92% after the gap pass; discovery parity 1 reached of 27 test projects). No C# shape rule gates: boolean flags, duplicate conditionals and temp cleanup are recorded as non-binding guidance, and a follow-up run supplies the measures the first run did not record.
---

# .NET mutation pilot: an integration corpus

**Status:** measured 2026-12-12 — no C# shape rule gates; a follow-up run is
briefed in the lake
`projects/defined/2026-12-12_dotnet-corpus-gate-evidence-work-brief.md`.

The mutation evidence is four Node/TypeScript scans (this repo, a CLI/config
bundle, a docs plugin and a test container). The gate's .NET surface — `dotnet`
and `dotnet-coverage` steps, C# property rules, Cobertura floors — had no
mutation evidence until this pilot. The pilot measures whether the Node survivor
classes and shape rules transfer; it is not a score gate.

## Questions the run must answer

1. **Survivor classes.** Answered: string literal 296 (27.7%) and block removal
   213 (19.9%) lead; there is no regex in the scope. The profile is message-led
   integration glue, so it matches the Node mix on string literals and not on
   `Regex`/`ConditionalExpression`.
2. **Harness reach.** Answered: 30 mutants had no coverage, concentrated in one
   integration's catch handlers and dead-letter helpers.
3. **Timeout share.** Answered: 2 of 831 tested (0.24%), excluded from the score
   rather than counted as kills.
4. **Shape-rule transfer.** Answered as guidance, not a gate: discovery parity
   and the property canaries were already gated; the message-led profile is
   confirmed but an exact-assertion rule would be brittle; boolean flags,
   duplicate conditionals and temp cleanup were not counted in this run and stay
   non-binding shapes.
5. **Cost.** Answered: 1,401 mutants created, 831 tested, 48–49 s at concurrency
   8 over 2,266 lines (0.47 mutants per line).

## Method

Run on the integration's machine; the agent cannot reach the checkout or push
it.

1. **Baseline.** Clean integration checkout, current gate pin, `defined verify`
   compliant. Record the test count and coverage command.
2. **Harness.** Add an isolated `tools/mutation/` package (its own lockfile) with
   `dotnet-stryker` pinned, a config that mutates the main project and selects
   the test project(s), and `.mutation-testing/` artefacts. Do not add the tool
   to the product graph or the gate.
3. **Coverage.** Produce the Cobertura report the gate already reads, so the
   covered-survivor column is honest.
4. **Run.** Start with one project and a bounded timeout; then widen. Record
   killed, survived, timeout, no-coverage and runtime-error counts separately.
5. **Ledger.** Write the survivor/no-coverage ledger beside the report, with
   `file + mutator + replacement` identity.

Suggested first config shape (verify the pinned version's option names against
its docs before running):

```jsonc
{
    "stryker-config": {
        "project": "src/…/….csproj",
        "test-projects": ["tests/…/….csproj"],
        "mutation-level": "Standard",
        "reporters": ["json", "cleartext"],
        "thresholds": { "high": 100, "low": 0, "break": 0 },
        "concurrency": 8,
    },
}
```

## Measurements

| Measure                                         | Why                                           |
| ----------------------------------------------- | --------------------------------------------- |
| Mutants, killed, survived, timeout, no-coverage | The raw profile; never one percentage         |
| Survivors by mutator class                      | The work list and the shape-rule evidence     |
| Survivor lines covered in Cobertura             | Proves the gap is assertion strength          |
| Per-module survivor counts                      | The prioritisation order                      |
| Wall time and concurrency                       | Whether a changed-module PR job is affordable |
| Excluded tests and reason                       | Makes the harness limit visible               |

The last three rows and the survivor ledger were briefed for the follow-up run
rather than recorded in the first (Part A of the follow-up brief).

## Shape-rule transfer to test

| Node rule                      | C# question                                                                             |
| ------------------------------ | --------------------------------------------------------------------------------------- |
| `house/no-boolean-flag`        | A `bool` parameter read in a condition; Roslyn analyser candidate — guidance, not gated |
| `house/duplicate-conditionals` | Composite conditions repeated in one file — guidance, not gated                         |
| `test-hygiene/temp-cleanup-*`  | Temp directories in xUnit fixtures cleaned outside the test — guidance, not gated       |
| `test-discovery-parity`        | Every test project reached by `coverage.dotnet.command`; calibrated 2026-12-12          |
| `property-canary-*`            | FsCheck canary, clause coverage and control row already gated                           |
| `StringLiteral`/message tables | Confirmed message-led (27.7% of mutants); no exact-assertion rule                       |

## Acceptance

- A report with totals, per-module table, survivor classes and the excluded-test
  cost.
- A decision on which shape rules transfer, and which are Node-only.
- The discovery-parity calibration result recorded.
- **No C# rule ships before the count.** A rule that would red the integration
  corpus is swept first, under the old pin, like every other rule.

## Constraints

- The integration lives on an external machine; the agent cannot run, push or
  bump it.
- Do not infer .NET operator families from the Node scans: Stryker.NET's
  mutators and FsCheck's harness differ.
- The integration may need a database or vendor SDK; a bounded project is the
  first target, not the whole solution.

## Facts

- Four Node/TypeScript mutation scans exist (this repo plus three consumer
  repositories), ~54,800 mutants; every survivor line was covered.
- The .NET surface was measured on 2026-12-12: Stryker.NET 5.2.0 on the
  integration corpus, 831 mutants tested, 69.92% after the gap pass, 49 s at
  concurrency 8. The report is in the private lake.
- The corpus's discovery-parity calibration is recorded in the private lake.

## Inferred

- The Node survivor mix may not transfer: Stryker.NET's mutators and FsCheck's
  harness differ, so the shape-rule transfer is a question the run answers, not
  an assumption.
- A bounded project is the affordable first target; a whole-solution run is a
  later decision.

## Open questions

- The five measures the first run did not record (follow-up brief, Part A).
- The three shape counts that would turn the guidance into evidence (Part B).
- Is a changed-module PR job affordable on the integration's machine?
- Does the integration's test project move to Microsoft.Testing.Platform
  permanently, so the harness stops patching a tracked file?

## Related

- `standards/testing/mutation-friendly.md` — the code and test rules the pilot
  tests for transfer.
- `projects/defined/2026-12-12_dotnet-corpus-gate-evidence-work-brief.md` (lake) — the
  follow-up run and its return block.
- `projects/defined/2026-12-09_mutation-full-run-6.md` (lake) — the Node
  baseline and the measurement shape to copy.
- `tools/mutation/` — the Node harness and the changed-module job this pilot
  would mirror.
