// Tests for core/test-review/line-index.mts: per-source offset and line lookups.
// Run: node --test runtime/core/test-review/line-index.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { createLineIndex } from "./line-index.mts";

const LINES = ["first", "second", "third"] as const;
const CONTENT = LINES.join("\n");

// Why not use property here: fixed line-boundary offsets, not a law
const OFFSET_CASES = [
    { name: "the start of line 1", offset: 0, line: 1 },
    { name: "inside line 1", offset: 4, line: 1 },
    { name: "the newline ending line 1", offset: 5, line: 1 },
    { name: "the start of line 2", offset: 6, line: 2 },
    { name: "inside line 3", offset: CONTENT.length - 1, line: 3 },
    { name: "the end of the content", offset: CONTENT.length, line: 3 },
    {
        name: "past the end of the content",
        offset: CONTENT.length + 5,
        line: 3,
    },
    { name: "a negative offset", offset: -1, line: 1 },
];

for (const row of OFFSET_CASES) {
    test(`lineAt maps ${row.name} to line ${row.line}`, () => {
        // Arrange
        const index = createLineIndex({ content: CONTENT });

        // Act & Assert
        assert.equal(index.lineAt(row.offset), row.line);
    });
}

test("lineAt counts the trailing empty line of a newline-terminated source", () => {
    // Arrange
    const index = createLineIndex({ content: "first\n" });

    // Act & Assert
    assert.equal(index.lineAt(6), 2);
});

test("line returns the text of 1-based lines and empty past the source", () => {
    // Arrange
    const index = createLineIndex({ content: CONTENT });

    // Act & Assert
    assert.deepEqual(
        [index.line(1), index.line(3), index.line(0), index.line(4)],
        ["first", "third", "", ""],
    );
});

test("an empty source maps its zero offset to line 1", () => {
    // Arrange
    const index = createLineIndex({ content: "" });

    // Act & Assert
    assert.equal(index.lineAt(0), 1);
});

test("an empty source has one empty line and returns empty text", () => {
    // Arrange
    const index = createLineIndex({ content: "" });

    // Act & Assert
    assert.deepEqual([index.lines, index.line(1)], [[""], ""]);
});
