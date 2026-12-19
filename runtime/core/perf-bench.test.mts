// Tests for core/perf-bench.mts: the pure half of the benchmark harness
// (argument parsing, volume selection, statistics, rendering and comparison).
// Run: node --test runtime/core/perf-bench.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    applyBenchFlag,
    benchUsage,
    coldVolumesToRemove,
    median,
    parseBenchArgs,
    renderBenchmark,
    summariseCheckout,
    type BenchDocument,
    type BenchParseState,
    type CheckoutBench,
} from "./perf-bench.mts";

const METADATA = {
    repo: "/repo",
    head: "abc1234",
    pin: "2ef1a31ce3d1",
    launcher: "shim",
    cores: 8,
    cpu: "Example CPU",
};

test("parseBenchArgs_withNoArgs_defaultsToCurrentCheckoutAndVerify", () => {
    // Act
    const parsed = parseBenchArgs({ argv: [], cwd: "/repo" });

    // Assert
    assert.deepEqual(parsed, {
        kind: "run",
        options: {
            repos: ["/repo"],
            runs: 3,
            verb: "verify",
            cold: false,
        },
    });
});

test("parseBenchArgs_withAllOptions_parsesEveryFlag", () => {
    // Act
    const parsed = parseBenchArgs({
        argv: [
            "--repo",
            "/a",
            "--repo",
            "/b",
            "--runs",
            "1",
            "--verb",
            "comply",
            "--cold",
            "--json",
            "out.json",
            "--compare",
            "before.json",
        ],
        cwd: "/ignored",
    });

    // Assert
    assert.deepEqual(parsed, {
        kind: "run",
        options: {
            repos: ["/a", "/b"],
            runs: 1,
            verb: "comply",
            cold: true,
            json: "out.json",
            compare: "before.json",
        },
    });
});

test("parseBenchArgs_flagsInMixedOrder_preservesEarlierOptions", () => {
    // Act
    const parsed = parseBenchArgs({
        argv: ["--runs", "5", "--repo", "/a", "--verb", "comply", "--cold"],
        cwd: "/ignored",
    });

    // Assert
    assert.deepEqual(parsed, {
        kind: "run",
        options: {
            repos: ["/a"],
            runs: 5,
            verb: "comply",
            cold: true,
        },
    });
});

for (const flag of ["--help", "-h"]) {
    test(`parseBenchArgs_with${flag}_returnsHelp`, () => {
        // Act
        const parsed = parseBenchArgs({ argv: [flag], cwd: "/repo" });

        // Assert
        assert.deepEqual(parsed, { kind: "help" });
    });
}

for (const verb of ["comply", "verify", "scan"] as const) {
    test(`parseBenchArgs_withVerb${verb}_acceptsTheVerb`, () => {
        // Act
        const parsed = parseBenchArgs({
            argv: ["--verb", verb],
            cwd: "/repo",
        });

        // Assert
        assert.equal(
            parsed.kind === "run" ? parsed.options.verb : "help",
            verb,
        );
    });
}

const INVALID_ARG_CASES: readonly {
    readonly name: string;
    readonly argv: readonly string[];
    readonly message: RegExp;
}[] = [
    {
        name: "RepoMissingValue",
        argv: ["--repo"],
        message: /--repo needs a path/u,
    },
    {
        name: "RunsMissingValue",
        argv: ["--runs"],
        message: /--runs needs a value/u,
    },
    {
        name: "RunsZero",
        argv: ["--runs", "0"],
        message: /--runs must be a positive integer/u,
    },
    {
        name: "RunsFraction",
        argv: ["--runs", "1.5"],
        message: /--runs must be a positive integer/u,
    },
    {
        name: "RunsText",
        argv: ["--runs", "many"],
        message: /--runs must be a positive integer/u,
    },
    {
        name: "VerbMissingValue",
        argv: ["--verb"],
        message: /--verb needs a value/u,
    },
    {
        name: "VerbUnknown",
        argv: ["--verb", "build"],
        message: /unknown verb 'build'/u,
    },
    {
        name: "JsonMissingValue",
        argv: ["--json"],
        message: /--json needs a file path/u,
    },
    {
        name: "CompareMissingValue",
        argv: ["--compare"],
        message: /--compare needs a file path/u,
    },
    {
        name: "UnexpectedArgument",
        argv: ["stray"],
        message: /unexpected argument: stray/u,
    },
    {
        name: "PrototypeKeyArgument",
        argv: ["constructor"],
        message: /unexpected argument: constructor/u,
    },
];

