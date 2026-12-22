// Tests for core/test-review/mask.mts: offset-preserving masking of test source.
// Run: node --test runtime/core/test-review/mask.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { maskTestSource } from "./mask.mts";

const LENGTH_CASES = [
    "let x = 1;",
    'const a = "text";',
    "const b = 'text';",
    "const c = `text`;",
    "// comment\nconst d = 2;",
    "/* block */ const e = 3;",
    "const g = `multi\nline`;",
    'const h = "open',
    // A trailing escape has no pair to blank: the output must not grow.
    'const i = "open\\',
];

const MULTI_LINE_CASES = [
    "// comment\nconst d = 2;",
    "const g = `multi\nline`;",
    "a\nb\nc",
];

const QUOTE_CASES = ['"secret"', "'secret'", "`secret`"];

test("maskTestSource preserves the source length", () => {
    // Act
    const lengths = LENGTH_CASES.map(
        (content) => maskTestSource(content).length,
    );

    // Assert
    assert.deepEqual(
        lengths,
        LENGTH_CASES.map((content) => content.length),
    );
});

test("maskTestSource keeps every newline at its original offset", () => {
    // Act
    const newlines = MULTI_LINE_CASES.map((content) =>
        maskTestSource(content).replace(/[^\n]/gu, ""),
    );

    // Assert
    assert.deepEqual(
        newlines,
        MULTI_LINE_CASES.map((content) => content.replace(/[^\n]/gu, "")),
    );
});

test("maskTestSource leaves code outside literals untouched", () => {
    // Act & Assert
    assert.equal(maskTestSource("let x = 1;"), "let x = 1;");
});

test("maskTestSource blanks a quoted literal including its delimiters", () => {
    // Act
    const masked = QUOTE_CASES.map((source) => maskTestSource(source));

    // Assert
    assert.deepEqual(
        masked,
        QUOTE_CASES.map((source) => " ".repeat(source.length)),
    );
});

test("maskTestSource does not let an apostrophe in a comment open a literal", () => {
    // Arrange
    const comments = ["// the repo's report", "/* don't */"];

    // Act
    const masked = comments.map((comment) =>
        maskTestSource(`${comment}\nconst kept = 1;`),
    );

    // Assert
    assert.deepEqual(
        masked,
        comments.map(
            (comment) => `${" ".repeat(comment.length)}\nconst kept = 1;`,
        ),
    );
});

test("maskTestSource keeps comment text verbatim in comments-keep mode", () => {
    // Arrange
    const content = [
        '// the repo\'s report: "quoted" and it.only()',
        'const a = "text"; // trailing note',
        '/* block "fixture" */ const b = 1;',
    ].join("\n");
    const expected = [
        '// the repo\'s report: "quoted" and it.only()',
        `const a = ${" ".repeat(6)}; // trailing note`,
        '/* block "fixture" */ const b = 1;',
    ].join("\n");

    // Act
    const masked = maskTestSource(content, { comments: "keep" });

    // Assert
    assert.equal(masked, expected);
});

test("maskTestSource keeps an apostrophe in a comment from opening a literal in comments-keep mode", () => {
    // Arrange
    const content = "// don't\nconst kept = 1;";

    // Act
    const masked = maskTestSource(content, { comments: "keep" });

    // Assert
    assert.equal(masked, content);
});

test("maskTestSource blanks comments by default", () => {
    // Arrange
    const content = "// note\n/* block */ const b = 1;";

    // Act
    const masked = maskTestSource(content);

    // Assert
    assert.equal(masked, `${" ".repeat(7)}\n${" ".repeat(11)} const b = 1;`);
});

test("maskTestSource masks an unterminated literal to the end of the source", () => {
    // Arrange
    const content = 'const text = "abc';
    const visible = "const text = ";

    // Act
    const masked = maskTestSource(content);

    // Assert
    assert.equal(masked, visible + " ".repeat(content.length - visible.length));
});

test("maskTestSource blanks a multi-line template literal without moving its newline", () => {
    // Arrange
    const content = "const a = `x\ny`;\nconst b = 2;";

    // Act
    const masked = maskTestSource(content);

    // Assert
    assert.equal(masked, "const a = " + "  \n  ;\nconst b = 2;");
});

test("maskTestSource blanks a regex literal and keeps the code after it", () => {
    // Arrange — quotes and a bracket inside the pattern are data, not code.
    const content = "const re = /[\"']\\]/;\nconst kept = 1;";

    // Act
    const masked = maskTestSource(content);

    // Assert — the whole pattern is blank and the code after it survives.
    const pattern = content.slice("const re = ".length, content.indexOf(";"));
    assert.equal(
        masked,
        "const re = " + " ".repeat(pattern.length) + ";\nconst kept = 1;",
    );
});

