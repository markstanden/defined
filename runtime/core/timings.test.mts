// Tests for core/timings.mts: timing-channel line formatting and measurement.
// Run: node --test runtime/core/timings.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    createFormatterTally,
    createTimings,
    formatterId,
    measure,
    RESOLVED_FORMATTERS,
    type Timings,
} from "./timings.mts";

function collector(): { lines: string[]; timings: Timings } {
    const lines: string[] = [];
    return {
        lines,
        timings: createTimings({ sink: (line) => lines.push(line) }),
    };
}

test("record writes one labelled millisecond line", () => {
    // Arrange
    const { lines, timings } = collector();

    // Act
    timings.record("comply fix", 12.6);

    // Assert
    assert.deepEqual(lines, ["defined: timing comply fix 13ms"]);
});

test("RESOLVED_FORMATTERS names oxfmt as the default node formatter", () => {
    // Arrange
    const expected = { node: "oxfmt", dotnet: "dotnet-format" };

    // Act
    const resolved = RESOLVED_FORMATTERS;

    // Assert
    assert.deepEqual(resolved, expected);
});

test("createTimings writes the identity line when a run identity is supplied", () => {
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

for (const row of [
    { behaviour: "dirty", dirty: true, marker: "yes" },
    { behaviour: "clean", dirty: false, marker: "no" },
] as const) {
    test(`createTimings writes dirty=${row.marker} when the tree is ${row.behaviour}`, () => {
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

test("createTimings writes the formatters line when a resolved pair is supplied", () => {
    // Arrange
    const lines: string[] = [];

    // Act
    createTimings({
        sink: (line) => lines.push(line),
        formatters: { node: "oxfmt", dotnet: "csharpier" },
    });

    // Assert
    assert.deepEqual(lines, ["defined: formatters node=oxfmt dotnet=csharpier"]);
});

test("createTimings writes identity before formatters when both are supplied", () => {
    // Arrange
    const lines: string[] = [];
    const sha = "a".repeat(40);

    // Act
    createTimings({
        sink: (line) => lines.push(line),
        identity: { sha, host: "stormtrooper" },
        formatters: { node: "prettier", dotnet: "dotnet-format" },
    });

    // Assert
    assert.deepEqual(lines, [
        `defined: identity sha=${sha} host=stormtrooper`,
        "defined: formatters node=prettier dotnet=dotnet-format",
    ]);
});

test("record after identity appends the timing line", () => {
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

test("measure returns the work value", async () => {
    // Arrange
    const { timings } = collector();
    const readings = [100, 113];
    const clock = { monotonicNow: () => readings.shift()! };

    // Act
    const value = await measure({
        timings,
        label: "fix/node",
        clock,
        fn: () => 42,
    });

    // Assert
    assert.equal(value, 42);
});

test("measure reports the injected clock duration", async () => {
    // Arrange
    const { lines, timings } = collector();
    const readings = [100, 113];
    const clock = { monotonicNow: () => readings.shift()! };

    // Act
    await measure({
        timings,
        label: "fix/node",
        clock,
        fn: () => 0,
    });

    // Assert
    assert.deepEqual(lines, ["defined: timing fix/node 13ms"]);
});

test("measure defers reporting duration until async work settles", async () => {
    // Arrange
    const { lines, timings } = collector();
    const readings = [100, 113];
    const clock = { monotonicNow: () => readings.shift()! };
    const work = Promise.withResolvers<number>();

    // Act — the pending work must not settle the timing line yet.
    const measured = measure({
        timings,
        label: "fix/node",
        clock,
        fn: () => work.promise,
    });

    // Assert — while pending, no line is written.
    assert.deepEqual(lines, []);
    work.resolve(42);
    await measured;

    // Assert — settlement emits the elapsed line.
    assert.deepEqual(lines, ["defined: timing fix/node 13ms"]);
});

test("measure reports the duration when the work throws", async () => {
    // Arrange
    const { lines, timings } = collector();
    const readings = [20, 35];
    const clock = { monotonicNow: () => readings.shift()! };

    // Act & Assert — the throwing work is both exercised and asserted here.
    await assert.rejects(
        measure({
            timings,
            label: "fix/node",
            clock,
            fn: () => {
                throw new Error("boom");
            },
        }),
        /boom/u,
    );

    // Assert — the timing line is still emitted despite the throw.
    assert.deepEqual(lines, ["defined: timing fix/node 15ms"]);
});

test("measure runs the work without reading the clock when timings are absent", async () => {
    // Arrange
    const clock = {
        monotonicNow: () => {
            throw new Error("clock must not be read");
        },
    };

    // Act
    const value = await measure({
        timings: undefined,
        label: "fix/node",
        clock,
        fn: () => 7,
    });

    // Assert
    assert.equal(value, 7);
});

// Why not use property here: fixed command-shape lookup cases, not a generated domain.
const FORMATTER_ID_CASES = [
    {
        scenario: "prettier checks files",
        cmd: "prettier",
        args: ["--check", "a.ts"],
        expected: "prettier",
    },
    {
        scenario: "prettier writes files",
        cmd: "prettier",
        args: ["--write", "a.ts"],
        expected: "prettier",
    },
    {
        scenario: "oxfmt checks files",
        cmd: "oxfmt",
        args: ["--check", "a.ts"],
        expected: "oxfmt",
    },
    {
        scenario: "args are omitted",
        cmd: "prettier",
        args: undefined,
        expected: "prettier",
    },
    {
        scenario: "dotnet formats a workspace",
        cmd: "dotnet",
        args: ["format", "App.sln"],
        expected: "dotnet-format",
    },
    {
        scenario: "dotnet builds a workspace",
        cmd: "dotnet",
        args: ["build", "App.sln"],
        expected: undefined,
    },
    {
        scenario: "dotnet has no args",
        cmd: "dotnet",
        args: [],
        expected: undefined,
    },
    {
        scenario: "the command is git",
        cmd: "git",
        args: ["status"],
        expected: undefined,
    },
] as const;

for (const row of FORMATTER_ID_CASES) {
    test(`formatterId returns ${row.expected ?? "no id"} when ${row.scenario}`, () => {
        // Act & Assert
        assert.equal(formatterId({ cmd: row.cmd, args: row.args }), row.expected);
    });
}

// Why use multi-statement-act here: two invocations and the flush are one summed-timing contract.
test("createFormatterTally sums repeated invocations under one formatter label", async () => {
    // Arrange
    const { lines, timings } = collector();
    const readings = [0, 10, 100, 150];
    const tally = createFormatterTally({
        clock: { monotonicNow: () => readings.shift()! },
    });

    // Act
    await tally.time({ id: "dotnet-format", fn: () => 1 });
    await tally.time({ id: "dotnet-format", fn: async () => 2 });
    tally.flush({ timings, mode: "no-fix" });

    // Assert
    assert.deepEqual(lines, ["defined: timing formatter/no-fix/dotnet-format 60ms"]);
});

// Why use multi-statement-act here: the throwing invocation and the flush are one timed-invocation contract.
test("createFormatterTally rethrows the work error after recording its duration", async () => {
    // Arrange
    const { lines, timings } = collector();
    const readings = [20, 35];
    const tally = createFormatterTally({
        clock: { monotonicNow: () => readings.shift()! },
    });

    // Act & Assert
    await assert.rejects(
        tally.time({
            id: "prettier",
            fn: () => {
                throw new Error("boom");
            },
        }),
        /boom/u,
    );
    tally.flush({ timings, mode: "fix" });

    // Assert
    assert.deepEqual(lines, ["defined: timing formatter/fix/prettier 15ms"]);
});

// Why use multi-statement-act here: the two invocations and the flush are one table-order contract.
test("createFormatterTally emits seen formatters in table order", async () => {
    // Arrange
    const { lines, timings } = collector();
    const readings = [0, 4, 10, 25];
    const tally = createFormatterTally({
        clock: { monotonicNow: () => readings.shift()! },
    });

    // Act
    await tally.time({ id: "dotnet-format", fn: () => 1 });
    await tally.time({ id: "prettier", fn: () => 2 });
    tally.flush({ timings, mode: "no-fix" });

    // Assert
    assert.deepEqual(lines, [
        "defined: timing formatter/no-fix/prettier 15ms",
        "defined: timing formatter/no-fix/dotnet-format 4ms",
    ]);
});

// Why use multi-statement-act here: the three invocations and the flush are one table-order contract.
test("createFormatterTally orders oxfmt between prettier and dotnet-format", async () => {
    // Arrange
    const { lines, timings } = collector();
    const readings = [0, 1, 10, 15, 20, 30];
    const tally = createFormatterTally({
        clock: { monotonicNow: () => readings.shift()! },
    });

    // Act
    await tally.time({ id: "dotnet-format", fn: () => 1 });
    await tally.time({ id: "oxfmt", fn: () => 2 });
    await tally.time({ id: "prettier", fn: () => 3 });
    tally.flush({ timings, mode: "no-fix" });

    // Assert
    assert.deepEqual(lines, [
        "defined: timing formatter/no-fix/prettier 10ms",
        "defined: timing formatter/no-fix/oxfmt 5ms",
        "defined: timing formatter/no-fix/dotnet-format 1ms",
    ]);
});

test("createFormatterTally flush writes nothing when no formatter was timed", () => {
    // Arrange
    const { lines, timings } = collector();
    const tally = createFormatterTally({
        clock: {
            monotonicNow: () => {
                throw new Error("clock must not be read");
            },
        },
    });

    // Act
    tally.flush({ timings, mode: "fix" });

    // Assert
    assert.deepEqual(lines, []);
});