for (const row of INVALID_ARG_CASES) {
    test(`parseBenchArgs_${row.name}_rejectsWithUsageError`, () => {
        // Act & Assert
        assert.throws(() => parseBenchArgs({ argv: row.argv, cwd: "/repo" }), {
            message: row.message,
        });
    });
}

function parseState(overrides: Partial<BenchParseState> = {}): BenchParseState {
    return {
        repos: [],
        runs: 3,
        verb: "verify",
        cold: false,
        ...overrides,
    };
}

function populatedParseState(
    overrides: Partial<BenchParseState> = {},
): BenchParseState {
    return parseState({
        repos: ["/first"],
        runs: 5,
        verb: "comply",
        cold: true,
        json: "in.json",
        compare: "before.json",
        ...overrides,
    });
}

// Why not use property here: the named flag transitions are a fixed
// command-line grammar table, not a law over generated flags.
const APPLY_FLAG_CASES: readonly {
    readonly name: string;
    readonly flag: string;
    readonly state: BenchParseState;
    readonly value?: string;
    readonly expected: BenchParseState;
}[] = [
    {
        name: "RepoAppendsToExistingRepos",
        flag: "--repo",
        state: populatedParseState(),
        value: "/second",
        expected: populatedParseState({
            repos: ["/first", "/second"],
        }),
    },
    {
        name: "RunsReplacesTheRunCount",
        flag: "--runs",
        state: populatedParseState({ runs: 3 }),
        value: "9",
        expected: populatedParseState({ runs: 9 }),
    },
    {
        name: "VerbReplacesTheVerb",
        flag: "--verb",
        state: populatedParseState({ verb: "verify" }),
        value: "scan",
        expected: populatedParseState({ verb: "scan" }),
    },
    {
        name: "JsonReplacesTheOutputPath",
        flag: "--json",
        state: populatedParseState(),
        value: "out.json",
        expected: populatedParseState({ json: "out.json" }),
    },
    {
        name: "CompareReplacesTheBaselinePath",
        flag: "--compare",
        state: populatedParseState(),
        value: "baseline.json",
        expected: populatedParseState({ compare: "baseline.json" }),
    },
    {
        name: "ColdSetsTheColdFlag",
        flag: "--cold",
        state: populatedParseState({ cold: false }),
        expected: populatedParseState({ cold: true }),
    },
    {
        name: "ColdIgnoresAValue",
        flag: "--cold",
        state: populatedParseState({ cold: false }),
        value: "ignored",
        expected: populatedParseState({ cold: true }),
    },
];

for (const row of APPLY_FLAG_CASES) {
    test(`applyBenchFlag_${row.name}_returnsANewNextState`, () => {
        // Arrange
        const state = structuredClone(row.state);

        // Act
        const next = applyBenchFlag({
            state,
            flag: row.flag,
            value: row.value,
        });

        // Assert
        assert.deepEqual(next, row.expected);
        assert.notEqual(next, state);
    });

    test(`applyBenchFlag_${row.name}_leavesInputStateUntouched`, () => {
        // Arrange
        const state = structuredClone(row.state);
        const before = structuredClone(state);

        // Act
        applyBenchFlag({
            state,
            flag: row.flag,
            value: row.value,
        });

        // Assert
        assert.deepEqual(state, before);
    });
}

// Why not use property here: the fixed error alternatives of the flag
// grammar, not a law over generated flags.
const APPLY_ERROR_CASES: readonly {
    readonly name: string;
    readonly flag: string;
    readonly value?: string;
    readonly message: RegExp;
}[] = [
    {
        name: "UnknownFlag",
        flag: "stray",
        message: /unexpected argument: stray/u,
    },
    {
        name: "MissingValueFlagValue",
        flag: "--runs",
        message: /--runs needs a value/u,
    },
    {
        name: "InvalidRunsValue",
        flag: "--runs",
        value: "0",
        message: /--runs must be a positive integer/u,
    },
    {
        name: "PrototypeConstructorFlag",
        flag: "constructor",
        message: /unexpected argument: constructor/u,
    },
    {
        name: "PrototypeToStringFlag",
        flag: "toString",
        message: /unexpected argument: toString/u,
    },
];

