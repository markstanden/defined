// Tests for core/regex-trial/report.mts: the census output contract.
// Run: node --test runtime/core/regex-trial/report.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    DEFAULT_REGEX_DENSITY_MAX,
    regexDensity,
} from "../../../standards/regex-density.mjs";
import { main } from "./report.mts";

/** Score one pattern with the house density rule. */
const DENSITY = (pattern: string) => regexDensity(pattern).total;

/** Capture the lines one run writes, with a fixed source per path. */
function run(
    args: readonly string[],
    sources: Record<string, string>,
    dependencies: {
        readonly density?: (pattern: string) => number;
        readonly densityMax?: number;
    } = {},
) {
    const lines: string[] = [];
    const read: string[] = [];
    const count = main(args, {
        readFile: (path) => {
            read.push(path);
            return sources[path] ?? "";
        },
        write: (line) => lines.push(line),
        density: dependencies.density ?? DENSITY,
        densityMax: dependencies.densityMax ?? DEFAULT_REGEX_DENSITY_MAX,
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

test("siteLine prints an interpolated constructor as inline", () => {
    // Arrange
    const sources = { "sample.mts": "run(new RegExp(name));\n" };

    // Act
    const { lines } = run(["sample.mts"], sources);

    // Assert
    assert.deepEqual(lines, [
        "sample.mts:1\tconstructor\tinterpolated\tinline\t0\t0\t1\tnew RegExp(name)",
    ]);
});

test("--summary uses the injected density scorer", () => {
    // Arrange
    const sources = { "sample.mts": "const r = /a/u;\n" };
    const scored: string[] = [];

    // Act
    const { lines } = run(["--summary", "sample.mts"], sources, {
        density: (pattern) => {
            scored.push(pattern);
            return 7;
        },
    });

    // Assert
    assert.deepEqual(lines, [
        "files: 1",
        "sites: 1",
        "literals: 1",
        "constructors: 0",
        "interpolated: 0",
        "named: 1",
        "shipping sites: 1 (constructors: 0, interpolated: 0)",
        "dense over 6: 1 (inline: 0)",
        "sample.mts:1\tnamed\t7\t/a/u",
    ]);
    assert.deepEqual(scored, ["a"]);
});

test("--summary uses the injected density budget", () => {
    // Arrange
    const sources = { "sample.mts": "const r = /a|b/u;\n" };

    // Act
    const { lines } = run(["--summary", "sample.mts"], sources, {
        densityMax: 0,
    });

    // Assert
    assert.deepEqual(lines, [
        "files: 1",
        "sites: 1",
        "literals: 1",
        "constructors: 0",
        "interpolated: 0",
        "named: 1",
        "shipping sites: 1 (constructors: 0, interpolated: 0)",
        "dense over 0: 1 (inline: 0)",
        "sample.mts:1\tnamed\t1\t/a|b/u",
    ]);
});

// Why not use property here: the two rows pin the documented budget's exact
// boundary (6 in, 7 out), not a range law.
for (const { pattern, density, dense } of [
    { pattern: "a|b|c|d|e|f|g", density: 6, dense: false },
    { pattern: "a|b|c|d|e|f|g|h", density: 7, dense: true },
] as const) {
    test(`--summary treats density ${density} as ${dense ? "dense" : "within the budget"}`, () => {
        // Arrange
        const sources = { "sample.mts": `const r = /${pattern}/u;\n` };

        // Act
        const { lines } = run(["--summary", "sample.mts"], sources);

        // Assert
        assert.deepEqual(lines, [
            "files: 1",
            "sites: 1",
            "literals: 1",
            "constructors: 0",
            "interpolated: 0",
            "named: 1",
            "shipping sites: 1 (constructors: 0, interpolated: 0)",
            `dense over 6: ${dense ? 1 : 0} (inline: 0)`,
            ...(dense
                ? [`sample.mts:1\tnamed\t${density}\t/${pattern}/u`]
                : []),
        ]);
    });
}
