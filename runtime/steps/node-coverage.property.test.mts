// Property laws for the coverage minimums: the pass verdict is the exact
// integer ratio and a failing message never reads at or above its minimum.
// The named counter examples stay in node-coverage.test.mts.

import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { PROPERTY_SEED } from "../lib/property-seed.mts";
import { checkMinimums } from "./node-coverage.mts";
import type { LcovSummary } from "./node-coverage.mts";

/** The lcov summary for a line-counter pair; other metrics stay zero. */
function summaryOf({
    found,
    hit,
}: {
    found: number;
    hit: number;
}): LcovSummary {
    return {
        linesFound: found,
        linesHit: hit,
        branchesFound: 0,
        branchesHit: 0,
        functionsFound: 0,
        functionsHit: 0,
    };
}

/** Whether a check's pass verdict agrees with the exact integer ratio. */
function hasExactRatioVerdict({
    check,
    summary,
    minimum,
}: {
    check: typeof checkMinimums;
    summary: LcovSummary;
    minimum: number;
}): boolean {
    const result = check({ summary, minimums: { line: minimum } });
    return (
        result.pass === summary.linesHit * 100 >= minimum * summary.linesFound
    );
}

/** Whether a failing message always reads below the minimum it failed. */
function hasFailureMessageBelowMinimum({
    result,
    minimum,
}: {
    result: ReturnType<typeof checkMinimums>;
    minimum: number;
}): boolean {
    if (result.pass !== false) {
        return false;
    }
    const shown = Number(
        /^line: ([\d.]+)%/u.exec(result.failures[0] ?? "")?.[1],
    );
    return shown < minimum;
}

/** The round coverage totals the contract admits. */
const ROUND_DENOMINATORS = [100, 200, 400, 500, 1000, 2000];

/** The boundary minimums are weighted to the two ends, so a sample must reach them. */
const boundaryMinimum = fc.oneof(
    fc.constant(0),
    fc.constant(100),
    fc.integer({ min: 1, max: 99 }),
);
/** The documented boundary domain: 0, 100 and an interior minimum, crossed with the round coverage totals, so `hit` lands exactly on the threshold. */
const boundaryCounters = boundaryMinimum.chain((minimum) =>
    fc.constantFrom(...ROUND_DENOMINATORS).map((found) => ({
        found,
        minimum,
        hit: (minimum * found) / 100,
    })),
);

/** The failing minimums are weighted to the two ends, so a sample must reach them. */
const failingMinimum = fc.oneof(
    fc.constant(1),
    fc.constant(100),
    fc.integer({ min: 2, max: 99 }),
);
/** The documented failing domain: 1, 100 and an interior minimum, crossed with the round coverage totals, with `hit` one below the threshold. */
const failingCounters = failingMinimum.chain((minimum) =>
    fc.constantFrom(...ROUND_DENOMINATORS).map((found) => ({
        found,
        minimum,
        hit: Math.max(0, Math.floor((minimum * found) / 100) - 1),
    })),
);

/** For any integer counter exactly on a documented threshold, the verdict agrees with the exact ratio. */
test("checkMinimums_ForAnyBoundary_AgreesWithTheExactRatio", () => {
    // Contract: a metric passes iff hit/found >= minimum/100. With integer
    // counters and minimums the exact form is hit*100 >= minimum*found; the
    // float form (hit/found)*100 >= minimum can round below the boundary.
    // Coverage totals are round (lines and branches are counted in hundreds),
    // so the generator puts hit exactly on the documented threshold — the
    // boundary is where the contract decides, and where a borrowed float
    // comparison drifts. It must stay an integer counter: the contract rejects
    // fractional counts as malformed before any comparison.
    // Act & Assert
    fc.assert(
        fc.property(boundaryCounters, ({ found, hit, minimum }) => {
            // Act
            const exact = hasExactRatioVerdict({
                check: checkMinimums,
                summary: summaryOf({ found, hit }),
                minimum,
            });

            // Assert
            return exact;
        }),
        { seed: PROPERTY_SEED, numRuns: 500 },
    );
});

