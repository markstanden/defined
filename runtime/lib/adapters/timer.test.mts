// Tests for runtime/lib/adapters/timer.mts: the Timer port and node adapter.
// Run: node --test runtime/lib/adapters/timer.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { interval } from "./timer.mts";

test("interval invokes the callback on every period", (t) => {
    // Arrange
    t.mock.timers.enable({ apis: ["setInterval"] });
    let calls = 0;
    const handle = interval({
        callback: () => {
            calls += 1;
        },
        ms: 5,
    });
    try {
        // Act
        t.mock.timers.tick(10);

        // Assert
        assert.equal(calls, 2);
    } finally {
        handle.stop();
        t.mock.timers.reset();
    }
});

test("interval does not fire after its handle stops", (t) => {
    // Arrange
    t.mock.timers.enable({ apis: ["setInterval"] });
    let calls = 0;
    const handle = interval({
        callback: () => {
            calls += 1;
        },
        ms: 5,
    });
    handle.stop();
    try {
        // Act
        t.mock.timers.tick(5);

        // Assert
        assert.equal(calls, 0);
    } finally {
        t.mock.timers.reset();
    }
});

test("interval handle reports its unref state", () => {
    // Arrange
    const handle = interval({ callback: () => {}, ms: 60_000 });
    try {
        // Act
        handle.unref();

        // Assert
        assert.equal(handle.hasRef(), false);
    } finally {
        handle.stop();
    }
});
