// Tests for lib/timings.mts: opt-in monotonic timing output (issue #71).
// Run: node --test runtime/lib/timings.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { reportCacheMetric } from "./cache-metrics.mts";
import {
    createTimings,
    measure,
    now,
    parseRunRecord,
    parseTimingLines,
    runRecordFileName,
    type ParsedTimingLine,
    type Timings,
} from "./timings.mts";

function collector(): { lines: string[]; timings: Timings } {
    const lines: string[] = [];
    return {
        lines,
        timings: createTimings({ sink: (line) => lines.push(line) }),
    };
}

test("record_writesOneLabelledMillisecondLine", () => {
    // Arrange
    const { lines, timings } = collector();

    // Act
    timings.record("comply fix", 12.6);

    // Assert
    assert.deepEqual(lines, ["defined: timing comply fix 13ms"]);
});

test("createTimings_withIdentity_writesIdentityLine", () => {
    // Arrange
    const lines: string[] = [];
    const sha = "a".repeat(40);

    // Act
    createTimings({
        sink: (line) => lines.push(line),
        identity: { sha, host: "stormtrooper" },
    });

    // Assert
    assert.deepEqual(lines, [`defined: identity sha=${sha} host=stormtrooper`]);
});

const DIRTY_IDENTITY_CASES = [
    { name: "Dirty", dirty: true, marker: "yes" },
    { name: "Clean", dirty: false, marker: "no" },
] as const;

for (const row of DIRTY_IDENTITY_CASES) {
    test(`createTimings_${row.name}Identity_writesTheDirtyMarker`, () => {
        // Arrange
        const lines: string[] = [];
        const sha = "a".repeat(40);

        // Act
        createTimings({
            sink: (line) => lines.push(line),
            identity: { sha, host: "stormtrooper", dirty: row.dirty },
        });

        // Assert
        assert.deepEqual(lines, [
            `defined: identity sha=${sha} host=stormtrooper dirty=${row.marker}`,
        ]);
    });
}

test("record_afterIdentity_appendsTheTimingLine", () => {
    // Arrange
    const lines: string[] = [];
    const sha = "a".repeat(40);
    const timings = createTimings({
        sink: (line) => lines.push(line),
        identity: { sha, host: "stormtrooper" },
    });

    // Act
    timings.record("comply", 5.2);

    // Assert
    assert.deepEqual(lines, [
        `defined: identity sha=${sha} host=stormtrooper`,
        "defined: timing comply 5ms",
    ]);
});

test("measure_reportsTheDurationAndReturnsTheValue", async () => {
    // Arrange
    const { lines, timings } = collector();

    // Act
    const value = await measure(timings, "fix/node", () => 42);

    // Assert
    assert.equal(value, 42);
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /^defined: timing fix\/node \d+ms$/u);
});

test("measure_reportsTheDurationEvenWhenTheWorkThrows", async () => {
    // Arrange
    const { lines, timings } = collector();

    // Act & Assert — the throwing work is both exercised and asserted here.
    await assert.rejects(
        measure(timings, "fix/node", () => {
            throw new Error("boom");
        }),
        /boom/u,
    );

    // Assert — the timing line is still emitted despite the throw.
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /^defined: timing fix\/node \d+ms$/u);
});

test("measure_withoutTimings_runsTheWorkAndReportsNothing", async () => {
    // Act
    const value = await measure(undefined, "fix/node", () => 7);

    // Assert
    assert.equal(value, 7);
});

test("record_withDefaultSink_writesToStderr", () => {
    // Arrange
    const lines: string[] = [];
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array) => {
        lines.push(String(chunk));
        return true;
    }) as typeof process.stderr.write;
    try {
        // Act
        createTimings().record("comply", 5.2);
    } finally {
        process.stderr.write = original;
    }

    // Assert
    assert.deepEqual(lines, ["defined: timing comply 5ms\n"]);
});

test("now_isMonotonicNonDecreasing", () => {
    // Act
    const first = now();

    // Assert
    assert.ok(now() >= first, "now() must never go backwards");
});

