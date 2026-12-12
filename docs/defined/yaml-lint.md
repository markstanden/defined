---
Area: defined
Keywords: line-length, truthy, comments, indentation, key-duplicates, yamllint, YAML, workflow, GitHub Actions, prettier, document-start
Summary: Run `defined explain line-length` for the rule and its owner; this doc is the preferred way to fix the YAML or the travelling config rather than forking a local linter.
---

# yaml-lint: one travelling config, one formatter

> **Rule and owner:** run `defined explain line-length`, then
> `defined explain truthy`, `defined explain comments`,
> `defined explain indentation` and `defined explain key-duplicates` as they
> arise. This doc is the remedy, not the rule text.

## Facts

- The gate lints tracked `*.yml`/`*.yaml` with **yamllint** using its own config
  passed explicitly, so the rules travel with the image and never depend on the
  consumer's working directory.
- It runs with `-s`: **warnings are failures**. There is no yamllint autofix;
  YAML formatting is prettier's job (the `node` step).
- The contract is [`standards/yaml.md`](../../standards/yaml.md).
- The travelling config relaxes the defaults deliberately: `line-length` max
  120, `document-start` disabled, `truthy` allows `on` (GitHub Actions), and
  `comments` keeps one space from content to match prettier.

## The preferred move

Fix the YAML to the format, then let prettier own the layout:

- **`line-length`** — wrap the long scalar; a workflow line that exceeds 120 is
  usually a command that belongs in a script.
- **`truthy`** — quote a value that yamllint would read as a boolean, except the
  Actions `on:` key the config already allows.
- **`comments`** — one space between content and `#`.
- **`indentation`** — run prettier; it owns the layout.
- **`key-duplicates`** — remove the duplicate: two keys in one mapping is a real
  defect, not a style choice, and prettier will not choose for you.

If a rule genuinely does not fit this repo, the exemption belongs in the house
config with an oracle note, not a local `.yamllint` fork.

## Worked example

Illustrative:

```yaml
# before: a long line and a bare truthy value
run: this-is-a-very-long-command-that-keeps-going-and-going-past-the-limit-of-one-hundred-and-twenty-characters
enabled: yes

# after: the command moves to a script; the value is quoted
run: ./ci/run-check.sh
enabled: "yes"
```

## Not the fix

- A local `.yamllint` or a per-file disable comment that diverges from the
  travelling config.
- Reformatting by hand in a way prettier will undo on the next `comply`.
- Rewriting a long workflow line into a dense one-liner: the length is the
  symptom, the command's home is the design.

## Tested

- The config is baked in `runtime/config/yamllint.yml` and passed with `-s`; a
  warning is a failure locally and in CI.
- This doc's nudges resolve through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
