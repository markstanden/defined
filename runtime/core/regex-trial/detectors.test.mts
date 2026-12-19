// Tests for core/regex-trial/detectors.mts: the report-only R1–R4 candidates.
// Run: node --test runtime/core/regex-trial/detectors.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { regexDensity } from "../../../standards/regex-density.mjs";
import { analyseRegexSites } from "./census.mts";
import { analyseDetectors } from "./detectors.mts";

/** Score one pattern with the house density rule. */
const density = (pattern: string) => regexDensity(pattern).total;

/** Census and judge one inline fixture. */
function findings(text: string, path = "sample.mts") {
    return analyseDetectors(analyseRegexSites({ path, text, density }));
}

test("reports an interpolated pattern that does not escape its fragment", () => {
    // Act
    const found = findings(
        "const r = new RegExp(String.raw`\\\\b${name}\\\\b`);\\n",
    );

    // Assert
    assert.equal(found.length, 1);
    assert.equal(found[0]?.rule, "unescaped-interpolation");
    assert.equal(found[0]?.evidence, "name");
});

test("reports a concatenated pattern argument", () => {
    // Act — no template spans; the detector must judge the argument itself.
    const found = findings('const r = new RegExp("\\\\b" + name + "\\\\b");\n');

    // Assert
    assert.equal(found.length, 1);
    assert.equal(found[0]?.rule, "unescaped-interpolation");
    assert.match(found[0]?.evidence ?? "", /name/u);
});

test("reports a bare pattern argument", () => {
    // Act — a whole pattern passed as a variable is data the detector cannot
    // see into, so it is a finding until it is wrapped in the escaper.
    const found = findings("const r = new RegExp(pattern);\n");

    // Assert
    assert.equal(found[0]?.rule, "unescaped-interpolation");
    assert.equal(found[0]?.evidence, "pattern");
});

test("a bare pattern argument through the shared escaper is silent", () => {
    // Act
    const found = findings("const r = new RegExp(escapeRegex(pattern));\n");

    // Assert
    assert.deepEqual(found, []);
});

test("an identifier boundary through the shared helper is silent", () => {
    // Act
    const found = findings("const r = new RegExp(identifierPattern(name));\n");

    // Assert
    assert.deepEqual(found, []);
});

test("a hand-rolled identifier boundary is still a finding", () => {
    // Act — the boundary is not the escaper's job; one shared definition is.
    const found = findings(
        "const r = new RegExp(`(?<![\\\\w$])${name}(?![\\\\w$])`);\n",
    );

    // Assert
    assert.equal(found[0]?.rule, "unescaped-interpolation");
});

test("an interpolated pattern through the shared escaper is silent", () => {
    // Act
    const found = findings(
        "const r = new RegExp(String.raw`\\\\b${escapeRegex(name)}\\\\b`);\\n",
    );

    // Assert
    assert.deepEqual(found, []);
});

test("an interpolated pattern through a path-specific escaper is silent", () => {
    // Act
    const found = findings(
        "const r = new RegExp(`^${escapeRegexPath(name)}$`);\n",
    );

    // Assert
    assert.deepEqual(found, []);
});

test("an escaper for a non-regex grammar is still a finding", () => {
    // Act
    const found = findings("const r = new RegExp(`^${escapeHtml(name)}$`);\n");

    // Assert
    assert.equal(found[0]?.rule, "unescaped-interpolation");
});

test("reports a hand-rolled escape as unescaped", () => {
    // Act
    const found = findings(
        'const r = new RegExp(String.raw`\\\\b${name.replaceAll("$", "\\\\\\\\$")}\\\\b`);\\n',
    );

    // Assert
    assert.equal(found[0]?.rule, "unescaped-interpolation");
});

test("a static constructor reports nothing", () => {
    // Act
    const found = findings('const r = new RegExp("^a$");\\n');

    // Assert
    assert.deepEqual(found, []);
});

test("reports a four-word alternation used as membership", () => {
    // Act
    const found = findings(
        "const ok = /^(?:foo|bar|baz|qux)$/u.test(value);\\n",
    );

    // Assert
    assert.equal(found.length, 1);
    assert.equal(found[0]?.rule, "word-alternation");
    assert.equal(found[0]?.evidence, "foo|bar|baz|qux");
});

test("a three-word alternation is below the list threshold", () => {
    // Act
    const found = findings("const ok = /^(?:foo|bar|baz)$/u.test(value);\\n");

    // Assert
    assert.deepEqual(found, []);
});

test("a branch that is not a literal word is not a list", () => {
    // Act
    const found = findings(
        "const ok = /^(?:foo|b.r|baz|qux)$/u.test(value);\\n",
    );

    // Assert
    assert.deepEqual(found, []);
});

test("a word alternation bound but not used for membership is silent", () => {
    // Act
    const found = findings("const re = /^(?:foo|bar|baz|qux)$/u;\\n");

    // Assert
    assert.deepEqual(found, []);
});

test("reports a prefixed verb list used as membership", () => {
    // Act
    const found = findings(
        "const ok = /Should(?:Be|Not|Have|Contain)\\w*/u.test(value);\\n",
    );

    // Assert
    assert.equal(found[0]?.rule, "word-alternation");
    assert.equal(found[0]?.evidence, "Be|Not|Have|Contain");
});

test("finds the word list inside a nested group", () => {
    // Act
    const found = findings("const ok = /^(?:x|y|(c|d|e|f))$/u.test(value);\n");

    // Assert
    assert.equal(found[0]?.evidence, "c|d|e|f");
});

test("the widest word list wins when two groups qualify", () => {
    // Act
    const found = findings(
        "const ok = /^(?:a|b|c|d)(?:e|f|g|h|i)$/u.test(value);\n",
    );

    // Assert
    assert.equal(found[0]?.evidence, "e|f|g|h|i");
});

test("a class branch in a would-be word list is not a list", () => {
    // Act
    const found = findings(
        "const ok = /^(?:[a|b]|foo|bar|baz)$/u.test(value);\n",
    );

    // Assert
    assert.deepEqual(found, []);
});

test("parentheses in a class or after an escape are not groups", () => {
    // Act
    const found = findings(
        String.raw`const ok = /[(|)]\(\(a|b|c|d\)/u.test(value);` + "\n",
    );

    // Assert
    assert.deepEqual(found, []);
});

test("an unclosed group is ignored", () => {
    // Act
    const found = findings("const ok = /a(b/u.test(value);\n");

    // Assert
    assert.deepEqual(found, []);
});

test("reports a multi-capture literal used for extraction", () => {
    // Act
    const found = findings("const m = /(a)(b)/u.exec(value);\\n");

    // Assert
    assert.equal(found.length, 1);
    assert.equal(found[0]?.rule, "multi-capture-extraction");
    assert.equal(found[0]?.evidence, "2 captures");
});

test("a single-capture extraction is silent", () => {
    // Act
    const found = findings("const m = /(a)/u.exec(value);\\n");

    // Assert
    assert.deepEqual(found, []);
});

test("a multi-capture membership test is silent", () => {
    // Act
    const found = findings("const ok = /(a)(b)/u.test(value);\\n");

    // Assert
    assert.deepEqual(found, []);
});
