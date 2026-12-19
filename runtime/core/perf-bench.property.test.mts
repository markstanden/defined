// Property laws for the benchmark statistics: the median of any non-empty
// number list lies within that list's bounds. Examples stay in
// perf-bench.test.mts.
// Run: node --test runtime/core/perf-bench.property.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { median } from "./perf-bench.mts";
import { PROPERTY_SEED } from "../lib/property-seed.mts";

type Median = (input: { values: readonly number[] }) => number | null;

/** The documented values domain: 1 to 20 integers between -1000 and 1000, plus explicit bounds. */
const valuesArbitrary = fc.oneof(
    fc.constant([-1000]),
    fc.constant([1000]),
    fc.constant([-1000, 1000]),
    fc.array(fc.integer({ min: -1000, max: 1000 }), {
        minLength: 1,
        maxLength: 20,
    }),
);

/** Whether the median lies between the list's minimum and maximum. */
function isWithinBounds({
    medianFn,
    values,
}: {
    medianFn: Median;
    values: readonly number[];
}): boolean {
    const value = medianFn({ values });
    return (
        value !== null &&
        value >= Math.min(...values) &&
        value <= Math.max(...values)
    );
}

/** A plausible mutant that offsets the median past the list bounds. */
const offsetMedian: Median = (input) => {
    const value = median(input);
    return value === null ? null : value + 1000;
};

/** One row of the canary matrix. */
interface MutationCase {
    readonly because: string;
    readonly expected: boolean;
    readonly judge: () => boolean;
}

const ZERO_VALUES = [0, 0, 0];

const MEDIAN_MUTATIONS: MutationCase[] = [
    {
        because: "control: the real median lies within its bounds",
        expected: true,
        judge: () => isWithinBounds({ medianFn: median, values: ZERO_VALUES }),
    },
    {
        because: "an offset median outside its bounds must be caught",
        expected: false,
        judge: () =>
            isWithinBounds({ medianFn: offsetMedian, values: ZERO_VALUES }),
    },
];

/**
 * For any non-empty list of numbers, the median lies between the list's
 * minimum and maximum.
 */
test("median_ForAnyNonEmptyList_liesBetweenMinAndMax", () => {
    // Act & Assert
    fc.assert(
        fc.property(valuesArbitrary, (values) =>
            isWithinBounds({ medianFn: median, values }),
        ),
        { seed: PROPERTY_SEED },
    );
});

test("valuesArbitrary_reachesTheDocumentedEdges", () => {
    // Act
    const samples = fc.sample(valuesArbitrary, {
        seed: PROPERTY_SEED,
        numRuns: 200,
    });

    // Assert
    assert.equal(
        samples.some((values) => values.length === 1 && values[0] === -1000),
        true,
        "the lower-bound singleton is generated",
    );
    assert.equal(
        samples.some((values) => values.length === 1 && values[0] === 1000),
        true,
        "the upper-bound singleton is generated",
    );
});

test("median_WhenTheImplementationIsMutated_IsFalsified", () => {
    // Act
    const failed = MEDIAN_MUTATIONS.filter(
        ({ expected, judge }) => judge() !== expected,
    ).map(({ because }) => because);

    // Assert
    assert.deepEqual(failed, []);
});