for (const row of APPLY_ERROR_CASES) {
    test(`applyBenchFlag_${row.name}_rejectsWithUsageError`, () => {
        // Act & Assert
        assert.throws(
            () =>
                applyBenchFlag({
                    state: parseState(),
                    flag: row.flag,
                    value: row.value,
                }),
            { message: row.message },
        );
    });
}

test("coldVolumesToRemove_keepsOnlyNodeAndCacheVolumes", () => {
    // Act
    const selected = coldVolumesToRemove({
        names: [
            "defined-node-2ef1a31ce3d1-abc1234def56",
            "defined-cache-2ef1a31ce3d1-abc1234def56",
            "defined-npm",
            "defined-nuget",
            "foreign-volume",
            "",
        ],
    });

    // Assert
    assert.deepEqual(selected, [
        "defined-node-2ef1a31ce3d1-abc1234def56",
        "defined-cache-2ef1a31ce3d1-abc1234def56",
    ]);
});

test("coldVolumesToRemove_withNoVolumes_returnsEmpty", () => {
    // Act
    const selected = coldVolumesToRemove({ names: [] });

    // Assert
    assert.deepEqual(selected, []);
});

const MEDIAN_CASES: readonly {
    readonly name: string;
    readonly values: readonly number[];
    readonly expected: number | null;
}[] = [
    { name: "Empty", values: [], expected: null },
    { name: "Single", values: [7], expected: 7 },
    { name: "OddUnsorted", values: [30, 10, 20], expected: 20 },
    { name: "EvenUnsorted", values: [40, 10, 30, 20], expected: 25 },
    { name: "NonIntegerAverage", values: [10, 11], expected: 10.5 },
];

for (const row of MEDIAN_CASES) {
    test(`median_${row.name}_returns${row.expected === null ? "Null" : "TheMiddleValue"}`, () => {
        // Act
        const result = median({ values: row.values });

        // Assert
        assert.equal(result, row.expected);
    });
}

test("benchUsage_returnsTheUsageLine", () => {
    // Act
    const usage = benchUsage();

    // Assert
    assert.equal(
        usage,
        "usage: node tools/perf/bench.mts [--repo <path>] ... [--runs N] [--verb comply|verify|scan] [--cold] [--json <file>] [--compare <file>]",
    );
});

function checkoutWith(
    runs: readonly {
        readonly index: number;
        readonly entries: readonly {
            kind: "timing";
            label: string;
            ms: number;
        }[];
    }[],
): CheckoutBench {
    return {
        metadata: METADATA,
        runs: runs.map((run) => ({
            index: run.index,
            status: 0,
            entries: run.entries,
        })),
    };
}

test("summariseCheckout_reportsFirstRunAndWarmMedianInLabelOrder", () => {
    // Arrange
    const checkout = checkoutWith([
        {
            index: 1,
            entries: [
                { kind: "timing", label: "setup", ms: 100 },
                { kind: "timing", label: "total", ms: 10 },
            ],
        },
        {
            index: 2,
            entries: [
                { kind: "timing", label: "setup", ms: 80 },
                { kind: "timing", label: "late", ms: 5 },
            ],
        },
        {
            index: 3,
            entries: [{ kind: "timing", label: "setup", ms: 90 }],
        },
    ]);

    // Act
    const rows = summariseCheckout({ checkout });

    // Assert
    assert.deepEqual(rows, [
        { label: "setup", first: 100, warmMedian: 85 },
        { label: "total", first: 10, warmMedian: null },
        { label: "late", first: null, warmMedian: 5 },
    ]);
});

test("summariseCheckout_withOneRun_hasNoWarmMedian", () => {
    // Arrange
    const checkout = checkoutWith([
        {
            index: 1,
            entries: [{ kind: "timing", label: "setup", ms: 100 }],
        },
    ]);

    // Act
    const rows = summariseCheckout({ checkout });

    // Assert
    assert.deepEqual(rows, [{ label: "setup", first: 100, warmMedian: null }]);
});

test("summariseCheckout_withNoRuns_hasNoRows", () => {
    // Arrange
    const checkout = checkoutWith([]);

    // Act
    const rows = summariseCheckout({ checkout });

    // Assert
    assert.deepEqual(rows, []);
});

test("summariseCheckout_ignoresCacheLinesForTheLabelTable", () => {
    // Arrange
    const checkout: CheckoutBench = {
        metadata: METADATA,
        runs: [
            {
                index: 1,
                status: 0,
                entries: [
                    { kind: "cache", step: "node", hits: 3, misses: 1 },
                    { kind: "timing", label: "setup", ms: 100 },
                ],
            },
        ],
    };

    // Act
    const rows = summariseCheckout({ checkout });

    // Assert
    assert.deepEqual(rows, [{ label: "setup", first: 100, warmMedian: null }]);
});

