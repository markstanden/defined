# Audit rules: gate-circumvention findings

`defined audit` prints one compact JSON line (`{"status":"audited"}`, plus
`findings` when present). Each finding carries one canon rule id and a
`defined explain <rule>` hint. The verb and its modes are in
[`run-modes.md`](run-modes.md) § audit; the remedy catalogue with the preferred
fixes is [`docs/defined/audit.md`](../docs/defined/audit.md).

## Rule ids

- `audit/config-weakening` — one per config weakening the gate recognises:
  an `eslint.disable`, `dotnet.disable` or `typecheck.disable` switch, a
  coverage line minimum below the house 80, or a narrowed `scope.include`.
  Restore the default, or stage a dated `legacyCodebase` migration rather than
  keeping a permanent switch.
- `audit/coverage-exclusion` — one per `coverage.<ecosystem>.exclude` entry;
  files behind it are never measured. Test the file or keep a narrow base
  exclusion with its reason.
- `audit/legacy-migration` — one per `legacyCodebase.migrations` entry,
  carrying its rule, from/to value, due date and ticket. Burn it down by the due
  date; never lower the target. Findings first exposed by widening scope in the
  same branch may be staged with a dated migration (for example
  `defined/effect-adapter`), while new code still fails from the first commit.
- `audit/sonar-exclusion` — one per active `sonar.exclusions`,
  `sonar.coverage.exclusions` or `sonar.issue.ignore.*` line in
  `sonar-project.properties`. Remove it, or record its disposition in the
  repo's register: a permanent policy category needs a reviewed reason and
  dated review; debt needs measured cost, removal condition and ticket/expiry
  when actioned.
- `audit/suppression-marker` — one per disabled-rule marker: `eslint-disable`,
  `NOSONAR`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `SuppressMessage`,
  `noqa`, `#pragma warning disable`, `c8`/`istanbul`/`v8 ignore` and
  `ExcludeFromCodeCoverage`. A marker is a candidate, not a verdict: a recorded
  why-note may justify one; otherwise fix the finding.
- `audit/skip-or-focus` — one per skip or focus marker: `.skip(`, `.only(`,
  `.todo(`, `xit(`, `fit(` and `Skip =`. A recorded why-note may justify a
  skip; a focus marker must be removed.
- `audit/purity-undeclared` — the repo declares no `purity` object, so the
  audit cannot report file-level declarations. Declare the policy or adopt one
  selector at a time.
- `audit/undeclared-file` — a non-test JS/TS file in the content scope that no
  purity declaration selects, when a policy exists. Add the selector, adapter
  or frontier entry the file needs, or remove the orphan file.
- `audit/declaration-error` — a purity policy error: a stale selector, a target
  outside the gated files, an adapter outside the frontier, a frontier that
  covers only adapters, a layer selector that matches nothing, or a file
  claimed by two `purity.layers` ranks. Fix the selector or declaration.
- `audit/config-invalid` — `.defined.json` fails to parse or validate; the
  audit cannot assess the rest until it is fixed.

The rule ids are registered in
[`runtime/lib/explain-topics.mts`](../runtime/lib/explain-topics.mts) and the
remedy catalogue is pinned by
[`runtime/lib/explain-docs.test.mts`](../runtime/lib/explain-docs.test.mts).

## Disposition register

Audit repeats every candidate every run so each exclusion is reassessed; it
never suppresses a retained finding. Record deliberate dispositions in a
repo-owned register (for example `sonar-exclusions.md` or a dedicated
audit-dispositions doc) using this shape:

```markdown
| Rule                       | Location                        | Verdict           | Reason                | Review / removal                                             |
| -------------------------- | ------------------------------- | ----------------- | --------------------- | ------------------------------------------------------------ |
| `audit/sonar-exclusion`    | `sonar-project.properties`      | retained — policy | vendored dependencies | reviewed 2026-12-26                                          |
| `audit/coverage-exclusion` | `.defined.json` `lib/types.mts` | retained — debt   | type-only module      | remove when runtime code lands (ticket #123, due 2027-06-30) |
```

Permanent policy rows carry a reviewed reason and dated review; debt rows carry
their measured cost and removal condition, plus a ticket and expiry when the
removal is actioned.
