// Tests for core/regex-escape.mts: the one shared escaper for interpolated data.
// Run: node --test runtime/core/regex-escape.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { escapeRegex, identifierPattern } from "./regex-escape.mts";

// Why use property here: each row is a distinct metacharacter with its own
// meaning, not a swept numeric range; a generator would prove less about the
// exact pairing than the table does.
const METACHARACTERS: ReadonlyArray<readonly [string, string]> = [
    [".", String.raw`\.`],
    ["*", String.raw`\*`],
    ["+", String.raw`\+`],
    ["?", String.raw`\?`],
    ["^", String.raw`\^`],
    ["$", String.raw`\$`],
    ["{", String.raw`\{`],
    ["}", String.raw`\}`],
    ["(", String.raw`\(`],
    [")", String.raw`\)`],
    ["|", String.raw`\|`],
    ["[", String.raw`\[`],
    ["]", String.raw`\]`],
    ["\\", "\\\\"],
];

for (const [value, escaped] of METACHARACTERS) {
    test(`escapes ${value}`, () => {
        // Act
        const result = escapeRegex(value);

        // Assert
        assert.equal(result, escaped);
    });
}

// Why not use property here: fixed regex metacharacter samples, not a law
const LITERALS = [
    "a.b",
    "a+b",
    "[x]",
    "$",
    String.raw`a\b`,
    "(x)",
    "^$",
    "a|b",
];

for (const value of LITERALS) {
    test(`an escaped ${value} matches itself exactly`, () => {
        // Act
        const pattern = new RegExp(`^${escapeRegex(value)}$`, "u");

        // Assert
        assert.ok(pattern.test(value));
        assert.ok(!pattern.test(`${value}x`));
    });
}

test("leaves ordinary text unchanged", () => {
    // Act
    const result = escapeRegex("readFile");

    // Assert
    assert.equal(result, "readFile");
});

test("an empty value stays empty", () => {
    // Act
    const result = escapeRegex("");

    // Assert
    assert.equal(result, "");
});

// Why use property here: each row is a distinct identifier shape (`$` at the
// start, middle or end), not a swept range; a table states the pair exactly.
const IDENTIFIER_HITS: ReadonlyArray<readonly [string, string]> = [
    ["name", "const name = 1;"],
    ["$rows", "const $rows = 1;"],
    ["rows$", "const rows$ = 1;"],
    ["a$b", "const a$b = 1;"],
    ["name", "repo.name(1);"],
];

for (const [value, text] of IDENTIFIER_HITS) {
    test(`an identifier pattern for ${value} matches it in ${text}`, () => {
        // Act
        const pattern = new RegExp(identifierPattern(value), "u");

        // Assert
        assert.ok(pattern.test(text));
    });
}

// Why use property here: each row is a different way the same name appears as a
// substring of a longer identifier, and each must stay unmatched.
const IDENTIFIER_MISSES: ReadonlyArray<readonly [string, string]> = [
    ["name", "const surname = 1;"],
    ["name", "const namex = 1;"],
    ["name", "const $name = 1;"],
    ["$rows", "const rows = 1;"],
    ["rows", "const $rows = 1;"],
    ["rows", "const rows$ = 1;"],
];

for (const [value, text] of IDENTIFIER_MISSES) {
    test(`an identifier pattern for ${value} does not match ${text}`, () => {
        // Act
        const pattern = new RegExp(identifierPattern(value), "u");

        // Assert
        assert.ok(!pattern.test(text));
    });
}

test("an identifier pattern escapes a name carrying a metacharacter", () => {
    // Act — `$` is both an identifier character and a regex anchor.
    const pattern = new RegExp(identifierPattern("$rows"), "u");

    // Assert
    assert.ok(pattern.test("const $rows = 1;"));
    assert.ok(!pattern.test("const rows = 1;"));
});
