---
Area: defined
Keywords: legacyCodebase, staged migration, ratchet, grandfather, migration, from off to on, due date, stale migration, per-finding key
Summary: Run `defined explain legacyCodebase` for the rule and its owner; this doc is the preferred way to stage a stricter standard without weakening the ratchet.
---

# staged-migration: a ratchet raises, never lowers

> **Rule and owner:** run `defined explain legacyCodebase`. This doc is the
> remedy, not the rule text.

## Facts

- A migration names the rule, `from` and `to`, an owner, a ticket and a due date.
  It stages a **raise** to a stricter standard; it never points downward.
- The legacy set is derived from the base tree, so new code meets the target from
  day one. Pre-existing findings are grandfathered and counted on every run.
- For a shape rule the identity is the source line (`path:rule:<trimmed line>`,
  counted per key); an insertion above a finding is free, editing the finding's
  own line is the work.
- A past-due migration fails; a stale one (the working report met the target but
  the config still declares it) is a finding to remove from `.defined.json`.
- Removing a migration retires it in the working config; the notice says the
  base revision still carries it until merge.
- A working `.defined.json` entry the base-commit ratchet ignores is reported
  as a `config` notice — commit and push it, or run with
  `DEFINED_BASE_REF=HEAD` to ratchet against HEAD. A removed node check gets its
  own notice naming the check.
- The contract is
  [`standards/testing/mutation-friendly.md`](../../standards/testing/mutation-friendly.md)
  § Ratchets and staged migrations, and
  [`docs/decisions/migration-identity-by-source-line.md`](../decisions/migration-identity-by-source-line.md).

## The preferred move

Adopt the rule whole on a green base, then stage only the **known gap**:

1. Declare the migration with a real owner, ticket and due date.
2. Pay it down by design: refactor the shape, or fix the coverage cause.
3. Remove the migration when the gap reaches zero; do not leave a stale entry.

The migration is a temporary ledger, not an exemption. New files, new rules and
edited finding lines fail immediately, so the standard tightens as the ledger
shrinks.

## Worked example

Illustrative:

```jsonc
{
    "legacyCodebase": {
        "migrations": [
            {
                "rule": "house/no-boolean-flag",
                "from": "off",
                "to": "on",
                "owner": "mark",
                "ticket": "#200",
                "due": "2026-12-31",
            },
        ],
    },
}
```

## Not the fix

- Lowering a floor, raising a ceiling, or adding a branch-local weakening. The
  gate computes the strictest of the base and the working tree, and a branch
  weakening is ignored.
- A file-level exemption or a committed allow-list: a new finding in an old file
  would ride the exemption.
- A migration with no base finding left: it is stale and reported.

## Tested

- The per-finding identity landed with the 2026-12-10 shape rules; the purity
  findings were staged the same way in PR #182.
- This doc's nudge resolves through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
