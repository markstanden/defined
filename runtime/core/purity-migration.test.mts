// Tests for core/purity-migration.mts: which migrations the purity step stages.
// Run: node --test runtime/core/purity-migration.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import type { LegacyMigration } from "../lib/config.mts";
import { purityMigrations } from "./purity-migration.mts";

function migration(rule: string): LegacyMigration {
    return {
        rule,
        from: "off",
        to: "on",
        owner: "Mark",
        ticket: "#1",
        due: "2027-01-01",
    };
}

test("purityMigrations keeps the gated purity rules in declared order", () => {
    // Arrange
    const migrations = [
        migration("defined/adapter-surface"),
        migration("defined/effect-adapter"),
    ];

    // Act
    const selected = purityMigrations(migrations);

    // Assert
    assert.deepEqual(
        selected.map((entry) => entry.rule),
        ["defined/adapter-surface", "defined/effect-adapter"],
    );
});

test("purityMigrations drops a house, coverage or boundary migration", () => {
    // Arrange
    const migrations = [
        migration("house/no-boolean-flag"),
        migration("coverage.fileMinimums.line"),
        migration("defined/import-boundary"),
    ];

    // Act
    const selected = purityMigrations(migrations);

    // Assert
    assert.deepEqual(selected, []);
});

test("purityMigrations returns nothing when no migrations are declared", () => {
    // Act
    const selected = purityMigrations(undefined);

    // Assert
    assert.deepEqual(selected, []);
});
