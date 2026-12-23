---
Area: decisions
Keywords: coverage, ratchet, coverage command, source population, new directory, test discovery, base revision
Summary: The ratchet now lets a branch's coverage command govern once the base declares a `source` population, so a new test directory can be added and measured in one PR; the population, floors and `satisfies` wiring stay base-owned.
---

# The coverage command follows the branch once the base declares a population

Found while cleaning PR #177: the ratchet pinned the base revision's coverage
command, so a branch could not add a test selector or measure a module in a new
directory. The gate reported the consequence as an orphan-test finding, which
reads as a test-layout error rather than a ratchet decision.

## Facts

- Before this change, `runtime/lib/ratchet.mts` `mergeCoverageEntry()` set
  `command: base.command`, and its header documented that a branch's changed
  command is ignored rather than trusted.
- The command is now `base.source === undefined ? base.command :
  working.command` (`runtime/lib/ratchet.mts:348`). A coverage command cannot be
  ordered by strictness, but a declared `source` population can: once the base
  pins the checked set, a branch may widen what its command runs without
  shrinking the set the gate verifies.
- The population, floors and `satisfies` wiring are unchanged base-owned
  guarantees: `source` unions (a branch may add, never remove), `exclude` keeps
  base entries the branch also lists (a branch may remove one, never add), a
  branch `root` is ignored, and `minimums`, `fileMinimums` and `satisfies`
  follow the existing merge.
- When the base declares no `source`, the base command still governs: the
  command itself is then the population, so a branch change could hide files.
  `runtime/lib/ratchet.test.mts` names both sides of that boundary.
- A branch command cannot hide a base-declared file: the merged `source` still
  requires it, and its absence from the branch command's report fails
  `coverage/source` by name
  (`runtime/steps/node-coverage.test.mts:2200`).
- Node check commands (and a package's restore setting) remain base-governed,
  unchanged.

## Inferred

- A PR that adds a covered module and its tests in a new directory is now
  green without an exclusion: the branch adds the selector and the source
  selector, and the population check proves the module was measured. The old
  workaround — keep logic in an already-matched directory and leave thin
  adapters in the new one — is no longer required.
- The anti-weakening guarantee is the population, not the command text. A
  branch that strips report data still fails the population check or the "no
  line data" check. A fabricated lcov writer would still pass, which is the same
  trust a branch already has over its own tests.

## Tested

- `node --test runtime/lib/ratchet.test.mts`: the working command governs when
  the base declares a population; the base command still governs without one;
  the base population, `root` and `satisfies` wiring survive a command change.
- `node --test runtime/steps/node-coverage.test.mts`: through the real base
  session, a branch command whose report omits a base-declared file runs, and
  the run fails with `coverage/source` for that file.
- Scratch branch proof, 2026-12-11: added `proof/new-dir/example.mts` and its
  test, added the selector to the branch coverage command and the source
  selector to the population, then `./runtime/comply.sh --check-only --full` →
  `{"status":"compliant"}` with `test-hygiene` and `node-coverage` both `pass`.
  Under the old ratchet the test would have been an orphan (not reached by the
  base command) and the source absent from the report.
- `defined comply` → `{"status":"compliant"}` on the change branch.

## Open questions

- Should a branch whose command is ignored (base declares no population) get a
  ratchet notice naming the reason, rather than the first symptom being an
  orphan-test finding? Not added: the population check already fails a hidden
  file, and a notice would need a config-shaped report channel.
