# Running the gate: comply, verify and scan

`defined comply` is the local and agent command: bootstrap (installs only what
`.defined.json` `seed` names) → repair safe findings → verify in one pass. It
holds the per-checkout lock and exits 0 only when the checkout is green.

`defined verify` is the read-only pipeline check the installed
`defined--verify.yml` runs in CI. It never writes to the checkout; it does
report bootstrap drift and runs the full no-fix pass. `verify` and `scan` may
still warm the gate's own pin-keyed cache and dependency volumes (compile
cache, provider plugins, content caches, and a cold scratch install copied into
an empty dependency volume), never the checkout.

`comply` runs its repair and verification passes in the checkout itself, so
the .NET build reuses restored `obj` state and any report stays where a scanner
reads it; build outputs the consumer does not gitignore enter the git scope on
the next run.

`defined scan` is the install-less read-only static tier and the fast inner
loop: it never adopts or demands a gate-owned artefact. It runs only checks
that need file bytes and the image's tools — `node`, `eslint`, `purity`,
`architecture`, `test-hygiene`, `shell`, `yaml`, `workflow`, the `tofu` format
check and the workflow-filename grammar — restoring the repo root only when a
consumer Prettier or ESLint config needs it. It skips `node-checks`,
`node-coverage`, `typecheck`, the dotnet family, a consumer `naming.command`,
and `tofu init`/`validate`; those report `skip` under one `selection` notice
that names them and says `scan` never repairs — coverage floors, typecheck and
test execution need `comply` for the full verdict. Use
`defined scan --files <paths>` to narrow the static content checks to the files
and directories you changed; a named directory expands to the git-scope files
beneath it.

## audit

`defined audit [--diff [--base <ref>]] [--files <paths…>] [--min|--full]` is a
read-only gate-circumvention report, not a gate and never a verdict. It audits
`.defined.json` and `sonar-project.properties` in every mode, plus suppression
and skip/focus markers in source files: the whole git inventory by default,
`--files` narrowed like `scan --files`, or `--diff` scanning every file changed
since the merge base — whole files, including untracked files — with the base
from `--base`, else `DEFINED_BASE_REF`, else `origin/HEAD`. `--diff` and
`--files` conflict, and `--base` without `--diff` or `--timings` is a usage
error.

It prints one compact JSON line (`{"status":"audited"}` plus `findings`), each
finding carrying its canon audit rule id and a `defined explain` hint naming
that rule;
`--full` adds the `scope` and `declarations` blocks. It exits 0 whenever the
report rendered, 1 on a runtime failure and 2 on a usage error. It holds no
lock, writes no ratchet, cache or run record, and runs with the repo mounted
read-only and no network. The rule contract is
[`standards/audit.md`](audit.md); the remedies and rule ids are catalogued in
[`docs/defined/audit.md`](../docs/defined/audit.md); run `defined verify` or
`comply` alongside it for the verdict.

### Disposition register

Audit reports every candidate on every run so the repo reassesses its
exclusions. When a finding is deliberately retained, record its disposition in
a repo-owned register (for example alongside the Sonar exclusions or in a
dedicated audit-dispositions doc); audit never suppresses a recorded row.

```markdown
| Rule                       | Location                        | Verdict           | Reason                | Review / removal                                             |
| -------------------------- | ------------------------------- | ----------------- | --------------------- | ------------------------------------------------------------ |
| `audit/sonar-exclusion`    | `sonar-project.properties`      | retained — policy | vendored dependencies | reviewed 2026-12-26                                          |
| `audit/coverage-exclusion` | `.defined.json` `lib/types.mts` | retained — debt   | type-only module      | remove when runtime code lands (ticket #123, due 2027-06-30) |
```

A permanent policy category carries a reviewed reason and dated review. A debt
row carries its measured cost, removal condition, and ticket/expiry when the
removal is actioned.

## Never chain comply with a read-only verb

Run `defined comply` alone. `comply` already runs the full verification pass
that `verify` runs (and a superset of `scan`'s static tier), so
`defined comply && defined scan` (or `&& defined verify`) repeats checks and
doubles the CPU time for no new signal. If you need a read-only verdict, use
`verify` (full) or `scan --files` (static inner loop) `_instead of_
`comply` — not after it.
