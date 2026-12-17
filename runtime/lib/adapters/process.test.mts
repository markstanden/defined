// Tests for runtime/lib/adapters/process.mts: the ProcessHost port and node adapter.
// Run: node --test runtime/lib/adapters/process.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { writeStderrLine } from "./process.mts";

test("writeStderrLine writes the line with a newline terminator", () => {
    // Arrange
    const original = process.stderr.write.bind(process.stderr);
    const chunks: string[] = [];
    process.stderr.write = ((chunk: string | Uint8Array) => {
        chunks.push(String(chunk));
        return true;
    }) as typeof process.stderr.write;
    try {
        // Act
        writeStderrLine({ line: "hello" });

        // Assert
        assert.deepEqual(chunks, ["hello\n"]);
    } finally {
        process.stderr.write = original;
    }
});
