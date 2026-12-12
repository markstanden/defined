---
Area: issues
Keywords: dotnet, mutation testing, stryker.net, fscheck, .NET integrations, pilot, survivor classes, gate evidence, integration corpus
Summary: The .NET mutation pilot brief: the four Node scans leave the .NET estate unmeasured; this is the .NET integration run, the measurements to take, the shape rules to test for transfer, and the decision the count must support. No C# rule ships before it.
---

# .NET mutation pilot

The mutation evidence is four Node/TypeScript scans — this repo and three
consumer repos. The gate's .NET surface —
`dotnet` and `dotnet-coverage` steps, C# property rules, Cobertura floors — has
no mutation evidence at all. The pilot measures whether the Node survivor
classes and shape rules transfer; it is not a score gate.

## Questions the run must answer

1. **Survivor classes.** Which Stryker.NET mutators dominate, and do they match
   the Node mix (`StringLiteral`, `ConditionalExpression`, `Regex`)?
2. **Harness reach.** How many mutants are no-coverage because a test spawns a
   process, needs a database, or lives outside the selected test project?
3. **Timeout share.** How many mutants time out rather than being killed? A
   score that counts timeouts as kills hides assertion weakness.
4. **Shape-rule transfer.** Do the shipped Node rules have a C# analogue:
   boolean flag parameters, duplicate conditionals, temp cleanup, test discovery
   parity, property canaries?
5. **Cost.** Mutants, wall time, concurrency and the disk/inode footprint on a
   separate machine.

## Method

Run on a separate machine; the agent cannot reach the checkout or push it.

1. **Baseline.** Clean .NET integration checkout, current gate pin, `defined verify`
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

## Shape-rule transfer to test

| Node rule                      | C# question                                                                              |
| ------------------------------ | ---------------------------------------------------------------------------------------- |
| `house/no-boolean-flag`        | A `bool` parameter read in a condition; Roslyn analyser candidate                        |
| `house/duplicate-conditionals` | Composite conditions repeated in one file                                                |
| `test-hygiene/temp-cleanup-*`  | Temp directories in xUnit fixtures with `IDisposable`/`IAsyncLifetime`                   |
| `test-discovery-parity`        | Every test project reached by `coverage.dotnet.command`; the calibration is already open |
| `property-canary-*`            | FsCheck canary, clause coverage and control row already gated                            |
| `StringLiteral`/message tables | Are user-facing messages asserted, or is the C# profile message-led too?                 |

## Acceptance

- A report with totals, per-module table, survivor classes and the excluded-test
  cost.
- A decision on which shape rules transfer, and which are Node-only.
- The dotnet discovery-parity calibration result recorded.
- **No C# rule ships before the count.** A rule that would red the .NET
  integrations is swept first, under the old pin, like every other rule.

## Constraints

- The .NET integrations live on a separate machine; the agent cannot run, push
  or bump them.
- Do not infer .NET operator families from the Node scans: Stryker.NET's
  mutators and FsCheck's harness differ.
- The .NET solution may need a database or vendor SDK; a bounded project is the
  first target, not the whole solution.

## Facts

- Four Node/TypeScript mutation scans exist — this repo and three consumer
  repos — ~54,800 mutants; every survivor line was covered.
- The .NET surface — the `dotnet` and `dotnet-coverage` steps and the C# property
  rules — has no mutation evidence.
- The .NET integrations are the corpus for the discovery-parity calibration,
  which is pending on a separate machine.

## Inferred

- The Node survivor mix may not transfer: Stryker.NET's mutators and FsCheck's
  harness differ, so the shape-rule transfer is a question the run answers, not
  an assumption.
- A bounded project is the affordable first target; a whole-solution run is a
  later decision.

## Open questions

- Which mutator classes dominate, and how much is no-coverage or timeout?
- Do the shipped Node shape rules have a C# analogue worth gating?
- Is a changed-module PR job affordable on a separate machine?

## Related

- `standards/testing/mutation-friendly.md` — the code and test rules the pilot
  tests for transfer.
- The pending .NET discovery-parity calibration (knowledge lake) — the
  measurement this pilot waits on.
- `projects/defined/2026-12-09_mutation-full-run-6.md` (lake) — the Node
  baseline and the measurement shape to copy.
- `tools/mutation/` — the Node harness and the changed-module job this pilot
  would mirror.
