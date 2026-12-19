---
Area: defined
Keywords: complexity, house/cognitive-complexity, cyclomatic, cognitive complexity, extraction, decision, grammar, named predicate, mutation survivor
Summary: Run `defined explain complexity` for the rule and its owner; this doc is the preferred way to extract by decision or grammar rather than splitting by line count.
---

# complexity: extract by decision, not by line count

> **Rule and owner:** run `defined explain complexity`, then
> `defined explain house/cognitive-complexity`. This doc is the remedy, not the
> rule text.

## Facts

- `complexity` caps cyclomatic complexity at 10; `house/cognitive-complexity`
  scores nesting with the Campbell metric at 10, five below Sonar's threshold.
- The two metrics diverge: a wide, shallow function and a narrow, deep one are
  different defects, and one function may trip both.
- The contract is [`standards/node-eslint.md`](../../standards/node-eslint.md) §
  The complexity floors.
- Real occurrence: every unit in `defined` was brought under the cognitive floor
  in the same change that adopted it.

## The preferred move

Extract by **decision or grammar**, never by line count. A named predicate
(`isEligible`), a table of cases, or one parse module gives the decision a home
that a test can assert directly. Moving the same condition into a helper changes
the metric, not the mutant set; pair the extraction with a canary that fails when
the extracted rule is inverted.

The shape is functional core, imperative shell: decisions in pure functions,
the shell parses, performs effects and prints. A function that mixes decisions,
data, messages and wiring has several reasons to change and no single test
shape that pins them. Extract branch-heavy ternaries and note-building
decisions into named helpers too: each named decision lowers the score without
changing the metric or threshold.

## Worked example

Illustrative:

<!-- before: house/cognitive-complexity -->

```ts
// before: nested decisions in one unit
function price(order: Order): number {
    if (order.items.length > 0) {
        if (order.coupon) {
            if (order.coupon.valid) {
                if (order.coupon.stackable) {
                    if (order.coupon.discount) {
                        return order.total * 0.9;
                    }
                }
            }
        }
    }
    return order.total;
}

price(order);
```

<!-- after: house/cognitive-complexity -->

```ts
// after: the decision has a name and a boundary
function discountApplies(order: Order): boolean {
    return order.items.length > 0 && order.coupon?.valid === true;
}

function price(order: Order): number {
    return discountApplies(order) ? order.total * 0.9 : order.total;
}

price(order);
```

## Not the fix

- Splitting a function at an arbitrary line: the predictors are unchanged, so the
  survivors move rather than disappear.
- Raising `complexityMax` or `cognitiveComplexityMax` to clear a finding. The
  setting is a per-repo calibration, not a branch decision; a pre-existing
  finding is staged by a dated `legacyCodebase` migration.
- A `// eslint-disable` or a file pattern that excludes the unit.

## Tested

- The cognitive rule is pinned by the published worked examples plus the
  construct corpus in `runtime/core/cognitive-corpus.mts`, and by
  `runtime/cognitive-fixture.test.mts`.
- This doc's nudges resolve through
  [`runtime/lib/explain-docs.test.mts`](../../runtime/lib/explain-docs.test.mts).
