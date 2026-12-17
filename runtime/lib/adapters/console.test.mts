// Tests for runtime/lib/adapters/console.mts: the ConsoleHost port and node adapter.
// Run: node --test runtime/lib/adapters/console.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { error, log } from "./console.mts";

// Why use debug-output here: the ConsoleHost adapter's contract is console output; the test stubs console.log and restores it.
test("log writes the line to stdout", () => {
    // Arrange
    const original = console.log;
    const lines: unknown[][] = [];
    console.log = ((...args: unknown[]) => {
        lines.push(args);
    }) as typeof console.log;
    try {
        // Act
        log({ line: "hello" });

        // Assert
        assert.deepEqual(lines, [["hello"]]);
    } finally {
        console.log = original;
    }
});

// Why use debug-output here: the ConsoleHost adapter's contract is console output; the test stubs console.error and restores it.
test("error writes the line to stderr", () => {
    // Arrange
    const original = console.error;
    const lines: unknown[][] = [];
    console.error = ((...args: unknown[]) => {
        lines.push(args);
    }) as typeof console.error;
    try {
        // Act
        error({ line: "broken" });

        // Assert
        assert.deepEqual(lines, [["broken"]]);
    } finally {
        console.error = original;
    }
});
