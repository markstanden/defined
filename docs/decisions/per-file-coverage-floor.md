---
Area: decisions
Keywords: coverage, lcov, per-file, fileMinimums, adapters, purity, composition root, integration test, ratchet
Summary: Node coverage can enforce a per-file floor, with declared effect adapters on their own declared floor and a composition root covered by an integration test rather than an exemption.
---

# Per-file coverage floor

The aggregate coverage floor hides a single-file regression: a report at
98.81% branch in one file sat inside a 99.76% repository and no check named it.
`parseLcov` never read the `SF:` record, so the gate could not see a file at
all.

## Facts

- **The report keeps its files.** `parseLcovReport` returns aggregate totals and
  one record per `SF:` path; `parseLcov` stays as the totals-only view. Per
  record counters are validated exactly as before.
- **A repeated path is merged, not appended.** Node's lcov reporter writes one
  `SF:` record per test process, so a module imported by several test files or
  by a spawned child lands as several records. Comparing fragments failed
  `lib/git-bin.mts` in the dotfiles consumer at 50% branch while the union was 62.5%,
  and no test can raise a fragment. `parseLcovReport` now unions the detail
  records (`DA` line, `BRDA` `(line, block, branch)`, `FN`/`FNDA` name) for a
  repeated path: a line, branch or function any record covered counts as
  covered, the file is judged once, and the aggregate counts it once. A record
  with no detail lines falls back to its summary counters, so a summary-only
  reporter still parses. A malformed detail line fails loudly, like a malformed
  counter.
- **A floor per file.** `coverage.node.fileMinimums` takes the same shape as
  `minimums`. A metric with `found === 0` is skipped, so a branch-free module
  cannot fail a branch floor; `compareMinimum` would otherwise treat it as 0%.
  Each failed metric is a `coverage/<metric>` diagnostic carrying the file, the
  pair, the floor and the hits still needed — `branch 88.4% (708/801) < 90%
  minimum — 13 more branch hits needed` — so a red run names the work rather
  than a ratio. The notice counts every failing file; the diagnostic list caps
  at ten files.
- **Adapters carry a declared floor.** A file named in
  `purity.effects.allow` faces `coverage.node.adapterMinimums` when declared
  (line required, every metric at least 80) and `fileMinimums` otherwise. The
  purity rule already rejects a declared effect the file never uses, so the
  lowering cannot be invented for a pure file. The aggregate still counts the
  file.
- **A composition root needs a test, not an exemption.** `runtime/comply.mts`
  sat at 86.6% line: its uncovered lines were the per-step wiring closures and
  `main()`. `fileExempt` (a selector list) was built, dogfooded and removed:
  `runPass` now takes an injected runner, and
  `runPass_runsEveryStepInTheRealPlan` runs the real 16-step plan against a temp
  repo with a faked command layer. The file clears 90/90 on both metrics.
- **Node's coverage-ignore comments are unusable here.** Measured: with
  `/* node:coverage disable */` around a block, the lcov reporter's `LF`/`LH`
  totals still count the ignored lines and report them as hit. That inflates
  coverage, so unreachable index and `match.index` fallbacks were removed as
  dead code instead, and the few genuinely reachable guards were tested.
- **This repo's own floor.** `.defined.json` carries `fileMinimums` 90 line and
  90 branch per file, with dated `legacyCodebase` migrations raising line and
  branch to 100 (from 90) and function to 100 (from 80) by 2027-02-01; new
  files meet 100/100/100 immediately. Declared adapters carry
  `adapterMinimums` 100/100/100 and are fully covered now. The baked ESLint
  config and the type-declaration files are excluded from the coverage command,
  not the whole `standards/` tree: `standards/cognitive-complexity.mjs` is the
  in-house rule and the unit tests import it, so it stays measured.
- **Adapters sit on the house floor.** The declared adapter files reach
  100/100/100 rather than a lower floor; their error-handling branches are
  covered through injected seams and fakes.

## Inferred

- The right lowering is a declaration the gate already validates, not a new
  opt-out list. A file declared impure must genuinely use its declared effect,
  so the coverage break and the purity break are the same claim.
- A composition root's uncovered lines are wiring, so the honest test is
  integration: the plan is complete, each step runs once, and the runner is the
  only seam needed.

## Tested

- `./runtime/comply.sh` → `{"status":"compliant"}` on 2026-12-09: the run's own
  per-file check passed, with the four effect adapters the only files below
  90% branch (now on the declared 80/80 adapter floor).
- `node --test` whole suite through the gate's coverage command; the lcov
  report has no pure file below 90% line or branch.
- Gate tests: per-file failure names the file, metric and shortfall; an adapter
  faces its declared floor; an absolute `SF:` path is normalised before matching; a
  branch-free file passes a branch floor; the failure list caps at ten files
  with a count.
- Duplicate-record tests: two records with disjoint `DA` lines merge into one
  file at 2/2 lines and 1 found line in the aggregate; a line hit by one record
  counts; a branch taken by one record counts; a function called by one record
  counts; a `-` branch stays untaken; a function named only by `FNDA` is
  registered; a summary-only first record merges detail from the second; a
  malformed `DA`/`BRDA`/`FN`/`FNDA` line throws naming the directive.
- The dotfiles consumer's union was re-measured after the merge: `lib/git-bin.mts`
  is one record at 100% line and 62.5% branch, the uncovered branch being the
  not-found throw rather than a fragment of the file.
- `runPass_runsEveryStepInTheRealPlan`: results are one per `STEP_IDS` entry, in
  plan order.

## Open questions

- No changed-file ratchet: it needs a merge base, and a read-only verify runs
  coverage in a `/tmp` scratch copy with no `.git`. A shallow clone would make
  the check silently skip, which is worse than the aggregate-only signal.
- The .NET coverage step still enforces aggregate minimums only; Cobertura
  carries per-class data if parity is wanted later.
