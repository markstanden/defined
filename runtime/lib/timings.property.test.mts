// Property laws for the timing channel grammar: writer output round-trips
// through the parser. Examples stay in timings.test.mts.
// Run: node --test runtime/lib/timings.property.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";

import { reportCacheMetric } from "./cache-metrics.mts";
import { PROPERTY_SEED } from "./property-seed.mts";
import {
    createTimings,
    parseTimingLines,
    type ParsedTimingLine,
} from "./timings.mts";

type Parser = (input: { text: string }) => ParsedTimingLine[];

interface RoundTripCase {
    readonly label: string;
    readonly ms: number;
    readonly step: string;
    readonly hits: number;
    readonly misses: number;
}

/** The documented label domain: 1 to 4 gate-like words joined by space or slash. */
const labelArbitrary = fc
    .array(
        fc.constantFrom(
            "fix",
            "no-fix",
            "node",
            "eslint",
            "pass",
            "total",
            "step-1",
        ),
        { minLength: 1, maxLength: 4 },
    )
    .chain((parts) =>
        fc
            .constantFrom(" ", "/", " / ")
            .map((separator) => parts.join(separator)),
    );

/** The documented count domain: non-negative whole milliseconds and hit/miss counts. */
const countArbitrary = fc.integer({ min: 0, max: 10_000_000 });

/** The documented cache step domain: gate step ids. */
const stepArbitrary = fc.constantFrom("node", "eslint", "custom-step");

/** Whether the parser recovers every value the writers emitted. */
function isRoundTrip({
    parse,
    label,
    ms,
    step,
    hits,
    misses,
}: RoundTripCase & { readonly parse: Parser }): boolean {
    const lines: string[] = [];
    createTimings({ sink: (line) => lines.push(line) }).record(label, ms);
    reportCacheMetric({
        notify: (line) => lines.push(line),
        step,
        cache: { hits, misses },
    });
    const parsed = parse({ text: lines.join("\n") });
    const first = parsed[0];
    const second = parsed[1];
    return (
        parsed.length === 2 &&
        first?.kind === "timing" &&
        first.label === label &&
        first.ms === ms &&
        second?.kind === "cache" &&
        second.step === step &&
        second.hits === hits &&
        second.misses === misses
    );
}

/** A plausible mutant that splits a spaced timing label on whitespace. */
const spaceSplitParser: Parser = ({ text }) =>
    text.split("\n").flatMap((line) => {
        const parts = line.split(" ");
        if (parts[0] !== "defined:" || parts[1] !== "timing") {
            return [];
        }
        return [
            {
                kind: "timing" as const,
                label: parts[2]!,
                ms: Number(parts[3]!.replace(/ms$/u, "")),
            },
        ];
    });

/** One row of the canary matrix. */
interface MutationCase {
    readonly because: string;
    readonly expected: boolean;
    readonly judge: () => boolean;
}

const SPACED_CASE: RoundTripCase = {
    label: "fix pass",
    ms: 13,
    step: "node",
    hits: 3,
    misses: 1,
};

const ROUND_TRIP_MUTATIONS: MutationCase[] = [
    {
        because: "control: the real parser round-trips writer output",
        expected: true,
        judge: () => isRoundTrip({ parse: parseTimingLines, ...SPACED_CASE }),
    },
    {
        because:
            "a parser that splits spaced labels on whitespace must be caught",
        expected: false,
        judge: () => isRoundTrip({ parse: spaceSplitParser, ...SPACED_CASE }),
    },
];

/**
 * For any valid timing label/count pair, parsing the lines the writers emit
 * recovers exactly the recorded timing and cache entries.
 */
test("parseTimingLines_ForAnyWriterInput_RoundTrips", () => {
    // Act & Assert
    fc.assert(
        fc.property(
            labelArbitrary,
            countArbitrary,
            stepArbitrary,
            countArbitrary,
            countArbitrary,
            (label, ms, step, hits, misses) =>
                isRoundTrip({
                    parse: parseTimingLines,
                    label,
                    ms,
                    step,
                    hits,
                    misses,
                }),
        ),
        { seed: PROPERTY_SEED },
    );
});

test("labelArbitrary_reachesTheDocumentedEdges", () => {
    // Act
    const samples = fc.sample(labelArbitrary, {
        seed: PROPERTY_SEED,
        numRuns: 200,
    });

    // Assert
    assert.equal(
        samples.some((label) => label.includes(" ")),
        true,
        "spaced labels are generated",
    );
    assert.equal(
        samples.some((label) => label.includes("/")),
        true,
        "slashed labels are generated",
    );
});

test("parseTimingLines_WhenTheImplementationIsMutated_IsFalsified", () => {
    // Act
    const failed = ROUND_TRIP_MUTATIONS.filter(
        ({ expected, judge }) => judge() !== expected,
    ).map(({ because }) => because);

    // Assert
    assert.deepEqual(failed, []);
});
