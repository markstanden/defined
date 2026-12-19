// Tests for core/timings.mts: timing-channel line formatting and measurement.
// Run: node --test runtime/core/timings.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { createTimings, measure, type Timings } from "./timings.mts";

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
