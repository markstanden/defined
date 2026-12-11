// Tests for lib/regex-escape.mts: the one shared escaper for interpolated data.
// Run: node --test runtime/lib/regex-escape.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { escapeRegex } from "./regex-escape.mts";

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
