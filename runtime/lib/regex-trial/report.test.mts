// Tests for lib/regex-trial/report.mts: the census output contract.
// Run: node --test runtime/lib/regex-trial/report.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { main } from "./report.mts";

/** Capture the lines one run writes, with a fixed source per path. */
function run(args: readonly string[], sources: Record<string, string>) {
    const lines: string[] = [];
    const read: string[] = [];
    const count = main(args, {
        readFile: (path) => {
            read.push(path);
            return sources[path] ?? "";
        },
        write: (line) => lines.push(line),
    });
    return { count, lines, read };
}

test("prints one tab-separated line per regex site", () => {
    // Arrange
    const sources = { "sample.mts": "const WORD = /ab+c/gu;\n" };

    // Act
    const { count, lines } = run(["sample.mts"], sources);

    // Assert
    assert.equal(count, 1);
    assert.deepEqual(lines, [
        "sample.mts:1\tliteral\tstatic\tnamed\t0\t0\t1\t/ab+c/gu",
    ]);
});

test("a multi-line constructor site stays one output line", () => {
    // Arrange
    const sources = { "sample.mts": 'const r = new RegExp(\n    "^a$",\n);\n' };

    // Act
    const { lines } = run(["sample.mts"], sources);

    // Assert
    assert.equal(lines.length, 1);
    assert.ok(!lines[0]?.includes("\n"));
});

test("a multi-line constructor with CRLF stays one output line", () => {
    // Arrange
    const sources = {
        "sample.mts": 'const r = new RegExp(\r\n    "^a$",\r\n);\r\n',
    };

    // Act
    const { lines } = run(["sample.mts"], sources);

    // Assert
    assert.equal(lines.length, 1);
    assert.ok(!lines[0]?.includes("\r"));
});

test("--detectors prints one line per candidate finding", () => {
    // Arrange
    const sources = {
        "sample.mts": "const ok = /^(?:foo|bar|baz|qux)$/u.test(value);\n",
    };

    // Act
    const { lines } = run(["--detectors", "sample.mts"], sources);

    // Assert
    assert.deepEqual(lines, [
        "word-alternation\tsample.mts:1\tfoo|bar|baz|qux",
    ]);
});

test("reads every named path once", () => {
    // Arrange
    const sources = {
        "a.mts": "const A = /x/;\n",
        "b.mts": "const B = /y/;\n",
    };

    // Act
    const { read } = run(["a.mts", "b.mts"], sources);

    // Assert
    assert.deepEqual(read, ["a.mts", "b.mts"]);
});

test("a file without a regex writes nothing", () => {
    // Arrange
    const sources = { "empty.mts": "const value = 1;\n" };

    // Act
    const { count, lines } = run(["empty.mts"], sources);

    // Assert
    assert.equal(count, 0);
    assert.deepEqual(lines, []);
});

test("--summary prints counts and the dense literals", () => {
    // Arrange
    const sources = {
        "sample.mts": [
            "const NAMED = /a|b|c|d|e|f|g|h/;",
            "const inline = /x|y|z|w|v|u|t|s/.test(value);",
            "const plain = /ab/;",
        ].join("\n"),
    };

    // Act
    const { lines } = run(["--summary", "sample.mts"], sources);

    // Assert
    assert.deepEqual(lines, [
        "files: 1",
        "sites: 3",
        "literals: 3",
        "constructors: 0",
        "interpolated: 0",
        "named: 2",
        "shipping sites: 3 (constructors: 0, interpolated: 0)",
        "dense over 6: 2 (inline: 1)",
        "sample.mts:1\tnamed\t7\t/a|b|c|d|e|f|g|h/",
        "sample.mts:2\tinline\t7\t/x|y|z|w|v|u|t|s/",
    ]);
});

test("--summary counts test files apart from shipping files", () => {
    // Arrange
    const sources = {
        "runtime/lib/thing.test.mts": "const T = /x/;\n",
        "lib/thing.spec.ts": "const S = /z/;\n",
        "lib/thing.mts": "const s = /y/;\n",
    };

    // Act
    const { lines } = run(
        [
            "--summary",
            "lib/thing.mts",
            "lib/thing.spec.ts",
            "runtime/lib/thing.test.mts",
        ],
        sources,
    );

    // Assert
    assert.ok(
        lines.includes("shipping sites: 1 (constructors: 0, interpolated: 0)"),
    );
});