const PARSED_LINE_CASES: readonly {
    readonly name: string;
    readonly text: string;
    readonly expected: readonly ParsedTimingLine[];
}[] = [
    {
        name: "SpacedLabel",
        text: "defined: timing fix pass 13ms",
        expected: [{ kind: "timing", label: "fix pass", ms: 13 }],
    },
    {
        name: "SlashedLabel",
        text: "defined: timing no-fix/node-coverage 1234ms",
        expected: [{ kind: "timing", label: "no-fix/node-coverage", ms: 1234 }],
    },
    {
        name: "IdentityLine",
        text: "defined: identity sha=0123456789abcdef0123456789abcdef01234567 host=stormtrooper",
        expected: [
            {
                kind: "identity",
                sha: "0123456789abcdef0123456789abcdef01234567",
                host: "stormtrooper",
            },
        ],
    },
    {
        name: "IdentityBeforeTimings",
        text: "defined: identity sha=unknown host=unknown\ndefined: timing comply total 10ms",
        expected: [
            { kind: "identity", sha: "unknown", host: "unknown" },
            { kind: "timing", label: "comply total", ms: 10 },
        ],
    },
    {
        name: "IdentityDirty",
        text: "defined: identity sha=abc1234 host=stormtrooper dirty=yes",
        expected: [
            {
                kind: "identity",
                sha: "abc1234",
                host: "stormtrooper",
                dirty: true,
            },
        ],
    },
    {
        name: "IdentityClean",
        text: "defined: identity sha=abc1234 host=stormtrooper dirty=no",
        expected: [
            {
                kind: "identity",
                sha: "abc1234",
                host: "stormtrooper",
                dirty: false,
            },
        ],
    },
    {
        name: "CacheLine",
        text: "defined: cache node hit=3 miss=1",
        expected: [{ kind: "cache", step: "node", hits: 3, misses: 1 }],
    },
    {
        name: "ZeroValues",
        text: "defined: timing comply 0ms\ndefined: cache node hit=0 miss=0",
        expected: [
            { kind: "timing", label: "comply", ms: 0 },
            { kind: "cache", step: "node", hits: 0, misses: 0 },
        ],
    },
    {
        name: "MultipleLinesInOrder",
        text: "defined: timing setup 412ms\ndefined: cache eslint hit=41 miss=3\ndefined: timing comply total 14630ms",
        expected: [
            { kind: "timing", label: "setup", ms: 412 },
            { kind: "cache", step: "eslint", hits: 41, misses: 3 },
            { kind: "timing", label: "comply total", ms: 14630 },
        ],
    },
    {
        name: "CarriageReturnLineEndings",
        text: "defined: timing fix pass 13ms\r\n",
        expected: [{ kind: "timing", label: "fix pass", ms: 13 }],
    },
    {
        name: "UnrecognisedLinesIgnored",
        text: "launcher notice\ndefined: other x 1ms\ndefined: timing fix pass 13ms\n",
        expected: [{ kind: "timing", label: "fix pass", ms: 13 }],
    },
];

for (const row of PARSED_LINE_CASES) {
    test(`parseTimingLines_${row.name}_ParsesRecognisedLines`, () => {
        // Act
        const parsed = parseTimingLines({ text: row.text });

        // Assert
        assert.deepEqual(parsed, row.expected);
    });
}

test("parseTimingLines_RoundTripsCreateTimingsOutput", () => {
    // Arrange
    const { lines, timings } = collector();
    timings.record("no-fix/pass 2", 42.4);

    // Act
    const parsed = parseTimingLines({ text: lines.join("\n") });

    // Assert
    assert.deepEqual(parsed, [
        { kind: "timing", label: "no-fix/pass 2", ms: 42 },
    ]);
});

test("parseTimingLines_RoundTripsReportCacheMetricOutput", () => {
    // Arrange
    const lines: string[] = [];
    reportCacheMetric({
        notify: (line) => lines.push(line),
        step: "eslint",
        cache: { hits: 41, misses: 3 },
    });

    // Act
    const parsed = parseTimingLines({ text: lines.join("\n") });

    // Assert
    assert.deepEqual(parsed, [
        { kind: "cache", step: "eslint", hits: 41, misses: 3 },
    ]);
});

test("parseRunRecord_separatesEntriesFromTheVerdictLine", () => {
    // Arrange
    const text = [
        "defined: identity sha=unknown host=unknown",
        "defined: timing ratchet 60ms",
        "defined: timing no-fix/node 12ms",
        "defined: cache node hit=3 miss=1",
        '{"status":"compliant"}',
    ].join("\n");

    // Act
    const record = parseRunRecord({ text });

    // Assert
    assert.deepEqual(record, {
        entries: [
            { kind: "identity", sha: "unknown", host: "unknown" },
            { kind: "timing", label: "ratchet", ms: 60 },
            { kind: "timing", label: "no-fix/node", ms: 12 },
            { kind: "cache", step: "node", hits: 3, misses: 1 },
        ],
        verdict: '{"status":"compliant"}',
    });
});

test("parseRunRecord_withoutAVerdictLine_reportsNullVerdict", () => {
    // Arrange
    const text = "defined: timing ratchet 60ms\n";

    // Act
    const record = parseRunRecord({ text });

    // Assert
    assert.deepEqual(record, {
        entries: [{ kind: "timing", label: "ratchet", ms: 60 }],
        verdict: null,
    });
});

test("parseRunRecord_withTrailingBlankLines_keepsTheVerdictTrimmed", () => {
    // Arrange
    const text = 'defined: timing ratchet 5ms\n{"status":"not_compliant"}\n\n';

    // Act
    const record = parseRunRecord({ text });

    // Assert
    assert.equal(record.verdict, '{"status":"not_compliant"}');
});

test("parseRunRecord_withEmptyText_reportsAnEmptyRecord", () => {
    // Act
    const record = parseRunRecord({ text: "" });

    // Assert
    assert.deepEqual(record, { entries: [], verdict: null });
});

test("parseRunRecord_ignoresNonChannelLinesAmongTheEntries", () => {
    // Arrange
    const text = [
        "defined: timing ratchet 5ms",
        "some stderr notice",
        '{"status":"compliant"}',
    ].join("\n");

    // Act
    const record = parseRunRecord({ text });

    // Assert
    assert.deepEqual(record, {
        entries: [{ kind: "timing", label: "ratchet", ms: 5 }],
        verdict: '{"status":"compliant"}',
    });
});

const RECORD_FILE_CASES = [
    { verb: "comply", file: "run-comply.log" },
    { verb: "verify", file: "run-verify.log" },
    { verb: "scan", file: "run-scan.log" },
] as const;

for (const row of RECORD_FILE_CASES) {
    test(`runRecordFileName_${row.verb}_ReturnsTheVerbRecordName`, () => {
        // Act & Assert
        assert.equal(runRecordFileName({ verb: row.verb }), row.file);
    });
}