function documentWith(checkouts: readonly CheckoutBench[]): BenchDocument {
    return {
        version: 1,
        verb: "verify",
        runsPerCheckout: 2,
        cold: false,
        checkouts,
    };
}

test("renderBenchmark_withoutCompare_rendersHeaderAndFirstAndWarmColumns", () => {
    // Arrange
    const warmCheckout: CheckoutBench = {
        metadata: {
            ...METADATA,
            repo: "/warm",
            head: "def5678",
            pin: "latest",
            launcher: "defined",
            cores: 16,
            cpu: "Other CPU",
        },
        runs: [
            {
                index: 1,
                status: 0,
                entries: [{ kind: "timing", label: "setup", ms: 100 }],
            },
            {
                index: 2,
                status: 0,
                entries: [{ kind: "timing", label: "setup", ms: 80 }],
            },
        ],
    };
    const document = documentWith([
        checkoutWith([
            {
                index: 1,
                entries: [
                    { kind: "timing", label: "setup", ms: 120 },
                    { kind: "timing", label: "total", ms: 200 },
                ],
            },
            {
                index: 2,
                entries: [
                    { kind: "timing", label: "setup", ms: 110 },
                    { kind: "timing", label: "total", ms: 190 },
                ],
            },
        ]),
        warmCheckout,
    ]);

    // Act
    const rendered = renderBenchmark({ document });

    // Assert
    assert.equal(
        rendered,
        [
            "# Defined gate benchmark",
            "",
            "Verb: verify; runs per checkout: 2; cold volumes: no.",
            "",
            "| checkout | HEAD | pin | launcher | cores | CPU |",
            "| --- | --- | --- | --- | ---: | --- |",
            "| /repo | abc1234 | 2ef1a31ce3d1 | shim | 8 | Example CPU |",
            "| /warm | def5678 | latest | defined | 16 | Other CPU |",
            "",
            "| label | /repo first | /repo warm median | /warm first | /warm warm median |",
            "| --- | ---: | ---: | ---: | ---: |",
            "| setup | 120ms | 110ms | 100ms | 80ms |",
            "| total | 200ms | 190ms | — | — |",
            "",
        ].join("\n"),
    );
});

test("renderBenchmark_withCompare_addsSignedWarmMedianDeltas", () => {
    // Arrange
    const current: CheckoutBench = {
        metadata: { ...METADATA, repo: "/current" },
        runs: [
            {
                index: 1,
                status: 0,
                entries: [
                    { kind: "timing", label: "faster", ms: 100 },
                    { kind: "timing", label: "slower", ms: 50 },
                    { kind: "timing", label: "same", ms: 20 },
                    { kind: "timing", label: "onlyNow", ms: 5 },
                    { kind: "timing", label: "coldOnly", ms: 9 },
                    { kind: "timing", label: "baselineNoWarm", ms: 7 },
                ],
            },
            {
                index: 2,
                status: 0,
                entries: [
                    { kind: "timing", label: "faster", ms: 80 },
                    { kind: "timing", label: "slower", ms: 60 },
                    { kind: "timing", label: "same", ms: 20 },
                    { kind: "timing", label: "onlyNow", ms: 5 },
                    { kind: "timing", label: "baselineNoWarm", ms: 7 },
                ],
            },
        ],
    };
    const baselineCheckout: CheckoutBench = {
        metadata: { ...METADATA, repo: "/current" },
        runs: [
            {
                index: 1,
                status: 0,
                entries: [
                    { kind: "timing", label: "faster", ms: 100 },
                    { kind: "timing", label: "slower", ms: 50 },
                    { kind: "timing", label: "same", ms: 20 },
                    { kind: "timing", label: "coldOnly", ms: 9 },
                    { kind: "timing", label: "baselineNoWarm", ms: 7 },
                ],
            },
            {
                index: 2,
                status: 0,
                entries: [
                    { kind: "timing", label: "faster", ms: 100 },
                    { kind: "timing", label: "slower", ms: 50 },
                    { kind: "timing", label: "same", ms: 20 },
                ],
            },
        ],
    };
    const document = documentWith([current]);

    // Act
    const rendered = renderBenchmark({
        document,
        baseline: documentWith([baselineCheckout]),
    });

    // Assert
    assert.match(
        rendered,
        /^\| label \| \/current first \| \/current warm median \| \/current Δ warm \|$/mu,
    );
    assert.match(rendered, /^\| faster \| 100ms \| 80ms \| -20ms \|$/mu);
    assert.match(rendered, /^\| slower \| 50ms \| 60ms \| \+10ms \|$/mu);
    assert.match(rendered, /^\| same \| 20ms \| 20ms \| 0ms \|$/mu);
    assert.match(rendered, /^\| onlyNow \| 5ms \| 5ms \| — \|$/mu);
    assert.match(rendered, /^\| coldOnly \| 9ms \| — \| — \|$/mu);
    assert.match(rendered, /^\| baselineNoWarm \| 7ms \| 7ms \| — \|$/mu);
});

