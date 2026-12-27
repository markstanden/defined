---
Area: defined
Keywords: SC2086, SC2046, SC2164, shellcheck, shell, quoting, word splitting, arrays, bash, shfmt, explicit return
Summary: Run `defined explain SC2086` for the rule and its owner; this doc is the preferred way to write shell that is correct by construction rather than disabling the finding.
---

# shellcheck: quote the expansion, not the finding

> **Rule and owner:** run `defined explain SC2086`, then
> `defined explain SC2046` and `defined explain SC2164` as they arise. This doc
> is the remedy, not the rule text.

## Facts

- The `shell` step runs **shfmt** (format) and **shellcheck** (analysis, floor
  `style`) over the repo's git scope; every finding fails.
- The house rules are bash explicitly (`#!/usr/bin/env bash`), `[[ ]]` over
  `[ ]`, and an explicit `return` at the end of every function.
- The contract is [`standards/shell.md`](../../standards/shell.md); naming is
  [`standards/naming/shell.md`](../../standards/naming/shell.md).
- An inline suppression uses the form
  `# shellcheck disable=<id> # <category>: <reason>`, with the category
  `deliberate`, `false positive` or `sourced-library output`; a bare or
  file-wide disable is not an accepted remedy.

## The preferred move

Make the intent explicit so the expansion cannot split or glob:

- **`SC2086`** — quote it: `"$path"`, not `$path`.
- **`SC2046`** — quote the substitution: `"$(command)"`; if it is a list, use an
  array, not word splitting.
- **`SC2164`** — fail the `cd` explicitly: `cd "$dir" || return 1` inside a
  function (the house rule ends every function with `return`), or `|| exit 1`
  only at script top level. A bare `cd` continues in the wrong directory.
- Prefer `[[ ]]`; it needs no quoting against word splitting and supports
  `&&`/`||`.
- End every function with `return` (`return 0` on success), so the exit status is
  deliberate.

When an expansion is intentionally a list, build an array and expand `"${arr[@]}"`.
That states the contract; a disable comment does not.

## Worked example

Illustrative:

```bash
# before: the path splits, and cd failure is ignored
for f in $files; do
    cd $dir
    cp $f $dest
done

# after: arrays and explicit failure inside a function
copy_files() {
    local f
    for f in "${files[@]}"; do
        cd "$dir" || return 1
        cp "$f" "$dest"
    done
    return 0
}
```

## Not the fix

- `# shellcheck disable=SC2086` without a reason, or a file-wide disable.
- `eval` to hide the expansion.
- Relying on `set -u` alone: it does not stop word splitting.

## Tested

- The shell step is pinned by the image's shellcheck config and shfmt; the floor
  is `style`, so a finding is a failure, not a warning.
- This doc's nudges resolve through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
