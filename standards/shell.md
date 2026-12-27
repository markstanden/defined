# Shell standards

Hard rules for tracked shell scripts. Naming is separate — see
[`naming/shell.md`](naming/shell.md). The gate's `shell` step runs **shfmt**
(format) and **shellcheck** (analysis, floor `style`) over the repo's git scope,
so these are enforced, not advisory.

## Rules

- **Bash, explicitly.** Shebang `#!/usr/bin/env bash` — never `#!/bin/sh`.
  The scripts rely on bash; a POSIX shebang invites silent breakage.
- **`[[ ]]`, not `[ ]`.** Use `[[ ]]` for conditionals. It needs no quoting
  against word-splitting, supports `&&`/`||`, and avoids the classic
  `[ $x = y ]` failure on empty or spaced values.
- **Explicit `return`.** End every function with `return` — `return 0` on
  success — so the exit status is deliberate rather than whatever ran last.

## Suppressions

A suppression is a last resort, not a formatting choice. When a shellcheck
finding is genuinely a false positive or an unavoidable sourced-library side
effect, use the inline form with a category and a reason:

```bash
# shellcheck disable=<id> # <category>: <reason>
```

The categories in use are `deliberate` (the construct is the contract),
`false positive` (the tool misreads the syntax) and `sourced-library output`
(callers read the variable after sourcing). A bare `# shellcheck disable=SCxxxx`
without a reason, or a file-wide disable, is not an accepted remedy; the shell
step runs shellcheck/shfmt and review checks this convention.

## Enforcement

shellcheck gates at floor `style` (every finding fails) using the image's own
config; shfmt owns formatting, and `comply` rewrites in fix mode before
re-checking. Shellcheck runs in bounded contiguous chunks in parallel (the
pass concurrency) and merges findings in file-list order, so its findings match
a single-call run. File and function names follow the naming doctrine
([`naming/shell.md`](naming/shell.md)), enforced by the project's `.defined.json`
`naming` command.
