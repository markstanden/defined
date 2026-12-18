---
Area: decisions
Keywords: eslint, legacyCodebase, migration, per-finding, source line, identity, prettier, ratchet, adapter rule
Summary: A staged house ESLint finding is keyed by path:rule:<trimmed source line> with a per-key count, superseding the position key path:line:column:rule; the finding carries its source line, and the report counts grandfathered findings per file.
---

# Migration identity by source line, not position

_2026-12-10, round 4 WS0. Supersedes the identity in
[`mutation-shape-rules-shipped-the-per-finding-eslint-migration.md`](mutation-shape-rules-shipped-the-per-finding-eslint-migration.md);
the contract is [`standards/node-eslint.md`](../../standards/node-eslint.md).
The knowledge-lake record is `decisions/migration-identity-by-source-line-not-position.md`._

## Facts

- The first key was `path:line:column:rule`. It churns on anything above or to
  the left of a finding: an inserted import, a comment, a re-indent, a
  reformat.
- **No consumer has used a per-finding ESLint migration.** The only live
  migrations in the estate are three file-level coverage floors in
  a TypeScript container harness; every shape finding so far was refactored. The
  first intended user is the adapter-surface rule, whose remedy is an edit to a
  staged file — position keys would un-grandfather that file on its first split
  commit.
- The key is now `path:rule:<trimmed source line>`, counted per key. Base counts
  are derived from the materialised base tree; a working finding is
  grandfathered while the count for its key is at or below the base count.
- The finding carries its full source line in the diagnostic as `source`. The
  rendered copy is clamped to 160 characters; the key trims and never
  truncates.
- The run notice reports grandfathered findings per file
  (`3 in test-review-cli.mts, 1 in mgsv-mods-cli.mts`), not a rule-level total.
- Prettier is a gate step on both sides, so a reformat is free: insertion,
  re-indent and reformat above a finding leave the key unchanged, while editing
  the finding's own line is the work.
- Stale and past-due semantics are unchanged: a migration with no gap left, or
  past its due date, is a finding.

## Inferred

- The code text is the agent's working identity: it is what grep finds and what
  a rebase preserves. A bare line number is unverifiable after any repair.
- The per-key count is what keeps collision immunity. Identical trimmed lines
  are the only collision, and the second copy is caught as `base + 1`.
- Stability and security are independent. The key set is always derived from the
  base source, never committed, so a stable key cannot become an editable
  allowance.
- Committed identity was not chosen. A committed list of keys is editable on the
  branch and would turn the grandfather into an allowance.

## Tested

- `runtime/core/eslint-migration.test.mts`: an insertion above, a re-indent, an
  edited line, the same line in another file, two rules on one line, a second
  identical copy, per-file counts, past-due and stale.
- `runtime/steps/eslint.test.mts`: the same properties through the step seam,
  including the failing diagnostic's `source`, with base and working trees
  written as real files.
- `runtime/core/report.test.mts`: a long `source` is clamped to 160 characters in
  the rendered JSON.

## Failed approaches

- **Symbol key** (`path:rule:enclosing function`): a new finding inside the same
  function inherits the grandfather, which is the one hole that matters.
- **Snippet hash plus count**: the same stability as the trimmed line with an
  extra normalisation step; a reformat changes both equally.
- **Whitespace-collapse normalisation**: no case exists while prettier runs as a
  gate step, and it would merge lines that differ only inside a string.
- **File freeze**: unnecessary once edits above a finding are free and both
  trees are prettier-formatted for the same config revision.

## Open questions

- Should the finding carry an end line for a multi-line node, or is the start
  line enough for grep and identity?
- Is a pathological minified line worth capping the key length, given keys are
  held in memory and never committed?
- Do per-key counts belong in the compact JSON line, or only in the notice and
  `--full`? **Answered 2026-12-10: the compact line.** A `migration` notice
  carries the per-file distribution, so a green run still shows where the debt
  sits; the step notice keeps the per-rule total and deadline.
