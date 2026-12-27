// Tests for runtime/lib/adapters/process.mts: the ProcessHost port and node adapter.
// Run: node --test runtime/lib/adapters/process.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    argv,
    cwd,
    offSignal,
    onSignal,
    pid,
    setExitCode,
    writeStderrLine,
    writeStdoutLine,
} from "./process.mts";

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

test("writeStdoutLine writes the line with a newline terminator", () => {
    // Arrange
    const original = process.stdout.write.bind(process.stdout);
    const chunks: string[] = [];
    process.stdout.write = ((chunk: string | Uint8Array) => {
        chunks.push(String(chunk));
        return true;
    }) as typeof process.stdout.write;
    try {
        // Act
        writeStdoutLine({ line: "hello" });

        // Assert
        assert.deepEqual(chunks, ["hello\n"]);
    } finally {
        process.stdout.write = original;
    }
});

// Why use ambient-environment here: the adapter's contract exposes the process working directory; the test pins the expected value to the same platform query.
test("cwd returns the process working directory", () => {
    // Act
    const directory = cwd();

    // Assert
    assert.equal(directory, process.cwd());
});

// Why use ambient-environment here: the adapter's contract exposes process.argv; the test pins the adapter to the same live argument vector.
test("argv returns the process argument vector in order", () => {
    // Act
    const args = argv();

    // Assert
    assert.deepEqual(args, [...process.argv]);
});

test("pid returns the current process identifier", () => {
    // Act
    const identifier = pid();

    // Assert
    assert.equal(identifier, process.pid);
});

test("setExitCode records the exit status", () => {
    // Arrange
    const previous = process.exitCode;
    try {
        // Act
        setExitCode({ code: 2 });

        // Assert
        assert.equal(process.exitCode, 2);
    } finally {
        process.exitCode = previous;
    }
});

test("onSignal and offSignal add and remove one listener", () => {
    // Arrange
    const listener = (): void => {};
    const before = process.listenerCount("SIGINT");
    try {
        // Act
        onSignal({ signal: "SIGINT", listener });

        // Assert
        assert.equal(process.listenerCount("SIGINT"), before + 1);
    } finally {
        offSignal({ signal: "SIGINT", listener });
    }
    assert.equal(process.listenerCount("SIGINT"), before);
});
