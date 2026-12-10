// Tests for lib/eslint-migration.mts: the per-finding base set an ESLint
// toggle migration stages. Pure: no filesystem, no process, no clock.
// Run: node --test runtime/lib/eslint-migration.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import type { LegacyMigration } from "./config.mts";
import {
    applyEslintMigrations,
    findingKey,
    houseMigrations,
} from "./eslint-migration.mts";

function migration(rule = "house/no-boolean-flag"): LegacyMigration {
    return {
        rule,
        from: "off",
        to: "on",
        owner: "mark",
        ticket: "#200",
        due: "2026-12-31",
    };
}

const TODAY = "2026-12-10";

function finding({
    file = "src/a.mts",
    line = 3,
    column = 11,
    rule = "house/no-boolean-flag",
}: {
    file?: string;
    line?: number;
    column?: number;
    rule?: string;
} = {}) {
    return { file, line, column, rule, message: "boolean parameter" };
}

test("findingKey names the file, line, column and rule", () => {
    // Act
    const key = findingKey(finding());

    // Assert
    assert.equal(key, "src/a.mts:3:11:house/no-boolean-flag");
});

test("houseMigrations keeps only house rule toggles", () => {
    // Arrange
    const coverage = migration("coverage.fileMinimums.line");
    const booleanFlag = migration();
    const optional = migration("house/optional-spread-duplication");

    // Act
    const selected = houseMigrations([coverage, booleanFlag, optional]);

    // Assert
    assert.deepEqual(
        selected.map((entry) => entry.rule),
        ["house/no-boolean-flag", "house/optional-spread-duplication"],
    );
});

test("a finding present at the base is grandfathered", () => {
    // Arrange
    const base = [finding()];
    const working = [finding()];

    // Act
    const outcome = applyEslintMigrations({
        findings: working,
        baseFindings: base,
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(outcome.findings, []);
    assert.deepEqual(outcome.stale, []);
    assert.deepEqual(
        outcome.statuses.map((status) => status.grandfathered),
        [1],
    );
});

test("the same finding on a new line fails", () => {
    // Arrange
    const base = [finding({ line: 3 })];

    // Act
    const outcome = applyEslintMigrations({
        findings: [finding({ line: 9 })],
        baseFindings: base,
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(
        outcome.findings.map((entry) => entry.line),
        [9],
    );
    assert.deepEqual(
        outcome.stale.map((entry) => entry.rule),
        ["house/no-boolean-flag"],
        "the base finding is gone, so the migration has no gap left",
    );
});

test("a finding in a new file fails", () => {
    // Arrange
    const base = [finding({ file: "src/old.mts" })];

    // Act
    const outcome = applyEslintMigrations({
        findings: [finding({ file: "src/new.mts" })],
        baseFindings: base,
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(
        outcome.findings.map((entry) => entry.file),
        ["src/new.mts"],
    );
});

test("a finding for an un-migrated rule always fails", () => {
    // Act
    const outcome = applyEslintMigrations({
        findings: [finding({ rule: "house/regex-density" })],
        baseFindings: [],
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(
        outcome.findings.map((entry) => entry.rule),
        ["house/regex-density"],
    );
});

test("a past-due migration grandfathers nothing", () => {
    // Arrange
    const entry = migration();
    entry.due = "2026-12-09";

    // Act
    const outcome = applyEslintMigrations({
        findings: [finding()],
        baseFindings: [finding()],
        migrations: [entry],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(outcome.findings, [finding()]);
    assert.equal(outcome.statuses[0]?.pastDue, true);
});

test("a migration with no matching working finding is stale", () => {
    // Act
    const outcome = applyEslintMigrations({
        findings: [],
        baseFindings: [finding()],
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(
        outcome.stale.map((entry) => entry.rule),
        ["house/no-boolean-flag"],
    );
});

test("a narrowed run leaves a remaining gap to a whole-scope run", () => {
    // Act
    const outcome = applyEslintMigrations({
        findings: [],
        baseFindings: [finding()],
        migrations: [migration()],
        today: TODAY,
        scope: "narrowed",
    });

    // Assert
    assert.deepEqual(
        outcome.stale,
        [],
        "a scoped run cannot prove the remaining debt is gone",
    );
});

test("a migration with no base finding is stale on a narrowed run", () => {
    // Act
    const outcome = applyEslintMigrations({
        findings: [],
        baseFindings: [],
        migrations: [migration()],
        today: TODAY,
        scope: "narrowed",
    });

    // Assert
    assert.deepEqual(
        outcome.stale.map((entry) => entry.rule),
        ["house/no-boolean-flag"],
    );
});

test("a migration with one remaining base finding is not stale", () => {
    // Arrange
    const first = finding({ line: 3 });
    const second = finding({ line: 20 });

    // Act
    const outcome = applyEslintMigrations({
        findings: [first],
        baseFindings: [first, second],
        migrations: [migration()],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(outcome.stale, []);
    assert.equal(outcome.statuses[0]?.grandfathered, 1);
});

test("two house migrations are judged independently", () => {
    // Arrange
    const flag = migration();
    const spread = migration("house/optional-spread-duplication");

    // Act
    const outcome = applyEslintMigrations({
        findings: [{ ...finding(), rule: "house/optional-spread-duplication" }],
        baseFindings: [
            finding(),
            { ...finding(), rule: "house/optional-spread-duplication" },
        ],
        migrations: [flag, spread],
        today: TODAY,
    });

    // Assert
    assert.deepEqual(
        outcome.stale.map((entry) => entry.rule),
        ["house/no-boolean-flag"],
    );
    assert.deepEqual(
        outcome.findings.map((entry) => entry.rule),
        [],
    );
});
