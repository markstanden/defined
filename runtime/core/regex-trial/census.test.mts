// Tests for core/regex-trial/census.mts: an AST census of every regex site in
// one source file, with the facts the policy trial measures (form, naming,
// density, captures, alternation width).
// Run: node --test runtime/core/regex-trial/census.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { regexDensity } from "../../../standards/regex-density.mjs";
import { analyseRegexSites } from "./census.mts";

/** Score one pattern with the house density rule. */
const density = (pattern: string) => regexDensity(pattern).total;

/** Census one inline fixture; the path only labels the records. */
function analyse(text: string, path = "sample.mts") {
    return analyseRegexSites({ path, text, density });
}

test("records a regex literal with its path, line and source", () => {
    // Arrange
    const text = "const keep = 1;\nconst pattern = /ab+c/gu;\n";

    // Act
    const sites = analyse(text);

    // Assert
    assert.equal(sites.length, 1);
    assert.equal(sites[0]?.path, "sample.mts");
    assert.equal(sites[0]?.line, 2);
    assert.equal(sites[0]?.source, "/ab+c/gu");
    assert.equal(sites[0]?.form, "literal");
});

test("counts lines through CRLF source", () => {
    // Arrange
    const text = "const first = 1;\r\nconst r = /x/;\r\n";

    // Act
    const site = analyse(text)[0];

    // Assert
    assert.equal(site?.line, 2);
});

test("records every literal in source order", () => {
    // Arrange
    const text = "const a = /one/;\nconst b = /two/;\n";

    // Act
    const lines = analyse(text).map((site) => site.line);

    // Assert
    assert.deepEqual(lines, [1, 2]);
});

test("ignores a pattern quoted in a string or a comment", () => {
    // Arrange
    const text = [
        'const quoted = "/not|a/";',
        "// /also not/",
        "/* /nor this/ */",
        "const real = /yes/;",
    ].join("\n");

    // Act
    const sources = analyse(text).map((site) => site.source);

    // Assert
    assert.deepEqual(sources, ["/yes/"]);
});

test("reads division as division, not a regex literal", () => {
    // Arrange
    const text = "const x = a / b / c;\nconst y = /d/;\n";

    // Act
    const sources = analyse(text).map((site) => site.source);

    // Assert
    assert.deepEqual(sources, ["/d/"]);
});

test("marks a literal bound to a variable as named", () => {
    // Arrange
    const text = "const WORD = /^\\w+$/u;\n";

    // Act
    const site = analyse(text)[0];

    // Assert
    assert.equal(site?.named, true);
});

test("marks an inline literal as unnamed", () => {
    // Arrange
    const text = "const ok = /x/u.test(value);\n";

    // Act
    const site = analyse(text)[0];

    // Assert
    assert.equal(site?.named, false);
});

test("marks a class property literal as named", () => {
    // Arrange
    const text = "class Rule {\n    static word = /x/u;\n}\n";

    // Act
    const site = analyse(text)[0];

    // Assert
    assert.equal(site?.named, true);
});

test("marks a literal inside an array table as named", () => {
    // Arrange
    const text = "const TABLE = [/a/u, /b/u];\n";

    // Act
    const names = analyse(text).map((site) => site.named);

    // Assert
    assert.deepEqual(names, [true, true]);
});

test("marks a literal in an object of an array table as named", () => {
    // Arrange
    const text = "const LEADS = [{ pattern: /x/u }];\n";

    // Act
    const site = analyse(text)[0];

    // Assert
    assert.equal(site?.named, true);
});

test("marks a literal passed as a call argument as unnamed", () => {
    // Arrange
    const text = "run(/x/u);\n";

    // Act
    const site = analyse(text)[0];

    // Assert
    assert.equal(site?.named, false);
});

// Why use property here: each row is a distinct argument form (string literal,
// call or new, cooked template, String.raw, tagged template); a generator would
// need a pattern grammar whose oracle is a second regex parser.
for (const { source, interpolated } of [
    { source: 'new RegExp("^a$")', interpolated: false },
    { source: 'RegExp("^a$")', interpolated: false },
    { source: "new RegExp(`^${name}$`)", interpolated: true },
    { source: "new RegExp(String.raw`\\b${name}\\b`)", interpolated: true },
    { source: "new RegExp(String.raw`\\bname\\b`)", interpolated: false },
] as const) {
    test(`constructor ${source} is ${interpolated ? "interpolated" : "static"}`, () => {
        // Act
        const site = analyse(`const r = ${source};\n`)[0];

        // Assert
        assert.equal(site?.form, "constructor");
        assert.equal(site?.interpolated, interpolated);
    });
}

