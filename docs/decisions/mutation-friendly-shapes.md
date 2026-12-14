---
Area: decisions
Keywords: mutation testing, shape gates, ratchet, legacy migration, fileMinimums, discovery parity, boolean flags, audit
Summary: The mutation evidence is four Node/TypeScript scans where every survivor line was covered; the gate now ships mutation-shape rules with a base-config ratchet and dated migrations, while the mutation score itself stays an on-demand audit.
---

# Mutation-friendly shapes: gated rules, staged migrations

The mutation scans found a real gap above the coverage floor: the surviving
lines were executed, so the defect is assertion strength and unit shape, not
coverage. The decision is to gate the shapes we can decide mechanically, stage
pre-existing debt through a dated migration, and keep the mutation score as an
audit rather than a threshold.

## Facts

- **The evidence is four Node/TypeScript scans.** `defined` 12,393 mutants /
  1,666 survivors (84.04% total, 86.21% on covered lines);
  the dotfiles consumer 19,363 / 4,499 (71.66%, 75.51%);
  a TypeScript OpenCode plugin 3,324 / 432 (85.62%, 86.82%);
  a TypeScript container harness 19,681 / 4,178 (64.29%, 75.18%). Every survivor
  line was covered: the gap is assertion strength, not execution.
- **Small and pure is a proxy, not the cause.** The predictors are independent
  behaviours per assertion, grammar/branch density, equivalent-mutant surface,
  harness reach (in-process) and surface homogeneity. Splitting a function
  without changing those moves survivors rather than removing them.
- **The live bypass was config weakening.** File-level coverage was being
  lowered on a branch to pass. The gate now computes the strictest of the base
  revision and the working tree: tightening applies immediately, a weakening is
  ignored on the branch and takes effect only once it is on the base after a
  reviewed merge. An agent cannot get green by weakening a check in the same
  pull request.
- **A migration is a forward permit.** `legacyCodebase.migrations` names the
  rule, `from`/`to`, an owner, a ticket and a due date. It never points
  downward. The legacy set is derived from the base tree, so a finding absent
  from the base is never grandfathered. A past-due migration fails; a stale one
  is a finding.
- **The two zero-calibration rules ship first.** Test-discovery parity is a
  repo-level defect in `test-hygiene`: a tracked test file no declared suite
  command reaches. Boolean-flag parameters become the house ESLint rule
  `house/no-boolean-flag`, with a staged migration for the existing estate.
  The remaining shape rules ship in waves, each with its own migration.
- **The per-file coverage floor is the house 100/100/100.** An absent
  `fileMinimums` is `{ line: 100, branch: 100, function: 100 }` for node
  coverage, so every file the per-file check judges is fully covered. .NET
  keeps the
  line-only low default `min(80, aggregate line)` because a Cobertura report
  has no per-file function metric. Omitting the key no longer disables the
  per-file check. A dated migration stages the raise: its `from` grandfathers a
  file present at the base — even below the house default — and new files meet
  the target from day one.
- **The base ref is part of the contract.** CI passes the PR base SHA (or the
  previous main tip on a push) as `DEFINED_BASE_REF` and fetches it; local
  `comply`/`verify` default to `origin/HEAD`. A missing base on a
  non-first-adoption run is an error, not a skip.
- **The mutation score stays audit-only.** The gate cannot judge oracle quality,
  and a global percentage invites exclusion policies. The audit's survivor
  clusters are the work list.

## Inferred

- A shape rule with a base-derived legacy set is calibrated by its own first
  run: the distribution is recorded by the base findings, not a separate
  advisory pass.
- A house 100/100/100 per-file default makes the aggregate a backstop rather
  than the signal; the migration's remaining count is the work list.
- The two zero-calibration rules are the cheapest proof that the model works
  before the remaining waves ask for consumer refactors.

## Tested

- 2026-12-10: `defined comply` on the `defined` source repo →
  `{"status":"compliant"}`; the ratchet reads `origin/HEAD` locally and
  `DEFINED_BASE_REF` in CI.
- 2026-12-10: the ratchet's pure merge covers coverage minimums and per-file
  floors, ESLint ceilings and opt-outs, scope/workspace/purity unions, purity
  exemptions, node checks, seed and migrations; the gate runs the effective
  config.
- 2026-12-14: the node coverage step defaults an absent `fileMinimums` to
  100/100/100 regardless of the aggregate; a migration's `from` grandfathers a
  base file below the default while a new file meets the target. The .NET step
  keeps the line-only `min(80, aggregate line)` cap, including the low- and
  high-aggregate caps; an explicit floor still wins on both.
- 2026-12-10 estate: the dotfiles consumer 97/91/98 and a TypeScript server
  18/20/21 declare no `fileMinimums`; the other five consumers declare one.
- Discovery parity is measured in fixtures: an orphan test file, a stale
  selector, a tracked script, an opaque command, a file-level why-note and a
  package-relative selector.

## Failed approaches

- The earlier blanket deferral ("wait for the estate scan") left the coverage
  omission as a bypass and delayed rules the evidence already supported.
- A boolean `legacyCodebase.allowX: true` is an off switch with extra steps: it
  exempts new code too, so it protects nothing.
- Trusting a committed baseline as the allowance: an agent can edit it. The
  base tree is the boundary.
- Grandfathering a false positive institutionalises a rule defect; fix the rule
  before the pin bump.

## Open questions

- The exact estate distribution for each remaining shape rule (duplicate
  conditionals, optional spreads, regex density, non-total results, the CLI
  budget, data-table contracts and `after()`-only cleanup) is produced by its
  first base run.
- Whether the .NET/FsCheck repos reproduce the same predictors or have
  different operator families.
- When the discovery parser should read an opaque test runner's configuration
  (a `vitest` workspace, a custom dispatcher) rather than defer.

## Related

- [`mutation-testing-audit-only.md`](mutation-testing-audit-only.md) — why the
  score is not a gate check.
- [`per-file-coverage-floor.md`](per-file-coverage-floor.md) — the per-file
  mechanism and its adapter exemption.
- [`../../standards/testing/mutation-friendly.md`](../../standards/testing/mutation-friendly.md)
  — the consumer code and test rules, served by
  `defined explain mutation-friendly`.
- `docs/issues/coverage-floor-remediation.md` — the per-repo work list for the
  coverage default.