/** A failing minimum never displays a percentage at or above that minimum. */
test("checkMinimums_WhenTheFailureMessageIsShown_NeverDisplaysTheMinimum", () => {
    // Contract: the message must not contradict the verdict. The displayed
    // percentage is floored, so a failing case always reads below its minimum,
    // however small the exact shortfall.
    // Act & Assert
    fc.assert(
        fc.property(failingCounters, ({ found, hit, minimum }) => {
            // Act
            const result = checkMinimums({
                summary: summaryOf({ found, hit }),
                minimums: { line: minimum },
            });

            // Assert
            return hasFailureMessageBelowMinimum({ result, minimum });
        }),
        { seed: PROPERTY_SEED },
    );
});

test("boundaryCounters_reachesTheDocumentedEdges", () => {
    // Act
    const samples = fc.sample(boundaryCounters, {
        seed: PROPERTY_SEED,
        numRuns: 300,
    });

    // Assert
    const minimums = new Set(samples.map(({ minimum }) => minimum));
    assert.equal(minimums.has(0), true, "the zero minimum is reached");
    assert.equal(minimums.has(100), true, "the maximum minimum is reached");
    const denominators = new Set(samples.map(({ found }) => found));
    assert.equal(
        denominators.size,
        ROUND_DENOMINATORS.length,
        "every round denominator is reached",
    );
});

test("failingCounters_reachesTheDocumentedEdges", () => {
    // Act
    const samples = fc.sample(failingCounters, {
        seed: PROPERTY_SEED,
        numRuns: 300,
    });

    // Assert
    const minimums = new Set(samples.map(({ minimum }) => minimum));
    assert.equal(
        minimums.has(1),
        true,
        "the smallest failing minimum is reached",
    );
    assert.equal(minimums.has(100), true, "the maximum minimum is reached");
    const denominators = new Set(samples.map(({ found }) => found));
    assert.equal(
        denominators.size,
        ROUND_DENOMINATORS.length,
        "every round denominator is reached",
    );
});

/** One row of the canary matrix. */
interface MutationCase {
    readonly because: string;
    readonly expected: boolean;
    readonly judge: () => boolean;
}

/** A mutant that always reports pass: the ratio clause must reject it. */
const alwaysPassCheck: typeof checkMinimums = (input) => ({
    ...checkMinimums(input),
    pass: true,
});

const FAILING_RESULT = checkMinimums({
    summary: summaryOf({ found: 1000, hit: 980 }),
    minimums: { line: 99 },
});

const MINIMUM_IN_MESSAGE = {
    ...FAILING_RESULT,
    pass: false,
    failures: ["line: 99.0% (990/1000) < 99% minimum"],
};

const MINIMUM_MUTATIONS: MutationCase[] = [
    {
        because: "control: the real check agrees with the exact ratio",
        expected: true,
        judge: () =>
            hasExactRatioVerdict({
                check: checkMinimums,
                summary: summaryOf({ found: 1000, hit: 990 }),
                minimum: 99,
            }),
    },
    {
        because: "a check that always passes must be caught",
        expected: false,
        judge: () =>
            hasExactRatioVerdict({
                check: alwaysPassCheck,
                summary: summaryOf({ found: 1000, hit: 980 }),
                minimum: 99,
            }),
    },
    {
        because: "control: the real message reads below the minimum",
        expected: true,
        judge: () =>
            hasFailureMessageBelowMinimum({
                result: FAILING_RESULT,
                minimum: 99,
            }),
    },
    {
        because: "a message that displays the minimum must be caught",
        expected: false,
        judge: () =>
            hasFailureMessageBelowMinimum({
                result: MINIMUM_IN_MESSAGE,
                minimum: 99,
            }),
    },
];

test("checkMinimums_WhenTheImplementationIsMutated_IsFalsified", () => {
    // Act
    const failed = MINIMUM_MUTATIONS.filter(
        ({ expected, judge }) => judge() !== expected,
    ).map(({ because }) => because);

    // Assert
    assert.deepEqual(failed, []);
});
