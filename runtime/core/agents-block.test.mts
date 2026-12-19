// Tests for core/agents-block.mts: managed AGENTS.md block decisions.
// Run: node --test runtime/core/agents-block.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    BLOCK_END,
    BLOCK_START,
    extractMarkedBlock,
    markedBlockStatus,
    upsertMarkedBlock,
} from "./agents-block.mts";

const BLOCK = [
    BLOCK_START,
    "House standards index: https://github.com/markstanden/defined",
    BLOCK_END,
].join("\n");

const CORRUPT_MESSAGE =
    "/repo/AGENTS.md has a half-written or out-of-order defined block — resolve by hand, do not rerun";

test("extractMarkedBlock returns the marked span", () => {
    // Arrange
    const text = `lead-in\n${BLOCK}\ntrailing\n`;

    // Act
    const block = extractMarkedBlock({ text, templatePath: "/template.md" });

    // Assert
    assert.equal(block, BLOCK);
});

test("extractMarkedBlock throws when the end marker is missing", () => {
    // Arrange
    const text = `only ${BLOCK_START} here\n`;

    // Act & Assert
    assert.throws(
        () => extractMarkedBlock({ text, templatePath: "/template.md" }),
        new Error(
            `template /template.md must contain ${BLOCK_START} before ${BLOCK_END}`,
        ),
    );
});

test("extractMarkedBlock throws when the start marker is missing", () => {
    // Arrange
    const text = `only ${BLOCK_END} here\n`;

    // Act & Assert
    assert.throws(
        () => extractMarkedBlock({ text, templatePath: "/template.md" }),
        new Error(
            `template /template.md must contain ${BLOCK_START} before ${BLOCK_END}`,
        ),
    );
});

test("extractMarkedBlock throws when markers are out of order", () => {
    // Arrange
    const text = `${BLOCK_END}\n${BLOCK_START}\n`;

    // Act & Assert
    assert.throws(
        () => extractMarkedBlock({ text, templatePath: "/template.md" }),
        new Error(
            `template /template.md must contain ${BLOCK_START} before ${BLOCK_END}`,
        ),
    );
});

test("upsertMarkedBlock creates the block when the file is absent", () => {
    // Act
    const next = upsertMarkedBlock({
        existing: "",
        filePath: "/repo/AGENTS.md",
        block: BLOCK,
    });

    // Assert
    assert.equal(next, BLOCK);
});

test("upsertMarkedBlock appends the block to unmarked content", () => {
    // Arrange
    const mine = "# Project\n\nSome private conventions.\n";

    // Act
    const next = upsertMarkedBlock({
        existing: mine,
        filePath: "/repo/AGENTS.md",
        block: BLOCK,
    });

    // Assert
    assert.equal(next, `${mine}${BLOCK}`);
});

test("upsertMarkedBlock separates the block from content without a trailing newline", () => {
    // Act
    const next = upsertMarkedBlock({
        existing: "no trailing newline",
        filePath: "/repo/AGENTS.md",
        block: BLOCK,
    });

    // Assert
    assert.equal(next, `no trailing newline\n${BLOCK}`);
});

test("upsertMarkedBlock replaces only the marked span", () => {
    // Arrange
    const before = "# Project\n\nI own this bit.\n";
    const after = "\nCopyright: me.\n";
    const existing = `${before}${BLOCK}${after}`;
    const replacement = [
        BLOCK_START,
        "Newer standards pointer.",
        BLOCK_END,
    ].join("\n");

    // Act
    const next = upsertMarkedBlock({
        existing,
        filePath: "/repo/AGENTS.md",
        block: replacement,
    });

    // Assert
    assert.equal(next, `${before}${replacement}${after}`);
});

test("upsertMarkedBlock throws on a half-written block", () => {
    // Arrange
    const existing = `${BLOCK_END} without its start\n`;

    // Act & Assert
    assert.throws(
        () =>
            upsertMarkedBlock({
                existing,
                filePath: "/repo/AGENTS.md",
                block: BLOCK,
            }),
        new Error(CORRUPT_MESSAGE),
    );
});

test("upsertMarkedBlock throws when the end marker is missing", () => {
    // Arrange
    const existing = `${BLOCK_START} without its end\n`;

    // Act & Assert
    assert.throws(
        () =>
            upsertMarkedBlock({
                existing,
                filePath: "/repo/AGENTS.md",
                block: BLOCK,
            }),
        new Error(CORRUPT_MESSAGE),
    );
});

test("upsertMarkedBlock throws when markers are out of order", () => {
    // Arrange
    const existing = `${BLOCK_END}\n${BLOCK_START}\n`;

    // Act & Assert
    assert.throws(
        () =>
            upsertMarkedBlock({
                existing,
                filePath: "/repo/AGENTS.md",
                block: BLOCK,
            }),
        new Error(CORRUPT_MESSAGE),
    );
});

test("markedBlockStatus reports absent for empty text", () => {
    // Act
    const status = markedBlockStatus({ existing: "", block: BLOCK });

    // Assert
    assert.equal(status, "absent");
});

test("markedBlockStatus reports absent for unmarked content", () => {
    // Act
    const status = markedBlockStatus({
        existing: "# Project\n\nMine.\n",
        block: BLOCK,
    });

    // Assert
    assert.equal(status, "absent");
});

test("markedBlockStatus reports present when the block matches", () => {
    // Act
    const status = markedBlockStatus({ existing: BLOCK, block: BLOCK });

    // Assert
    assert.equal(status, "present");
});

test("markedBlockStatus reports present when project content surrounds the block", () => {
    // Arrange
    const existing = `# Project\n\n${BLOCK}\n\nMine.\n`;

    // Act
    const status = markedBlockStatus({ existing, block: BLOCK });

    // Assert
    assert.equal(status, "present");
});

test("markedBlockStatus reports drift when the block differs", () => {
    // Arrange
    const drifted = [BLOCK_START, "Out-of-date pointer.", BLOCK_END].join("\n");

    // Act
    const status = markedBlockStatus({ existing: drifted, block: BLOCK });

    // Assert
    assert.equal(status, "drift");
});

test("markedBlockStatus reports corrupt when a marker is missing", () => {
    // Arrange
    const existing = `${BLOCK_END} without its start\n`;

    // Act
    const status = markedBlockStatus({ existing, block: BLOCK });

    // Assert
    assert.equal(status, "corrupt");
});

test("markedBlockStatus reports corrupt when the end marker is missing", () => {
    // Arrange
    const existing = `${BLOCK_START} without its end\n`;

    // Act
    const status = markedBlockStatus({ existing, block: BLOCK });

    // Assert
    assert.equal(status, "corrupt");
});

test("markedBlockStatus reports corrupt when markers are out of order", () => {
    // Arrange
    const existing = `${BLOCK_END}\n${BLOCK_START}\n`;

    // Act
    const status = markedBlockStatus({ existing, block: BLOCK });

    // Assert
    assert.equal(status, "corrupt");
});
