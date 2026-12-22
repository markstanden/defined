// Tests for core/config-parse.mts: the pure half of the `.defined.json` reader.
// Run: node --test runtime/core/config-parse.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { parseConfigText } from "./config-parse.mts";

/** One raw `.defined.json` text for a parse test. */
function configText(config: Record<string, unknown>): string {
    return JSON.stringify(config);
}

/** A single migration declaration with its boilerplate filled in. */
function migrationText(entry: Record<string, unknown>): string {
    return configText({
        legacyCodebase: {
            migrations: [
                {
                    owner: "mark",
                    ticket: "#123",
                    due: "2026-12-31",
                    ...entry,
                },
            ],
        },
    });
}

/** Assert that parsing the given text throws matching `re`. */
function assertParseRejects(content: string, re: RegExp): void {
    assert.throws(() => parseConfigText({ content }), re);
}

test("parseConfigText rejects a non-string node package dir", () => {
    // Arrange
    const content = configText({
        node: {
            packages: [{ dir: 42, checks: [{ name: "t", command: "true" }] }],
        },
    });

    // Act & Assert
    assertParseRejects(
        content,
        /\.defined\.json: "node\.packages\[0\]\.dir" must be a string/u,
    );
});

// Why not use property here: these are two fixed boundary spellings of a
// path segment, not a law over arbitrary strings.
for (const selector of [".", ".."]) {
    test(`parseConfigText rejects the purity selector ${JSON.stringify(selector)}`, () => {
        // Arrange
        const content = configText({ purity: { pureModules: [selector] } });

        // Act & Assert
        assertParseRejects(
            content,
            /"purity\.pureModules\[0\]" must be a repo-relative path or glob/u,
        );
    });
}

for (const formatter of ["prettier", "oxfmt"] as const) {
    test(`parseConfigText preserves the ${formatter} formatter`, () => {
        // Arrange
        const content = configText({ formatter });

        // Act
        const config = parseConfigText({ content });

        // Assert
        assert.equal(config.formatter, formatter);
    });
}

test("parseConfigText rejects an unknown formatter", () => {
    // Arrange
    const content = configText({ formatter: "biome" });

    // Act & Assert
    assertParseRejects(content, /"formatter" must be "prettier" or "oxfmt"/u);
});

test("parseConfigText rejects a null formatter", () => {
    // Arrange
    const content = configText({ formatter: null });

    // Act & Assert
    assertParseRejects(content, /"formatter" must be "prettier" or "oxfmt"/u);
});

test("parseConfigText rejects a boolean formatter", () => {
    // Arrange
    const content = configText({ formatter: true });

    // Act & Assert
    assertParseRejects(content, /"formatter" must be "prettier" or "oxfmt"/u);
});

test("parseConfigText preserves a true eslint requireJsdoc", () => {
    // Arrange
    const content = configText({ eslint: { requireJsdoc: true } });

    // Act
    const config = parseConfigText({ content });

    // Assert
    assert.deepEqual(config.eslint, { requireJsdoc: true });
});

test("parseConfigText preserves a false eslint requireJsdoc", () => {
    // Arrange
    const content = configText({ eslint: { requireJsdoc: false } });

    // Act
    const config = parseConfigText({ content });

    // Assert
    assert.deepEqual(config.eslint, { requireJsdoc: false });
});

test("parseConfigText rejects a non-boolean eslint requireJsdoc", () => {
    // Arrange
    const content = configText({ eslint: { requireJsdoc: "yes" } });

    // Act & Assert
    assertParseRejects(content, /"eslint\.requireJsdoc" must be a boolean/u);
});

test("parseConfigText accepts an off-to-on gate toggle migration", () => {
    // Arrange
    const content = migrationText({
        rule: "house/no-boolean-flag",
        from: "off",
        to: "on",
    });

    // Act
    const config = parseConfigText({ content });

    // Assert
    assert.deepEqual(config.legacyCodebase?.migrations, [
        {
            rule: "house/no-boolean-flag",
            from: "off",
            to: "on",
            owner: "mark",
            ticket: "#123",
            due: "2026-12-31",
        },
    ]);
});

