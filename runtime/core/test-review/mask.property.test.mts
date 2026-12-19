// Property test for core/test-review/mask.mts: masking preserves offsets.
// Run: node --test runtime/core/test-review/mask.property.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { PROPERTY_SEED } from "../../lib/property-seed.mts";
import { maskTestSource } from "./mask.mts";

/**
 * Whether masking kept the source's offsets: the masked text has the same
 * length, and a newline sits at the same index in both.
 */
function hasAlignedOffsets({
    original,
    masked,
}: {
    original: string;
    masked: string;
}): boolean {
    if (masked.length !== original.length) {
        return false;
    }
    for (let index = 0; index < original.length; index += 1) {
        if ((masked[index] === "\n") !== (original[index] === "\n")) {
            return false;
        }
    }
    return true;
}

/**
 * The documented masking domain: empty input, arbitrary text, and the
 * constructs the module names — strings, comments, regexes and templates.
 */
const sourceArbitrary = fc.oneof(
    fc.constant(""),
    fc.string({ maxLength: 80 }),
    fc.constant('const a = "x";\n// note\nconst re = /a[/]b/;\n'),
);

/**
 * The documented offset law: masking keeps the source's length and every
 * newline at its original index.
 */
test("maskTestSource_ForAnySource_PreservesOffsets", () => {
    // Act & Assert
    fc.assert(
        fc.property(sourceArbitrary, (original) => {
            // Act
            const masked = maskTestSource(original);

            // Assert
            return hasAlignedOffsets({ original, masked });
        }),
        { seed: PROPERTY_SEED },
    );
});

test("sourceArbitrary_reachesTheDocumentedConstructs", () => {
    // Act
    const samples = fc.sample(sourceArbitrary, {
        seed: PROPERTY_SEED,
        numRuns: 200,
    });

    // Assert
    assert.equal(samples.includes(""), true, "the empty source is reached");
    assert.equal(
        samples.some((sample) => sample.includes("\n")),
        true,
        "a newline is reached",
    );
    assert.equal(
        samples.some((sample) => sample.includes('"')),
        true,
        "a quote is reached",
    );
});

/** One row of the canary matrix: a judgement and the verdict it must return. */
interface MutationCase {
    readonly because: string;
    readonly expected: boolean;
    readonly judge: () => boolean;
}

const CANARY_SOURCE = 'const a = "x";\n// note\nconst b = 2;\n';

const MUTATIONS: MutationCase[] = [
    {
        because: "control: the real mask preserves every offset",
        expected: true,
        judge: () =>
            hasAlignedOffsets({
                original: CANARY_SOURCE,
                masked: maskTestSource(CANARY_SOURCE),
            }),
    },
    {
        because:
            "trimEnd drops the trailing newline, so the length clause must reject it",
        expected: false,
        judge: () =>
            hasAlignedOffsets({
                original: CANARY_SOURCE,
                masked: maskTestSource(CANARY_SOURCE).trimEnd(),
            }),
    },
    {
        because:
            "a newline replaced by a space moves the line, so the newline clause must reject it",
        expected: false,
        judge: () =>
            hasAlignedOffsets({
                original: CANARY_SOURCE,
                masked: maskTestSource(CANARY_SOURCE).replace(/\n/gu, " "),
            }),
    },
    {
        because:
            "slice(1) drops the first character, so the length clause must reject it",
        expected: false,
        judge: () =>
            hasAlignedOffsets({
                original: CANARY_SOURCE,
                masked: maskTestSource(CANARY_SOURCE).slice(1),
            }),
    },
];

test("maskTestSource_WhenTheImplementationIsMutated_IsFalsified", () => {
    // Act
    const failed = MUTATIONS.filter(
        ({ expected, judge }) => judge() !== expected,
    ).map(({ because }) => because);

    // Assert
    assert.deepEqual(failed, []);
});
