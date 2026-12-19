// Tests for runtime/lib/adapters/random.mts: the Random port and node adapter.
// Run: node --test runtime/lib/adapters/random.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { random } from "./random.mts";

// Why use ambient-environment here: the adapter forwards to Math.random; the test pins it and restores it.
// Why use randomness here: the Random adapter test stubs Math.random to prove the wrapper forwards the draw.
test("random returns the value drawn from Math.random", () => {
    // Arrange
    const original = Math.random;
    Math.random = () => 0.42;
    try {
        // Act
        const value = random();

        // Assert
        assert.equal(value, 0.42);
    } finally {
        Math.random = original;
    }
});
