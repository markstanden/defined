---
Area: decisions
Keywords: test-hygiene, review tier, one gate, why-note, suppression, scan --files, ratchet, rule catalogue, sweep
Summary: The test-hygiene review tier is removed: every rule runs on `verify`, `comply` and `scan` alike, defects have no escape, and a legitimate shape carries a why-note. A new rule ships with the one-time sweep of the corpus instead of accumulating behind a pass CI never runs.
---

# Decision — one gate: the test-hygiene review tier is removed

## Facts

- The tier existed from #128 (2026-11-24) to this change. `verify`/`comply`
  ran 13 always-on defects; `scan --files` additionally ran 19 review rules and
  `suppression-note`. No gate run ever saw the 19.
- Measured at HEAD before removal, through the engine on every adopted repo:
  1,573 hidden findings and 0 gate findings.

    | repo                           | hidden findings |
    | ------------------------------ | --------------- |
    | the dotfiles consumer          | 0 (swept)       |
    | this repo                      | 138             |
    | a TypeScript OpenCode plugin   | 875             |
    | a TypeScript container harness | 391             |
    | an Astro site                  | 100             |
    | another consumer               | 46              |
    | a TypeScript server            | 23              |

- The removal is now in: `DEFECT_RULES` (the 13 plus `suppression-note`, no
  escape), `SUPPRESSIBLE_RULES` (the other 19, why-note escape), and
  `INTENT_LEAD_RULES` (the 9 Bucket C leads, never emitted). All three are
  exact-case catalogues in `runtime/lib/test-review/rules.mts`.
- `reviewTestSources` lost its `{ review }` option and always runs the full
  set; `runTestHygieneStep` lost `reviewFiles`, because `checkFiles` already
  carries the `scan --files` selection. `--files` remains a content scope and
  nothing else.
- `suppression-note` moved from suppressible to defect: a note that names a
  defect, an unknown id or a vacuous reason is itself a finding on every
  surface.
- Doctrine rewritten in `standards/testing/test-review.md`: one gate, defects
  versus why-note rules, and "Adding a rule" replaces the ratchet. README,
  `unit-testing.md`, `node-testing.md` and `property-testing.md` follow it.

## Inferred

- The tier's real product was a permanently green gate over an unmeasured
  corpus. Rules that only a pass nobody runs can see accumulate until a bulk
  refactor pays for all of them at once — the opposite of paying at creation.
- The two-tier split also broke the policy that a flag changes presentation,
  not scope: `--files` silently changed the rule set, so the same file could
  pass `verify` and fail a review of the identical content.
- A judgement call still belongs out of the gate. That is what
  `INTENT_LEAD_RULES` is for: never emitted, never gated, note-catalogue only.
  The suppressible rules are decidable shapes with a recorded legitimate form,
  not judgements.

## Tested

- `node --test`: 977 pass, 0 fail, including the fixture e2e.
- Engine tests: every determinism rule is reported with no review flag; a
  defect's suppression attempt reports at the note's line; the property seed,
  canary, misplaced and arbitrary rules are reported on every surface.
- Step tests: a tracked-scope pass reports the same lead as a named-file pass;
  a statement-free body is not a structure finding.
- Whole repo through the engine: 0 findings in 122 files after the sweep
  (138 fixed, mostly phase labels and the gate's own pinned fast-check seeds
  removed).
- The unpinned property tests ran five consecutive times, 0 failures.

## Open questions

- Consumer sweep pending, one per pin bump: the TypeScript OpenCode plugin
  (875), the TypeScript container harness (391), the Astro site (100), another
  consumer (46), the TypeScript server (23). The dotfiles consumer is
  already clean.
- The consumer skills still describe `scan --files` as "the review pass"; the
  commands keep working (same rule set, narrower scope), but their wording is
  the consumer layer's change, not the gate's.
