// Tests for core/bounded-output.mts: a failure notice keeps the tail, bounded.
// Run: node --test runtime/core/bounded-output.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { boundedTail, boundText, TAIL_CHARS } from "./bounded-output.mts";
import type { CommandResult } from "../../lib/proc.mts";

function resultWith({
    stdout = "",
    stderr = "",
}: {
    stdout?: string;
    stderr?: string;
}): CommandResult {
    return {
        status: 1,
        stdout,
        stderr,
        signal: null,
        timedOut: false,
        cancelled: false,
        truncated: false,
    };
}

test("boundText leaves text at or under the byte bound unchanged", () => {
    // Arrange
    const text = "x".repeat(TAIL_CHARS);

    // Act
    const bounded = boundText({ text });

    // Assert
    assert.equal(bounded, text);
});

test("boundText keeps the final bytes when the text is over the bound", () => {
    // Arrange — 500 bytes, so 140 lead characters must be dropped.
    const text = "abcdefghij".repeat(50);

    // Act
    const bounded = boundText({ text });

    // Assert
    assert.equal(Buffer.byteLength(bounded), TAIL_CHARS);
    assert.equal(bounded, `...${text.slice(-(TAIL_CHARS - 3))}`);
});

test("boundText respects multibyte characters at the byte bound", () => {
    // Arrange — three bytes per character, so 357 bytes of payload fit.
    const text = "€".repeat(400);

    // Act
    const bounded = boundText({ text });

    // Assert
    assert.equal(Buffer.byteLength(bounded), TAIL_CHARS);
    assert.ok(bounded.startsWith("..."));
});

test("boundedTail keeps the last six lines, stderr first", () => {
    // Arrange
    const stdout = ["one", "two", "three", "four", "five"].join("\n");
    const stderr = "error: the cause";

    // Act
    const tail = boundedTail({ result: resultWith({ stdout, stderr }) });

    // Assert
    assert.equal(tail, "error: the cause | one | two | three | four | five");
});

test("boundedTail drops the oldest line above the six-line limit", () => {
    // Arrange — seven lines, so the earliest must not survive the slice.
    const stdout = ["one", "two", "three", "four", "five", "six", "seven"].join(
        "\n",
    );

    // Act
    const tail = boundedTail({ result: resultWith({ stdout }) });

    // Assert
    assert.equal(tail, "two | three | four | five | six | seven");
});

test("boundedTail names an empty result explicitly", () => {
    // Act
    const tail = boundedTail({ result: resultWith({}) });

    // Assert
    assert.equal(tail, "no output");
});