// Why use property here: each row is a distinct group construct (capture,
// non-capturing, named, lookahead, lookbehind, escape, class), not a swept
// range; a generated pattern would need a grammar to stay a valid regex.
for (const { pattern, captures } of [
    { pattern: "(a)", captures: 1 },
    { pattern: "(?:a)", captures: 0 },
    { pattern: "(?<name>a)", captures: 1 },
    { pattern: "(?=a)", captures: 0 },
    { pattern: "(?<=a)", captures: 0 },
    { pattern: "(?<!a)", captures: 0 },
    { pattern: String.raw`\(a\)`, captures: 0 },
    { pattern: "[()]", captures: 0 },
    { pattern: "((a))", captures: 2 },
    { pattern: String.raw`\\(a)`, captures: 1 },
] as const) {
    test(`counts ${captures} capturing group(s) in /${pattern}/`, () => {
        // Act
        const site = analyse(`const r = /${pattern}/u;\n`)[0];

        // Assert
        assert.equal(site?.captures, captures);
    });
}

// Why use property here: each row is a distinct alternation shape (top level,
// group, sibling groups, class, escaped pipe, nested), not a swept range; a
// generated pattern would need a grammar to stay a valid regex.
for (const { pattern, width } of [
    { pattern: "a|b", width: 2 },
    { pattern: "(?:a|b|c)", width: 3 },
    { pattern: "(a|b)x(c|d|e)", width: 3 },
    { pattern: "[a|b]", width: 1 },
    { pattern: String.raw`a\|b`, width: 1 },
    { pattern: "(a|(b|c|d))", width: 3 },
] as const) {
    test(`counts an alternation width of ${width} in /${pattern}/`, () => {
        // Act
        const site = analyse(`const r = /${pattern}/u;\n`)[0];

        // Assert
        assert.equal(site?.alternationWidth, width);
    });
}

test("treats a constructor with no pattern argument as static", () => {
    // Act
    const site = analyse("const r = new RegExp();\n")[0];

    // Assert
    assert.equal(site?.interpolated, false);
});

test("treats a non-String.raw tagged template as interpolated", () => {
    // Act
    const site = analyse("const r = new RegExp(tag`x`);\n")[0];

    // Assert
    assert.equal(site?.interpolated, true);
});

test("parses a .tsx file with the TSX grammar", () => {
    // Arrange
    const text = "const view = <div />;\nconst r = /x/;\n";

    // Act
    const sources = analyse(text, "view.tsx").map((site) => site.source);

    // Assert
    assert.deepEqual(sources, ["/x/"]);
});

test("parses a .jsx file with the JSX grammar", () => {
    // Arrange
    const text = "const view = <div />;\nconst r = /x/;\n";

    // Act
    const sources = analyse(text, "view.jsx").map((site) => site.source);

    // Assert
    assert.deepEqual(sources, ["/x/"]);
});

test("marks a parenthesised literal binding as named", () => {
    // Act
    const site = analyse("const RE = (/x/);\n")[0];

    // Assert
    assert.equal(site?.named, true);
});

test("marks an asserted literal binding as named", () => {
    // Act
    const site = analyse("const RE = /x/ as RegExp;\n")[0];

    // Assert
    assert.equal(site?.named, true);
});

test("marks a satisfies-bound literal as named", () => {
    // Act
    const site = analyse("const RE = /x/ satisfies RegExp;\n")[0];

    // Assert
    assert.equal(site?.named, true);
});

test("scores density with the shared rule's documented scoring", () => {
    // Arrange
    const text = "const r = /(?:a|b)?[c-f]/u;\n";

    // Act
    const site = analyse(text)[0];

    // Assert
    assert.equal(site?.density, 3);
});

test("scores a static pattern with the injected density scorer", () => {
    // Arrange
    const scored: string[] = [];

    // Act
    const site = analyseRegexSites({
        path: "sample.mts",
        text: "const r = /a/u;\n",
        density: (pattern) => {
            scored.push(pattern);
            return 42;
        },
    })[0];

    // Assert
    assert.equal(site?.density, 42);
    assert.deepEqual(scored, ["a"]);
});