test("renderBenchmark_withCompareAndMultipleCheckouts_rendersAbsentLabelsAsDashes", () => {
    // Arrange
    const first = {
        metadata: { ...METADATA, repo: "/first" },
        runs: [
            {
                index: 1,
                status: 0,
                entries: [
                    { kind: "timing" as const, label: "onlyFirst", ms: 10 },
                ],
            },
            {
                index: 2,
                status: 0,
                entries: [
                    { kind: "timing" as const, label: "onlyFirst", ms: 10 },
                ],
            },
        ],
    };
    const second = {
        metadata: { ...METADATA, repo: "/second" },
        runs: [
            {
                index: 1,
                status: 0,
                entries: [
                    { kind: "timing" as const, label: "onlySecond", ms: 20 },
                ],
            },
            {
                index: 2,
                status: 0,
                entries: [
                    { kind: "timing" as const, label: "onlySecond", ms: 20 },
                ],
            },
        ],
    };
    const document = documentWith([first, second]);

    // Act
    const rendered = renderBenchmark({ document, baseline: document });

    // Assert
    assert.match(
        rendered,
        /^\| onlyFirst \| 10ms \| 10ms \| 0ms \| — \| — \| — \|$/mu,
    );
    assert.match(
        rendered,
        /^\| onlySecond \| — \| — \| — \| 20ms \| 20ms \| 0ms \|$/mu,
    );
});

test("renderBenchmark_withColdTrue_rendersColdYes", () => {
    // Arrange
    const document: BenchDocument = {
        ...documentWith([
            checkoutWith([
                {
                    index: 1,
                    entries: [{ kind: "timing", label: "setup", ms: 100 }],
                },
            ]),
        ]),
        cold: true,
    };

    // Act
    const rendered = renderBenchmark({ document });

    // Assert
    assert.match(
        rendered,
        /^Verb: verify; runs per checkout: 2; cold volumes: yes\.$/mu,
    );
});

test("renderBenchmark_withCompareAndMissingCheckout_rendersMissingDeltas", () => {
    // Arrange
    const document = documentWith([
        checkoutWith([
            {
                index: 1,
                entries: [{ kind: "timing", label: "setup", ms: 100 }],
            },
        ]),
    ]);

    // Act
    const rendered = renderBenchmark({
        document,
        baseline: documentWith([]),
    });

    // Assert
    assert.match(rendered, /^\| setup \| 100ms \| — \| — \|$/mu);
});

test("renderBenchmark_formatsNonIntegerMedianAndDelta", () => {
    // Arrange
    const current = checkoutWith([
        {
            index: 1,
            entries: [{ kind: "timing", label: "setup", ms: 10 }],
        },
        {
            index: 2,
            entries: [{ kind: "timing", label: "setup", ms: 10 }],
        },
        {
            index: 3,
            entries: [{ kind: "timing", label: "setup", ms: 11 }],
        },
    ]);
    const baseline = checkoutWith([
        {
            index: 1,
            entries: [{ kind: "timing", label: "setup", ms: 10 }],
        },
        {
            index: 2,
            entries: [{ kind: "timing", label: "setup", ms: 10 }],
        },
        {
            index: 3,
            entries: [{ kind: "timing", label: "setup", ms: 11 }],
        },
    ]);

    // Act
    const rendered = renderBenchmark({
        document: documentWith([current]),
        baseline: documentWith([baseline]),
    });

    // Assert
    assert.match(rendered, /^\| setup \| 10ms \| 10\.5ms \| 0ms \|$/mu);
});
