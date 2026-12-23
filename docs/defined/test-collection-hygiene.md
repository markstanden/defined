---
Area: defined
Keywords: no-tests, hardcoded-host, plaintext-credential, unlabelled-secret-var, suppression-note, legacy-bru-present, collection hygiene, OpenCollection, secrets, why-note
Summary: Run `defined explain no-tests` for the rule and its owner; this doc is the preferred way to keep a test collection asserted, parameterised and honestly suppressed.
---

# test-collection-hygiene: assert it, parameterise it, never fake a note

> **Rule and owner:** run `defined explain no-tests`. This doc is the remedy, not
> the rule text.

## Facts

- These rules are bounded to test-collection hygiene — test files and
  OpenCollection requests/environments — not a repo-wide secrets sweep.
- Rules in this family: `defined explain no-tests`,
  `defined explain hardcoded-host`, `defined explain plaintext-credential`,
  `defined explain unlabelled-secret-var`,
  `defined explain suppression-note`.
- The contract is
  [`standards/testing/test-review.md`](../../standards/testing/test-review.md) §
  Defects and § Suppression.
- `legacy-bru-present` is a migration fact, not a broken test; it is a review
  lead, not a gate failure.

## The preferred move

- **Assert the response.** A request with no runtime assertion and no test script
  checks nothing. Add the status and the body field the contract owns.
- **Parameterise the host.** The environment name is data; a literal scheme and
  host is a hard-coded deployment. Read it from the collection variable.
- **Reference the secret, never the value.** A credential lives in a marked
  secret variable; a literal credential in an auth block is a leak, not a
  fixture.
- **Write a real why-note.** `// Why use <exact-rule-id> here: <how it is
  controlled or why it does not apply>`, in the contiguous comment block above
  the declaration. The id is case-sensitive; the reason must say something. A
  note naming a defect, an unknown id, or a vacuous reason (`legitimate`,
  `intentional`) suppresses nothing and is itself a finding.

## Worked example

Illustrative:

```yaml
# before: nothing checks the response, and the host is a deployment
http:
    method: GET
    url: https://staging.example.test/customers
```

```yaml
# after: the environment is data and the contract is asserted
http:
  method: GET
  url: {{baseUrl}}/customers
runtime:
  assertions:
    - expression: res.status
      operator: eq
      value: "200"
```

## Not the fix

- A suppression note over a defect. Defects cannot be suppressed; the attempt is
  `suppression-note`.
- Removing the request or the test file to clear the finding.
- Moving a literal credential into a different field: it is still plaintext.

## Tested

- The three secrets rules are bounded to test collections by the engine's
  fixtures; the note grammar and its stop-list are pinned by the suppression
  tests.
- This doc's nudges resolve through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
