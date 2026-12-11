// Property laws for the cache module: identity is order-independent, and the
// canary proves the clause can fail. Examples stay in cache.test.mts.

import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { PROPERTY_SEED } from "./property-seed.mts";
import { identityHash } from "./cache-metrics.mts";

/** Hashes a parts record; the law and canary inject the real or a mutant. */
type HashParts = (parts: Record<string, string>) => string;

/** Whether the hash ignores the order the parts were inserted. */
function isOrderIndependent({
    hash,
    parts,
}: {
    hash: HashParts;
    parts: Record<string, string>;
}): boolean {
    const reversed = Object.fromEntries(Object.entries(parts).reverse());
    return hash(parts) === hash(reversed);
}

const hashParts: HashParts = (parts) => identityHash({ parts });

/** One row of the canary matrix. */
interface MutationCase {
    readonly because: string;
    readonly expected: boolean;
    readonly judge: () => boolean;
}

const ORDERED_PARTS = { tool: "1", config: "x", ignore: "y" };

/** A mutant that hashes insertion order instead of sorting. */
const insertionOrderHash: HashParts = (parts) =>
    Object.entries(parts)
        .map(([key, value]) => `${key}=${value}`)
        .join("&");

const IDENTITY_MUTATIONS: MutationCase[] = [
    {
        because: "control: the real hash ignores insertion order",
        expected: true,
        judge: () =>
            isOrderIndependent({ hash: hashParts, parts: ORDERED_PARTS }),
    },
    {
        because: "a hash that joins insertion order must be caught",
        expected: false,
        judge: () =>
            isOrderIndependent({
                hash: insertionOrderHash,
                parts: ORDERED_PARTS,
            }),
    },
];

/** The documented parts domain: the six keys, optional, values up to 12 characters. */
const partsArbitrary = fc.dictionary(
    fc.constantFrom("tool", "config", "ignore", "env", "plugin", "engine"),
    fc.string({ maxLength: 12 }),
    { minKeys: 0, maxKeys: 6 },
);

/** For any dictionary of the six documented part keys, insertion order never changes the digest. */
test("identityHash ignores the order its parts were inserted", () => {
    // Act & Assert
    fc.assert(
        fc.property(partsArbitrary, (record) => {
            // Act
            const sameDigest = isOrderIndependent({
                hash: hashParts,
                parts: record,
            });

            // Assert
            return sameDigest;
        }),
        { seed: PROPERTY_SEED },
    );
});

test("partsArbitrary_reachesTheDocumentedEdges", () => {
    // Act
    const samples = fc.sample(partsArbitrary, {
        seed: PROPERTY_SEED,
        numRuns: 200,
    });

    // Assert
    const keys = [
        ...new Set(samples.flatMap((record) => Object.keys(record))),
    ].sort();
    assert.deepEqual(keys, [
        "config",
        "engine",
        "env",
        "ignore",
        "plugin",
        "tool",
    ]);
    assert.equal(
        samples.some((record) => Object.keys(record).length === 0),
        true,
        "the empty parts record is reached",
    );
});

test("identityHash_WhenTheImplementationIsMutated_IsFalsified", () => {
    // Act
    const failed = IDENTITY_MUTATIONS.filter(
        ({ expected, judge }) => judge() !== expected,
    ).map(({ because }) => because);

    // Assert
    assert.deepEqual(failed, []);
});
