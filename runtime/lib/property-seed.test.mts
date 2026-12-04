// Tests for lib/property-seed.mts: the per-package property seed channel.
// Run: node --test runtime/lib/property-seed.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { PROPERTY_PIN, PROPERTY_SEED, resolveSeed } from "./property-seed.mts";

test("resolveSeed_WithAnOverride_ReturnsTheOverrideNumber", () => {
    // Act
    const seed = resolveSeed({
        env: { PROPERTY_SEED: "42" },
        random: () => 0.5,
    });

    // Assert
    assert.equal(seed, 42);
});

test("resolveSeed_WithAZeroOverride_ReturnsZero", () => {
    // Act
    const seed = resolveSeed({
        env: { PROPERTY_SEED: "0" },
        random: () => 0.5,
    });

    // Assert
    assert.equal(seed, 0);
});

test("resolveSeed_WithAnEmptyOverride_Throws", () => {
    // Act & Assert — empty is malformed, not "unset".
    assert.throws(
        () => resolveSeed({ env: { PROPERTY_SEED: "" }, random: () => 0.5 }),
        /PROPERTY_SEED must be a non-negative integer/u,
    );
});

// Why use assertion-in-loop here: the loop walks one table of malformed
// overrides, and each row's value is the assertion message.
test("resolveSeed_WithAMalformedOverride_Throws", () => {
    // Arrange
    const malformed = ["abc", "-1", "1.5"];

    // Act & Assert
    for (const value of malformed) {
        assert.throws(
            () =>
                resolveSeed({
                    env: { PROPERTY_SEED: value },
                    random: () => 0.5,
                }),
            /PROPERTY_SEED/u,
            value,
        );
    }
});

test("resolveSeed_WithAnOverrideOnContinuousIntegration_PrefersTheOverride", () => {
    // Act
    const seed = resolveSeed({
        env: { CI: "true", PROPERTY_SEED: "7" },
        random: () => 0.5,
    });

    // Assert
    assert.equal(seed, 7);
});

test("resolveSeed_OnContinuousIntegration_UsesTheCommittedPin", () => {
    // Act
    const seed = resolveSeed({ env: { CI: "true" }, random: () => 0.5 });

    // Assert
    assert.equal(seed, PROPERTY_PIN);
});

test("resolveSeed_OnAzurePipelines_UsesTheCommittedPin", () => {
    // Act
    const seed = resolveSeed({ env: { TF_BUILD: "True" }, random: () => 0.5 });

    // Assert
    assert.equal(seed, PROPERTY_PIN);
});

test("resolveSeed_Locally_MapsTheRandomDrawIntoTheSeedRange", () => {
    // Arrange
    const draws = [0, 0.5, 0.999999999];

    // Act
    const seeds = draws.map((draw) =>
        resolveSeed({ env: {}, random: () => draw }),
    );

    // Assert
    assert.deepEqual(
        seeds,
        draws.map((draw) => Math.floor(draw * 0x7fffffff)),
    );
    assert.ok(seeds.every((seed) => Number.isInteger(seed)));
    assert.ok(seeds.every((seed) => seed >= 0));
});

test("resolveSeed_WithSuccessiveLocalDraws_RotatesTheSeed", () => {
    // Arrange
    const first = resolveSeed({ env: {}, random: () => 0.1 });

    // Act
    const second = resolveSeed({ env: {}, random: () => 0.9 });

    // Assert
    assert.notEqual(first, second);
});

test("PROPERTY_SEED_IsAResolvedNonNegativeInteger", () => {
    // Act
    const seed = PROPERTY_SEED;

    // Assert
    assert.ok(Number.isInteger(seed));
    assert.ok(seed >= 0);
});
