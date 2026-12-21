---
Area: decisions
Keywords: audit, verb, gate circumvention, exclusions, suppression markers, purity declarations, configDrift, explain, JSON, read-only, report verb
Summary: A read-only `defined audit` verb reports gate-circumvention evidence — repo config weakenings, exclusions, declarations and source markers — as one compact JSON line with canon rule ids and `defined explain` hints, never a gate verdict.
---

# Decision — `audit`: the gate-circumvention report

## Facts

- `defined audit [--diff [--base <ref>]] [--files <paths…>] [--min|--full]`
  is a read-only report verb, not a result verb: it joins `Verb` and is
  excluded from `ResultVerb` (`runtime/core/argv.mts`), so it never enters the
  run plan, ratchet, lock or run record. Repo config (`.defined.json` and
  `sonar-project.properties`) is audited in every mode; source markers are
  scanned over the whole git inventory by default, `--files` narrows like
  `scan --files` (directories expand, paths outside the git scope are a usage
  error), and `--diff` scans every file changed since the merge base — whole
  files, not added lines — including untracked files.
- The base resolves from `--base`, else `DEFINED_BASE_REF`, else `origin/HEAD`,
  matching `reflect`. `--diff` and `--files` conflict; `--base` without
  `--diff` and `--timings` are usage errors.
- Output is the comply contract: one compact JSON line `{"status":"audited"}`
  plus `findings` in the gate's `Diagnostic` shape (check `audit`, kind
  `finding`, rule, message, file, line, source, and a `defined explain <rule>`
  hint). `--min` is the default; `--full` adds the `scope` and `declarations`
  blocks. Config findings carry `file` but no `line`.
- The canon is ten rule ids, each resolving through `defined explain` to
  `standards/audit.md` and nudged from the remedy doc `docs/defined/audit.md`:
  `audit/config-weakening` (one per `configDrift` notice, called not
  re-derived), `audit/coverage-exclusion`, `audit/legacy-migration`,
  `audit/sonar-exclusion`, `audit/suppression-marker`, `audit/skip-or-focus`,
  `audit/purity-undeclared`, `audit/undeclared-file`,
  `audit/declaration-error` and `audit/config-invalid`. The guide
  `defined explain audit` serves `standards/run-modes.md`.
- Exit codes: 0 whenever the JSON line rendered (findings or not), 1 on a
  runtime failure (git/fs probe), 2 on a usage error. The verb is read-only:
  no lock, ratchet, cache write, run record or network; both launchers mount
  the repo `:ro` with no dependency caches, like `explain`.
- A marker is a candidate, not a verdict: a recorded why-note may justify one.
  The config source is the repo root, so a gitignored `.defined.json` is
  honoured; a config that fails to parse or validate is one
  `audit/config-invalid` finding, never a crash.
- Settled by the operator, 2026-12-21: **D1** JSON in the comply contract with
  human-readable messages and canon/hint links (not Markdown), top-level keys
  `status: "audited"` and `findings`; **D2** `--diff` is merge-base to working
  tree including untracked files; **D3** no gate verdict inside the audit; **D4**
  repo-config audit with file-level declarations only, no per-function AST;
  **D5** exit 0 whenever the report rendered; **D6** no core-side declaration
  grammar is needed — one grammar home for marker patterns, never widen a
  boundary to share code.

## Inferred

- The personal evidence engine in system-config duplicated the gate's config
  keys and marker patterns; moving the audit into the gate gives one source of
  truth for the canon and one home for the marker grammar shared with
  `reflect`'s circumvention scan.
- `--diff` scanning whole changed files is the useful default for a review:
  a hunk view would miss a sibling marker in the same file and add parsing
  complexity for no signal.

## Tested

- Planning verified against both repos on 2026-12-21: the gate repo at
  `197160d82915c009503bad8fd1df6879719f1929`, `defined comply` compliant,
  `node --test runtime/core/argv.test.mts` 21 pass, and the absence of `audit`
  from the parser before this effort.
- Unit and fixture suites: `node --test` passes with the audit parser, pure
  core, wiring, launcher and fixture suites; `runtime/audit-fixture.test.mts`
  proves repo, files and diff modes over a temp git repo.
- `defined comply` is compliant with 100% line/branch/function coverage on the
  new audit core modules; `./runtime/comply.sh audit --diff` exits 0 with a
  JSON line carrying `"status":"audited"` (and findings on this repo);
  `defined explain audit/suppression-marker`
  resolves to `standards/audit.md` with a pointer to `docs/defined/audit.md`.
- `./runtime/comply.sh audit`, `audit --files runtime/core/argv.mts` and
  `audit --full --diff --base no-such-ref` were probed through the source shim:
  the first two render JSON and exit 0, the last exits 2 naming the bad base.

## Open questions

- The `:ro` working-tree `git diff` / `ls-files -o` path was probed through the
  source shim on 2026-12-21 (`./runtime/comply.sh audit --diff`, exit 0); the
  committed `base...HEAD` fallback is not needed and is not implemented.
- Wiring `defined audit --diff` into `_reflect` / `_pr` and an optional
  gate-verdict section are separate follow-up efforts.
