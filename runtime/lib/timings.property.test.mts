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
    readonly sha: string;
    readonly host: string;
    readonly dirty: boolean;
    readonly node: string;
    readonly dotnet: string;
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

/** The documented commit-SHA domain: 7 to 40 lowercase hex digits. */
const shaArbitrary = fc
    .array(fc.constantFrom(..."0123456789abcdef"), {
        minLength: 7,
        maxLength: 40,
    })
    .map((digits) => digits.join(""));

/** The documented host domain: machine names without whitespace. */
const hostArbitrary = fc.constantFrom(
    "stormtrooper",
    "workstation",
    "build-agent-01",
);

/** The documented resolved node formatter domain: gate-owned ids. */
const nodeFormatterArbitrary = fc.constantFrom("prettier", "oxfmt");

/** The documented resolved dotnet formatter domain: gate-owned ids. */
const dotnetFormatterArbitrary = fc.constantFrom("dotnet-format", "csharpier");

/** Whether the parser recovers every value the writers emitted. */
function isRoundTrip({
    parse,
    label,
    ms,
    step,
    hits,
    misses,
    sha,
    host,
    dirty,
    node,
    dotnet,
}: RoundTripCase & { readonly parse: Parser }): boolean {
    const lines: string[] = [];
    createTimings({
        sink: (line) => lines.push(line),
        identity: { sha, host, dirty },
        formatters: { node, dotnet },
    }).record(label, ms);
    reportCacheMetric({
        notify: (line) => lines.push(line),
        step,
        cache: { hits, misses },
    });
    const parsed = parse({ text: lines.join("\n") });
    const identity = parsed[0];
    const formatters = parsed[1];
    const timing = parsed[2];
    const cache = parsed[3];
    return (
        parsed.length === 4 &&
        identity?.kind === "identity" &&
        identity.sha === sha &&
        identity.host === host &&
        identity.dirty === dirty &&
        formatters?.kind === "formatters" &&
        formatters.node === node &&
        formatters.dotnet === dotnet &&
        timing?.kind === "timing" &&
        timing.label === label &&
        timing.ms === ms &&
        cache?.kind === "cache" &&
        cache.step === step &&
        cache.hits === hits &&
        cache.misses === misses
    );
}

/** A plausible mutant that splits only spaced timing labels on whitespace. */
const spaceSplitParser: Parser = ({ text }) =>
    text.split("\n").flatMap((line) => {
        const parts = line.split(" ");
        if (parts[0] !== "defined:" || parts[1] !== "timing") {
            return parseTimingLines({ text: line });
        }
        return [
            {
                kind: "timing" as const,
                label: parts[2]!,
                ms: Number(parts[3]!.replace(/ms$/u, "")),
            },
        ];
    });

/** A plausible mutant that drops the identity metadata line. */
const identityDroppedParser: Parser = (input) =>
    parseTimingLines(input).filter((entry) => entry.kind !== "identity");

/** A plausible mutant that parses identity but drops its dirty marker. */
const dirtyDroppedParser: Parser = (input) =>
    parseTimingLines(input).map((entry) =>
        entry.kind === "identity"
            ? { kind: "identity" as const, sha: entry.sha, host: entry.host }
            : entry,
    );

/** A plausible mutant that drops the formatters metadata line. */
const formattersDroppedParser: Parser = (input) =>
    parseTimingLines(input).filter((entry) => entry.kind !== "formatters");

/** A plausible mutant that swaps the resolved formatter ids. */
const formattersSwappedParser: Parser = (input) =>
    parseTimingLines(input).map((entry) =>
        entry.kind === "formatters"
            ? {
                  kind: "formatters" as const,
                  node: entry.dotnet,
                  dotnet: entry.node,
              }
            : entry,
    );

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
    sha: "0123456789abcdef0123456789abcdef01234567",
    host: "stormtrooper",
    dirty: true,
    node: "oxfmt",
    dotnet: "csharpier",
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
    {
        because: "a parser that drops identity metadata must be caught",
        expected: false,
        judge: () =>
            isRoundTrip({ parse: identityDroppedParser, ...SPACED_CASE }),
    },
    {
        because: "a parser that drops the dirty marker must be caught",
        expected: false,
        judge: () => isRoundTrip({ parse: dirtyDroppedParser, ...SPACED_CASE }),
    },
    {
        because: "a parser that drops the formatters metadata must be caught",
        expected: false,
        judge: () =>
            isRoundTrip({ parse: formattersDroppedParser, ...SPACED_CASE }),
    },
    {
        because: "a parser that swaps the formatter ids must be caught",
        expected: false,
        judge: () =>
            isRoundTrip({ parse: formattersSwappedParser, ...SPACED_CASE }),
    },
];

/**
 * For any valid timing label/count pair, run identity and resolved formatters,
 * parsing the lines the writers emit recovers the identity, formatters, timing
 * and cache entries exactly.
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
            shaArbitrary,
            hostArbitrary,
            fc.boolean(),
            nodeFormatterArbitrary,
            dotnetFormatterArbitrary,
            (label, ms, step, hits, misses, sha, host, dirty, node, dotnet) =>
                isRoundTrip({
                    parse: parseTimingLines,
                    label,
                    ms,
                    step,
                    hits,
                    misses,
                    sha,
                    host,
                    dirty,
                    node,
                    dotnet,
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
