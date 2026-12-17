// Tests for runtime/lib/host.mts: thin ambient-host adapter (env, clock, stderr)
// used by the gate's step modules.
// Run: node --test runtime/lib/host.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    processEnvironment,
    readEnv,
    todayIso,
    writeStderrLine,
} from "./host.mts";

test("readEnv returns the named value from the supplied environment", () => {
    // Act & Assert
    assert.equal(readEnv({ name: "TOKEN", env: { TOKEN: "abc" } }), "abc");
});

test("readEnv returns undefined for an absent name", () => {
    // Act & Assert
    assert.equal(readEnv({ name: "MISSING", env: {} }), undefined);
});

test("processEnvironment copies the supplied environment", () => {
    // Arrange
    const env = { TOKEN: "abc" };

    // Act
    const result = processEnvironment({ env });

    // Assert
    assert.deepEqual(result, { TOKEN: "abc" });
    assert.notEqual(result, env);
});

test("todayIso formats the supplied instant as an ISO date", () => {
    // Act & Assert
    assert.equal(
        todayIso({ now: () => new Date("2026-12-17T23:59:59Z") }),
        "2026-12-17",
    );
});

test("todayIso defaults to the current date", (t) => {
    // Arrange
    t.mock.timers.enable({
        apis: ["Date"],
        now: new Date("2026-01-02T03:04:05Z"),
    });

    // Act & Assert
    assert.equal(todayIso(), "2026-01-02");
});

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