test("maskTestSource keeps a regex bracket out of the masked body span", () => {
    // Arrange — an escaped close bracket must not end a bracket-matched span.
    const content = "const re = /a\\]b/;\nconst kept = 1;";

    // Act
    const masked = maskTestSource(content);

    // Assert
    const pattern = content.slice("const re = ".length, content.indexOf(";"));
    assert.equal(
        masked,
        "const re = " + " ".repeat(pattern.length) + ";\nconst kept = 1;",
    );
});

test("maskTestSource blanks a regex literal at the start of the source", () => {
    // Act
    const masked = maskTestSource("/x/");

    // Assert
    assert.equal(masked, "   ");
});

test("maskTestSource leaves a slash after a name as division", () => {
    // Act
    const masked = maskTestSource("a / b");

    // Assert
    assert.equal(masked, "a / b");
});

test("maskTestSource leaves a slash after a close bracket as division", () => {
    // Act & Assert
    assert.equal(
        maskTestSource("if (ok) /x/.test(s)"),
        "if (ok) /x/.test(s)",
    );
});

test("maskTestSource leaves a slash after a keyword-named property as division", () => {
    // Act & Assert
    assert.equal(maskTestSource("obj.return / value"), "obj.return / value");
});

test("maskTestSource does not let a closing brace in an interpolation string end the template", () => {
    // Arrange — the brace is string data, so the interpolation continues.
    const content = 'const t = `${f("}")} tail`;\nconst kept = 1;';
    const start = content.indexOf("`");
    const end = content.lastIndexOf("`") + 1;

    // Act
    const masked = maskTestSource(content);

    // Assert
    assert.equal(masked.slice(start, end), " ".repeat(end - start));
    assert.ok(masked.endsWith("const kept = 1;"));
});

test("maskTestSource masks a nested template literal inside an interpolation", () => {
    // Arrange — the inner backtick must not close the outer literal.
    const content =
        "const payload = `${JSON.stringify({ path: `arms/${arm}/AGENTS.md` })}`;\nconst kept = 1;";
    const start = content.indexOf("`");
    const end = content.lastIndexOf("`") + 1;

    // Act
    const masked = maskTestSource(content);

    // Assert — the whole outer template is blank and the code after it survives.
    assert.equal(masked.slice(start, end), " ".repeat(end - start));
    assert.ok(masked.endsWith("const kept = 1;"));
});

test("maskTestSource masks template interpolation content as literal data (documented ceiling)", () => {
    // Arrange
    const content = "const t = `x ${it.only()} y`;\nconst kept = 1;";

    // Act
    const masked = maskTestSource(content);

    // Assert
    assert.ok(!masked.includes("it.only"));
    assert.ok(masked.endsWith("const kept = 1;"));
});

// Why not use property here: the rows are the fixed keyword grammar list, not a law
const KEYWORD_REGEX_CASES = [
    { keyword: "return", source: 'return /"/;' },
    { keyword: "case", source: 'case /"/:' },
    { keyword: "typeof", source: 'typeof /"/;' },
    { keyword: "yield", source: 'yield /"/;' },
    { keyword: "await", source: 'await /"/;' },
    { keyword: "throw", source: 'throw /"/;' },
    { keyword: "delete", source: 'delete /"/;' },
    { keyword: "void", source: 'void /"/;' },
    { keyword: "new", source: 'new /"/;' },
    { keyword: "in", source: 'x in /"/;' },
    { keyword: "of", source: 'for (x of /"/);' },
    { keyword: "else", source: 'else /"/;' },
    { keyword: "do", source: 'do /"/;' },
];

for (const row of KEYWORD_REGEX_CASES) {
    test(`maskTestSource blanks a regex literal after ${row.keyword}`, () => {
        // Arrange
        const pattern = '/"/';
        const expected = row.source.replace(
            pattern,
            " ".repeat(pattern.length),
        );

        // Act
        const masked = maskTestSource(row.source);

        // Assert
        assert.equal(masked, expected);
    });
}

test("maskTestSource blanks a regex literal after return so a marker word stays data", () => {
    // Arrange
    const content = "return /noqa/u.test(x);";

    // Act
    const masked = maskTestSource(content);

    // Assert
    assert.equal(masked.includes("noqa"), false);
});
