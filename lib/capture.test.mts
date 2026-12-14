// Tests for lib/capture.mts: the bounded per-stream capture behind lib/proc.mts.
// Run: node --test lib/capture.test.mts
//
// Buffer-level and deterministic: every case pushes known chunks, so the head
// and tail boundaries are proven exactly rather than inferred from a child.

import assert from "node:assert/strict";
import { test } from "node:test";

import { createCapture, TRUNCATION_MARKER, type Capture } from "./capture.mts";

/** Push string chunks through a capture; "" is an empty stream chunk. */
function pushChunks(capture: Capture, chunks: readonly string[]): void {
    for (const chunk of chunks) {
        capture.push(Buffer.from(chunk));
    }
}

test("capture keeps every byte until the cap is reached", () => {
    // Arrange
    const capture = createCapture(10);

    // Act
    pushChunks(capture, ["abc", "defgh"]);

    // Assert
    assert.deepEqual(
        { text: capture.text(), truncated: capture.truncated },
        { text: "abcdefgh", truncated: false },
    );
});

test("capture marks elision and keeps the head once past the cap", () => {
    // Arrange
    const capture = createCapture(10);

    // Act
    pushChunks(capture, ["0123456789ab"]);

    // Assert
    assert.deepEqual(
        { text: capture.text(), truncated: capture.truncated },
        { text: `012345${TRUNCATION_MARKER}89ab`, truncated: true },
    );
});

test("capture drops the oldest tail bytes as further chunks arrive", () => {
    // Arrange
    const capture = createCapture(10);

    // Act
    pushChunks(capture, ["0123456789ab", "cdefgh", ""]);

    // Assert
    assert.equal(capture.text(), `012345${TRUNCATION_MARKER}efgh`);
});

test("capture holds exactly the cap without truncating", () => {
    // Arrange
    const capture = createCapture(1);

    // Act
    pushChunks(capture, ["a"]);

    // Assert
    assert.deepEqual(
        { text: capture.text(), truncated: capture.truncated },
        { text: "a", truncated: false },
    );
});

test("capture elides at limit plus one", () => {
    // Arrange
    const capture = createCapture(1);

    // Act
    pushChunks(capture, ["a", "b"]);

    // Assert
    assert.equal(capture.text(), `a${TRUNCATION_MARKER}b`);
});
