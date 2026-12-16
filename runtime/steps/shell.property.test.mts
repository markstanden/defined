// Property laws for splitShellcheckChunks: every script appears exactly once,
// in input order, across at most the requested number of non-empty chunks.
// Examples stay in shell.test.mts.

import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { PROPERTY_SEED } from "../lib/property-seed.mts";
import { splitShellcheckChunks } from "./shell.mts";

/** The documented script domain: up to 20 repo-relative script paths. */
const scriptsArbitrary = fc.array(
    fc.constantFrom("a.sh", "b.sh", "deep/c.sh", "nested/d.sh"),
    { maxLength: 20 },
);

/** The documented chunk-bound domain: any integer, clamped by the splitter. */
const chunksArbitrary = fc.integer({ min: -2, max: 20 });

type Splitter = (input: { scripts: string[]; chunks: number }) => string[][];

/** Whether `split` preserves input order and covers every script once. */
function isCoveragePreserved({
    split,
    scripts,
    bound,
}: {
    split: Splitter;
    scripts: string[];
    bound: number;
}): boolean {
    const chunks = split({ scripts, chunks: bound });
    const flat = chunks.flat();
    const laneLimit = Math.max(1, Math.min(scripts.length, bound));
    return (
        chunks.every((chunk) => chunk.length > 0) &&
        flat.length === scripts.length &&
        flat.every((script, index) => script === scripts[index]) &&
        (scripts.length === 0 || chunks.length <= laneLimit)
    );
}

/** A plausible mutant that reverses the chunk order. */
const reversingSplitter: Splitter = (input) =>
    splitShellcheckChunks(input).slice().reverse();

/** One row of the canary matrix. */
interface MutationCase {
    readonly because: string;
    readonly expected: boolean;
    readonly judge: () => boolean;
}

const CANARY_CASE = {
    scripts: ["a.sh", "b.sh", "c.sh"],
    bound: 2,
};

const SPLIT_MUTATIONS: MutationCase[] = [
    {
        because: "control: the real splitter preserves order and coverage",
        expected: true,
        judge: () =>
            isCoveragePreserved({
                split: splitShellcheckChunks,
                ...CANARY_CASE,
            }),
    },
    {
        because: "a splitter that reverses chunk order must be caught",
        expected: false,
        judge: () =>
            isCoveragePreserved({
                split: reversingSplitter,
                ...CANARY_CASE,
            }),
    },
];

/**
 * For any script list and chunk bound, splitting preserves every script once in
 * input order within non-empty chunks and never exceeds the clamped bound.
 */
test("splitShellcheckChunks_ForAnyInput_PreservesOrderAndCoverage", () => {
    // Act & Assert
    fc.assert(
        fc.property(scriptsArbitrary, chunksArbitrary, (scripts, bound) =>
            isCoveragePreserved({
                split: splitShellcheckChunks,
                scripts,
                bound,
            }),
        ),
        { seed: PROPERTY_SEED },
    );
});

test("scriptsArbitrary_reachesEmptyAndRepeatedPaths", () => {
    // Act
    const samples = fc.sample(scriptsArbitrary, {
        seed: PROPERTY_SEED,
        numRuns: 200,
    });

    // Assert
    assert.equal(
        samples.some((scripts) => scripts.length === 0),
        true,
        "the empty list is generated",
    );
    assert.equal(
        samples.some(
            (scripts) =>
                scripts.length > 1 && new Set(scripts).size < scripts.length,
        ),
        true,
        "repeated paths are generated",
    );
});

test("splitShellcheckChunks_WhenTheImplementationIsMutated_IsFalsified", () => {
    // Act
    const failed = SPLIT_MUTATIONS.filter(
        ({ expected, judge }) => judge() !== expected,
    ).map(({ because }) => because);

    // Assert
    assert.deepEqual(failed, []);
});
