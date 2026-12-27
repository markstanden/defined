---
Area: defined
Keywords: audit, audit/config-weakening, audit/coverage-exclusion, audit/legacy-migration, audit/sonar-exclusion, audit/suppression-marker, audit/skip-or-focus, audit/purity-undeclared, audit/undeclared-file, audit/declaration-error, audit/config-invalid, gate circumvention, exclusions, suppression markers, purity declarations
Summary: Run `defined explain audit` for the read-only gate-circumvention report and its rule ids; this doc is the remedy catalogue for every audit finding, so a weakening or marker is removed or justified rather than hidden.
---

# audit: the gate-circumvention report and its remedies

> **Rule and owner:** run `defined explain audit` for the verb guide and its
> rule ids. This doc is the remedy, not the rule text.

## Facts

- `defined audit` audits repo config in every mode and source markers in the
  selected files. It is a read-only report, not a gate: it prints one JSON line
  (`{"status":"audited"}` plus `findings`) and exits 0 whenever the report
  rendered. The operator runs `defined verify` or `comply` for the verdict.
- Every finding carries a canon rule id and a `defined explain` hint naming
  that rule.
  The rule ids are fixed:
    - `audit/config-weakening` — one per config weakening the gate already
      recognises: an `eslint`, `dotnet` or `typecheck` disable switch, a coverage
      line minimum below the house 80, or a narrowed `scope.include`. Run
      `defined explain audit/config-weakening`.
    - `audit/coverage-exclusion` — one per `coverage.<ecosystem>.exclude`
      entry; files behind it are never measured. Run
      `defined explain audit/coverage-exclusion`.
    - `audit/legacy-migration` — one per `legacyCodebase.migrations` entry,
      carrying its rule, from/to, due date and ticket. Run
      `defined explain audit/legacy-migration`.
    - `audit/sonar-exclusion` — one per active `sonar.exclusions`,
      `sonar.coverage.exclusions` or `sonar.issue.ignore.*` line in
      `sonar-project.properties`. Remove it or record its disposition in the
      repo register: permanent policy gets a reviewed reason and dated review;
      debt gets measured cost, removal condition and ticket/expiry when
      actioned. Run `defined explain audit/sonar-exclusion`.
    - `audit/suppression-marker` — one per disabled-rule marker such as
      `eslint-disable`, `NOSONAR`, `@ts-ignore`, `@ts-expect-error`,
      `@ts-nocheck`, `SuppressMessage`, `noqa`, `#pragma warning disable`,
      coverage-ignore comments and `ExcludeFromCodeCoverage`. Run
      `defined explain audit/suppression-marker`.
    - `audit/skip-or-focus` — one per skip or focus marker such as `.skip(`,
      `.only(`, `.todo(`, `xit(`, `fit(` and `Skip =`. Run
      `defined explain audit/skip-or-focus`.
    - `audit/purity-undeclared` — the repo declares no `purity` object. Run
      `defined explain audit/purity-undeclared`.
    - `audit/undeclared-file` — a non-test JS/TS file in the content scope that
      no purity declaration selects, when a policy exists. Run
      `defined explain audit/undeclared-file`.
    - `audit/declaration-error` — a purity policy error: a stale selector, a
      target outside the gated files, an adapter outside the frontier, a
      frontier that covers only adapters, a layer selector matching nothing, or
      a file claimed by two `purity.layers` ranks. Run
      `defined explain audit/declaration-error`.
    - `audit/config-invalid` — `.defined.json` fails to parse or validate. Run
      `defined explain audit/config-invalid`.
- A marker is a candidate, not a verdict: a recorded why-note may justify one.
- Audit reports every candidate on every run so each exclusion is reassessed;
  it never suppresses a dispositioned row. Keep the reassessment trail in a
  repo-owned disposition register using the format in
  `standards/run-modes.md` § audit.
- A base-tracked finding first exposed by widening scope in the same branch may
  be staged with a dated `legacyCodebase` migration (audit reports the entry as
  `audit/legacy-migration`; for purity findings the staged rule is the finding's
  own rule, for example `defined/effect-adapter` or `defined/adapter-surface`);
  new code still fails from day one.
- The verb contract and modes are in
  [`standards/run-modes.md`](../../standards/run-modes.md), the rule contract in
  [`standards/audit.md`](../../standards/audit.md); the rule ids are registered
  in [`runtime/lib/explain-topics.mts`](../../runtime/lib/explain-topics.mts).

## The preferred move

Remove the circumvention, not the evidence of it. For a config weakening,
restore the gate's default; if a repo genuinely needs a staged migration, make
it a dated `legacyCodebase` migration with an owner and ticket rather than a
permanent switch, including a base-tracked finding newly exposed by widening
scope in the same branch (the migration's legacy set still comes from the base
tree, so new code fails). For a coverage or Sonar exclusion, make the file
reachable and tested, or keep a narrow exclusion with its reason at the base. For a
purity gap, declare the selector, adapter or frontier entry the file actually
needs. For a suppression marker or skip/focus marker, fix the finding or record
the why-note the gate accepts; delete a forgotten `.only` immediately.

If the config itself does not parse, fix `.defined.json` first so the audit can
assess the rest. Do not delete a finding by lowering the bar: the audit lists
what it sees, and the gate's own `configDrift` is the single source of its
weakening list.

## Not the fix

- An `eslint-disable` or coverage-ignore comment placed to silence the audit:
  the marker is itself an `audit/suppression-marker` finding.
- Moving an exclusion from `.defined.json` to `sonar-project.properties`:
  `audit/sonar-exclusion` lists the second home too.
- Treating the audit's exit 0 as a passing verdict: it only means the report
  rendered.

## Tested

- The canon ids, their `defined explain` resolution and the single-home nudges
  are pinned by
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts)
  and [`runtime/lib/explain.test.mts`](../../runtime/lib/explain.test.mts).