test("reports density 0 for an interpolated constructor without scoring", () => {
    // Arrange
    const scored: string[] = [];

    // Act
    const site = analyseRegexSites({
        path: "sample.mts",
        text: "const r = new RegExp(name);\n",
        density: (pattern) => {
            scored.push(pattern);
            return 42;
        },
    })[0];

    // Assert
    assert.equal(site?.density, 0);
    assert.deepEqual(scored, []);
});

// Why not use property here: malformed closers pin recovery boundaries, not a
// pattern grammar law.
for (const { pattern, scenario, alternationWidth } of [
    { pattern: ")", scenario: "a lone unmatched close", alternationWidth: 1 },
    {
        pattern: ")|a",
        scenario: "an unmatched close before an alternation",
        alternationWidth: 2,
    },
] as const) {
    test(`alternation width is ${alternationWidth} for ${scenario}`, () => {
        // Act
        const site = analyse(
            `const r = new RegExp(${JSON.stringify(pattern)});\n`,
        )[0];

        // Assert
        assert.equal(site?.alternationWidth, alternationWidth);
    });
}

for (const { literal, density } of [
    { literal: "/[a/]/u", density: 1 },
    { literal: "/a\\/b/u", density: 0 },
] as const) {
    test(`reads the pattern of ${literal} past its inner slash`, () => {
        // Act
        const site = analyse(`const r = ${literal};\n`)[0];

        // Assert
        assert.equal(site?.source, literal);
        assert.equal(site?.density, density);
        assert.equal(site?.captures, 0);
    });
}

test("records a literal's pattern without its delimiters", () => {
    // Act
    const site = analyse("const r = /ab+c/gu;\n")[0];

    // Assert
    assert.equal(site?.pattern, "ab+c");
});

test("records a constructor's static pattern", () => {
    // Act
    const site = analyse('const r = new RegExp("^a$");\n')[0];

    // Assert
    assert.equal(site?.pattern, "^a$");
});

test("records the interpolated fragments in source order", () => {
    // Act
    const site = analyse(
        "const r = new RegExp(String.raw`\\b${name}\\b${suffix}`);\n",
    )[0];

    // Assert
    assert.deepEqual(site?.fragments, ["name", "suffix"]);
});

test("records a non-template argument as one fragment", () => {
    // Act — a concatenation has no template spans, so the whole argument is
    // the one fragment; [] would read as "no interpolation to judge".
    const site = analyse(
        'const r = new RegExp("\\\\b" + name + "\\\\b");\n',
    )[0];

    // Assert
    assert.equal(site?.interpolated, true);
    assert.equal(site?.fragments.length, 1);
    assert.match(site?.fragments[0] ?? "", /name/u);
});

test("records a bare argument as one fragment", () => {
    // Act
    const site = analyse("const r = new RegExp(pattern);\n")[0];

    // Assert
    assert.deepEqual(site?.fragments, ["pattern"]);
});

test("records test usage", () => {
    // Act
    const site = analyse("const ok = /x/u.test(value);\n")[0];

    // Assert
    assert.equal(site?.usage, "test");
});

test("records extraction usage on a receiver", () => {
    // Act
    const site = analyse("const m = /(a)(b)/u.exec(value);\n")[0];

    // Assert
    assert.equal(site?.usage, "extract");
});

test("records extraction usage as a call argument", () => {
    // Act
    const site = analyse("const all = [...value.matchAll(/x/gu)];\n")[0];

    // Assert
    assert.equal(site?.usage, "extract");
});

test("records replacement usage", () => {
    // Act
    const site = analyse('const out = value.replace(/x/u, "");\n')[0];

    // Assert
    assert.equal(site?.usage, "replace");
});

test("records other usage for a split separator", () => {
    // Act
    const site = analyse("const parts = value.split(/x/u);\n")[0];

    // Assert
    assert.equal(site?.usage, "other");
});

test("records other usage when the site is only bound", () => {
    // Act
    const site = analyse("const re = /x/;\n")[0];

    // Assert
    assert.equal(site?.usage, "other");
});

test("returns no sites for source without a regex", () => {
    // Arrange
    const text = "const value = 1;\n";

    // Act
    const sites = analyse(text);

    // Assert
    assert.deepEqual(sites, []);
});
