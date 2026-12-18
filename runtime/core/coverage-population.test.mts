// Tests for runtime/core/coverage-population.mts: the source population a
// coverage report must contain. Pure; no report command needed.
// Run: node --test runtime/core/coverage-population.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    missingSourceFiles,
    populationFailure,
    sourcePopulation,
    sourceSelectorsMatchNothing,
} from "./coverage-population.mts";

const TRACKED = [
    "src/a.mts",
    "src/nested/b.mts",
    "src/generated/c.mts",
    "tests/a.test.mts",
    "README.md",
];

test("sourcePopulation keeps tracked files matching a source selector", () => {
    // Act
    const population = sourcePopulation({
        trackedFiles: TRACKED,
        source: ["src/**/*.mts"],
    });

    // Assert
    assert.deepEqual(population, [
        "src/a.mts",
        "src/nested/b.mts",
        "src/generated/c.mts",
    ]);
});

test("sourcePopulation drops a file matching an exclusion", () => {
    // Act
    const population = sourcePopulation({
        trackedFiles: TRACKED,
        source: ["src/**/*.mts"],
        exclude: ["src/generated/**"],
    });

    // Assert
    assert.deepEqual(population, ["src/a.mts", "src/nested/b.mts"]);
});

test("sourcePopulation ignores a selector that matches no tracked file", () => {
    // Act
    const population = sourcePopulation({
        trackedFiles: TRACKED,
        source: ["missing/**"],
    });

    // Assert
    assert.deepEqual(population, []);
});

test("sourceSelectorsMatchNothing is true for a stale selector", () => {
    // Act & Assert
    assert.equal(
        sourceSelectorsMatchNothing({
            trackedFiles: TRACKED,
            source: ["missing/**"],
        }),
        true,
    );
});

test("sourceSelectorsMatchNothing is false when a selector matches", () => {
    // Act & Assert
    assert.equal(
        sourceSelectorsMatchNothing({
            trackedFiles: TRACKED,
            source: ["src/a.mts"],
        }),
        false,
    );
});

test("missingSourceFiles names every population file absent from the report", () => {
    // Act
    const missing = missingSourceFiles({
        population: ["src/a.mts", "src/nested/b.mts"],
        reportFiles: ["src/a.mts"],
    });

    // Assert
    assert.deepEqual(missing, ["src/nested/b.mts"]);
});

test("missingSourceFiles is empty when the report contains the population", () => {
    // Act
    const missing = missingSourceFiles({
        population: ["src/a.mts"],
        reportFiles: ["src/a.mts", "src/extra.mts"],
    });

    // Assert
    assert.deepEqual(missing, []);
});

test("populationFailure names one absent file in the singular", () => {
    // Arrange
    const input = {
        ecosystem: "node" as const,
        trackedFiles: TRACKED,
        source: ["src/**/*.mts"],
        reportFiles: ["src/a.mts", "src/nested/b.mts"],
        absentMessage: "Add the file to the report.",
    };

    // Act
    const failure = populationFailure(input);

    // Assert
    assert.equal(
        failure?.notice,
        "node-coverage: 1 source file is absent from the report",
    );
});

test("populationFailure names several absent files in the plural", () => {
    // Arrange
    const input = {
        ecosystem: "node" as const,
        trackedFiles: TRACKED,
        source: ["src/**/*.mts"],
        reportFiles: ["src/a.mts"],
        absentMessage: "Add the file to the report.",
    };

    // Act
    const failure = populationFailure(input);

    // Assert
    assert.equal(
        failure?.notice,
        "node-coverage: 2 source files are absent from the report",
    );
});