test("parseConfigText rejects an empty effects allow map", () => {
    // Arrange
    const content = configText({
        purity: { effects: { scope: ["lib/**"], allow: {} } },
    });

    // Act & Assert
    assertParseRejects(
        content,
        /"purity\.effects\.allow" must be a non-empty object/u,
    );
});

test("parseConfigText rejects a non-numeric migration from", () => {
    // Arrange
    const content = migrationText({
        rule: "coverage.fileMinimums.line",
        from: "90",
        to: 100,
    });

    // Act & Assert
    assertParseRejects(content, /needs integer "from" and "to" values/u);
});

test("parseConfigText rejects a non-numeric migration to", () => {
    // Arrange
    const content = migrationText({
        rule: "coverage.fileMinimums.line",
        from: 90,
        to: "100",
    });

    // Act & Assert
    assertParseRejects(content, /needs integer "from" and "to" values/u);
});

test("parseConfigText rejects a fractional migration from", () => {
    // Arrange
    const content = migrationText({
        rule: "coverage.fileMinimums.line",
        from: 90.5,
        to: 100,
    });

    // Act & Assert
    assertParseRejects(content, /needs integer "from" and "to" values/u);
});

test("parseConfigText rejects a fractional migration to", () => {
    // Arrange
    const content = migrationText({
        rule: "coverage.fileMinimums.line",
        from: 90,
        to: 100.5,
    });

    // Act & Assert
    assertParseRejects(content, /needs integer "from" and "to" values/u);
});

test("parseConfigText rejects a negative from in a higher migration", () => {
    // Arrange
    const content = migrationText({
        rule: "coverage.fileMinimums.line",
        from: -1,
        to: 0,
    });

    // Act & Assert
    assertParseRejects(content, /"from" and "to" must be integers 0–100/u);
});

test("parseConfigText rejects a higher migration past 100", () => {
    // Arrange
    const content = migrationText({
        rule: "coverage.fileMinimums.line",
        from: 100,
        to: 101,
    });

    // Act & Assert
    assertParseRejects(content, /"from" and "to" must be integers 0–100/u);
});

test("parseConfigText rejects a negative to in a lower migration", () => {
    // Arrange
    const content = migrationText({
        rule: "eslint.complexityMax",
        from: 10,
        to: -1,
    });

    // Act & Assert
    assertParseRejects(
        content,
        /"from" and "to" must be integers 0–9007199254740991/u,
    );
});

test("parseConfigText rejects a lower migration past the safe integer limit", () => {
    // Arrange
    const content = migrationText({
        rule: "eslint.complexityMax",
        from: 9007199254740992,
        to: 10,
    });

    // Act & Assert
    assertParseRejects(
        content,
        /"from" and "to" must be integers 0–9007199254740991/u,
    );
});

test("parseConfigText accepts a higher migration at the 0–100 bounds", () => {
    // Arrange
    const content = migrationText({
        rule: "coverage.fileMinimums.line",
        from: 0,
        to: 100,
    });

    // Act
    const config = parseConfigText({ content });

    // Assert
    assert.deepEqual(config.legacyCodebase?.migrations, [
        {
            rule: "coverage.fileMinimums.line",
            from: 0,
            to: 100,
            owner: "mark",
            ticket: "#123",
            due: "2026-12-31",
        },
    ]);
});

test("parseConfigText accepts a lower migration at the 0–9007199254740991 bounds", () => {
    // Arrange
    const content = migrationText({
        rule: "eslint.complexityMax",
        from: 9007199254740991,
        to: 0,
    });

    // Act
    const config = parseConfigText({ content });

    // Assert
    assert.deepEqual(config.legacyCodebase?.migrations, [
        {
            rule: "eslint.complexityMax",
            from: 9007199254740991,
            to: 0,
            owner: "mark",
            ticket: "#123",
            due: "2026-12-31",
        },
    ]);
});
