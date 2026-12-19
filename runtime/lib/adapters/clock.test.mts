// Tests for runtime/lib/adapters/clock.mts: the Clock port and node adapter.
// Run: node --test runtime/lib/adapters/clock.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { monotonicNow, now, todayIso } from "./clock.mts";

test("now returns the current instant", (t) => {
    // Arrange
    t.mock.timers.enable({
        apis: ["Date"],
        now: new Date("2026-01-02T03:04:05Z"),
    });

    // Act
    const instant = now();

    // Assert
    assert.equal(instant.toISOString(), "2026-01-02T03:04:05.000Z");
});

test("monotonicNow reads performance.now milliseconds", (t) => {
    // Arrange
    t.mock.method(performance, "now", () => 12.5);

    // Act
    const elapsed = monotonicNow();

    // Assert
    assert.equal(elapsed, 12.5);
});

const TODAY_CASES = [
    {
        label: "a UTC date",
        instant: "2026-12-17T23:59:59Z",
        expected: "2026-12-17",
    },
    {
        label: "the UTC year boundary",
        instant: "2027-01-01T00:00:00Z",
        expected: "2027-01-01",
    },
];

for (const row of TODAY_CASES) {
    test(`todayIso formats ${row.label}`, (t) => {
        // Arrange
        t.mock.timers.enable({
            apis: ["Date"],
            now: new Date(row.instant),
        });

        // Act & Assert
        assert.equal(todayIso(), row.expected);
    });
}
