// Tests for lib/property-seed.mts: the per-package property seed channel.
// Run: node --test runtime/lib/property-seed.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { PROPERTY_SEED } from "./property-seed.mts";

test("PROPERTY_SEED_IsAResolvedNonNegativeInteger", () => {
    // Act
    const seed = PROPERTY_SEED;

    // Assert
    assert.ok(Number.isInteger(seed));
    assert.ok(seed >= 0);
});
