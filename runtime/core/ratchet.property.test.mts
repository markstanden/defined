// Property law for structural config equality: `configValuesEqual` matches
// `node:util isDeepStrictEqual` over config-shaped values. Examples stay in
// ratchet.test.mts.
// Run: node --test runtime/core/ratchet.property.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import fc from "fast-check";

import { PROPERTY_SEED } from "../lib/property-seed.mts";
import { configValuesEqual } from "./ratchet.mts";

/**
 * The documented config-value domain: primitives, arrays and plain records,
 * nested a few levels deep. Includes the Object.is boundaries (-0, NaN) and
 * explicit absent values (null, undefined).
 */
const configValueArbitrary: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
    value: fc.oneof(
        { depthSize: "small" },
        fc.boolean(),
        fc.string({ maxLength: 8 }),
        fc.integer({ min: -1000, max: 1000 }),
        fc.constantFrom(0, -0, NaN, null, undefined),
        fc.array(tie("value"), { maxLength: 3 }),
        fc
            .dictionary(fc.string({ maxLength: 6 }), tie("value"), {
                maxKeys: 3,
            })
            .map((record) => ({ ...record })),
    ),
})).value;

/** Pairs from the domain: unrelated values, clones and identical references. */
const configValuePairArbitrary = fc.oneof(
    fc
        .tuple(configValueArbitrary, configValueArbitrary)
        .map(([left, right]) => ({
            left,
            right,
        })),
    configValueArbitrary.map((value) => ({
        left: value,
        right: structuredClone(value),
    })),
);

type Equality = (left: unknown, right: unknown) => boolean;

/**
 * Whether `equals` returns the same verdict as `node:util isDeepStrictEqual`
 * for the pair.
 */
function isAgreeingWithOracle({
    equals,
    left,
    right,
}: {
    equals: Equality;
    left: unknown;
    right: unknown;
}): boolean {
    return equals(left, right) === isDeepStrictEqual(left, right);
}

/**
 * For any two config values, `configValuesEqual` returns the same verdict as
 * `node:util isDeepStrictEqual`.
 */
test("configValuesEqual_ForAnyPairOfConfigValues_MatchesIsDeepStrictEqual", () => {
    // Act & Assert
    fc.assert(
        fc.property(configValuePairArbitrary, ({ left, right }) =>
            isAgreeingWithOracle({
                equals: configValuesEqual,
                left,
                right,
            }),
        ),
        { seed: PROPERTY_SEED },
    );
});

test("configValueArbitrary_reachesTheDocumentedBoundaries", () => {
    // Act
    const samples = fc.sample(configValueArbitrary, {
        seed: PROPERTY_SEED,
        numRuns: 300,
    });

    // Assert
    assert.equal(
        samples.some((value) => Object.is(value, -0)),
        true,
        "negative zero is reachable",
    );
    assert.equal(
        samples.some((value) => Number.isNaN(value)),
        true,
        "NaN is reachable",
    );
    assert.equal(
        samples.some((value) => value === null),
        true,
        "null is reachable",
    );
    assert.equal(
        samples.some((value) => value === undefined),
        true,
        "undefined is reachable",
    );
    assert.equal(
        samples.some((value) => Array.isArray(value) && value.length === 0),
        true,
        "an empty array is reachable",
    );
    assert.equal(
        samples.some(
            (value) => isRecord(value) && Object.keys(value).length === 0,
        ),
        true,
        "an empty record is reachable",
    );
});

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One row of the canary matrix: a judgement and the verdict it must return. */
interface MutationCase {
    readonly because: string;
    readonly expected: boolean;
    readonly judge: () => boolean;
}

/** SameValueZero: treats 0 and -0 as equal, unlike Object.is. */
const sameValueZero: Equality = (left, right) =>
    Object.is(left, right) || left === right;

/** Ignores array element order: equal when lengths match. */
const arrayLengthOnly: Equality = (left, right) =>
    Array.isArray(left) && Array.isArray(right)
        ? left.length === right.length
        : configValuesEqual(left, right);

/** Requires record keys in the same insertion order. */
const keyOrderSensitive: Equality = (left, right) =>
    isRecord(left) &&
    isRecord(right) &&
    isDeepStrictEqual(Object.keys(left), Object.keys(right)) &&
    configValuesEqual(left, right);

/** Compares record values by reference instead of recursively. */
const shallowRecords: Equality = (left, right) =>
    isRecord(left) &&
    isRecord(right) &&
    Object.keys(left).length === Object.keys(right).length &&
    Object.keys(left).every(
        (key) => Object.hasOwn(right, key) && left[key] === right[key],
    );

const MUTATIONS: MutationCase[] = [
    {
        because: "control: the real comparator agrees with the oracle",
        expected: true,
        judge: () =>
            isAgreeingWithOracle({
                equals: configValuesEqual,
                left: { a: [1, { b: 2 }] },
                right: { a: [1, { b: 2 }] },
            }),
    },
    {
        because:
            "same-value-zero equates 0 and -0, so the primitive clause must reject it",
        expected: false,
        judge: () =>
            isAgreeingWithOracle({ equals: sameValueZero, left: 0, right: -0 }),
    },
    {
        because:
            "length-only array comparison ignores order, so the array clause must reject it",
        expected: false,
        judge: () =>
            isAgreeingWithOracle({
                equals: arrayLengthOnly,
                left: [1, 2],
                right: [2, 1],
            }),
    },
    {
        because:
            "insertion-order key comparison rejects reordered records, so the record clause must reject it",
        expected: false,
        judge: () =>
            isAgreeingWithOracle({
                equals: keyOrderSensitive,
                left: { a: 1, b: 2 },
                right: { b: 2, a: 1 },
            }),
    },
    {
        because:
            "shallow record comparison misses nested records, so the recursion clause must reject it",
        expected: false,
        judge: () =>
            isAgreeingWithOracle({
                equals: shallowRecords,
                left: { a: { b: 1 } },
                right: { a: { b: 1 } },
            }),
    },
];

test("configValuesEqual_WhenTheImplementationIsMutated_IsFalsified", () => {
    // Act
    const failed = MUTATIONS.filter(
        ({ expected, judge }) => judge() !== expected,
    ).map(({ because }) => because);

    // Assert
    assert.deepEqual(failed, []);
});
