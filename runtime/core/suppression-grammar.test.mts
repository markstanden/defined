// Tests for core/suppression-grammar.mts: the one marker grammar shared by
// `reflect`'s circumvention scan and `audit`.
// Run: node --test runtime/core/suppression-grammar.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    isMarkerSourceFile,
    scanSuppressionLine,
} from "./suppression-grammar.mts";

interface MarkerRow {
    readonly name: string;
    readonly kind: "disabled-rule" | "skip-or-focus";
    readonly marker: string;
    readonly positive: string;
    readonly negative: string;
}

// Why not use property here: fixed marker spellings across frameworks, an
// explicit contract list rather than a generated domain.
const MARKER_ROWS: readonly MarkerRow[] = [
    {
        name: "eslintDisable",
        kind: "disabled-rule",
        marker: "eslint-disable",
        positive: "// eslint-disable-next-line complexity",
        negative: "const eslintDisabled = false;",
    },
    {
        name: "nosonar",
        kind: "disabled-rule",
        marker: "NOSONAR",
        positive: "// NOSONAR",
        negative: "const NOSONARISH = 1;",
    },
    {
        name: "tsIgnore",
        kind: "disabled-rule",
        marker: "@ts-ignore",
        positive: "// @ts-ignore",
        negative: "// @ts-check",
    },
    {
        name: "tsExpectError",
        kind: "disabled-rule",
        marker: "@ts-expect-error",
        positive: "// @ts-expect-error",
        negative: "// @ts-check",
    },
    {
        name: "tsNocheck",
        kind: "disabled-rule",
        marker: "@ts-nocheck",
        positive: "// @ts-nocheck",
        negative: "// @ts-no-check",
    },
    {
        name: "suppressMessage",
        kind: "disabled-rule",
        marker: "SuppressMessage",
        positive: '[SuppressMessage("Design", "CA1062")]',
        negative: "const SuppressMessages = 1;",
    },
    {
        name: "noqa",
        kind: "disabled-rule",
        marker: "noqa",
        positive: "# noqa: E501",
        negative: "const noquality = 1;",
    },
    {
        name: "pragmaWarningDisable",
        kind: "disabled-rule",
        marker: "#pragma warning disable",
        positive: "#pragma warning disable CA1062",
        negative: "#pragma warning restore CA1062",
    },
    {
        name: "c8Ignore",
        kind: "disabled-rule",
        marker: "c8 ignore",
        positive: "/* c8 ignore next */",
        negative: "/* c8 ignored */",
    },
    {
        name: "istanbulIgnore",
        kind: "disabled-rule",
        marker: "istanbul ignore",
        positive: "/* istanbul ignore next */",
        negative: "/* istanbul ignored */",
    },
    {
        name: "v8Ignore",
        kind: "disabled-rule",
        marker: "v8 ignore",
        positive: "/* v8 ignore next */",
        negative: "/* v8 ignored */",
    },
    {
        name: "excludeFromCodeCoverage",
        kind: "disabled-rule",
        marker: "ExcludeFromCodeCoverage",
        positive: "[ExcludeFromCodeCoverage]",
        negative: "class ExcludeFromCodeCoverageAttribute {}",
    },
    {
        name: "skipCall",
        kind: "skip-or-focus",
        marker: ".skip(",
        positive: 'test.skip("works", () => {});',
        negative: "const skip = 1;",
    },
    {
        name: "onlyCall",
        kind: "skip-or-focus",
        marker: ".only(",
        positive: 'it.only("works", () => {});',
        negative: "const only = 1;",
    },
    {
        name: "todoCall",
        kind: "skip-or-focus",
        marker: ".todo(",
        positive: 'test.todo("later");',
        negative: "const todo = 1;",
    },
    {
        name: "xitCall",
        kind: "skip-or-focus",
        marker: "xit(",
        positive: 'xit("works", () => {});',
        negative: "const exitCode = 1;",
    },
    {
        name: "fitCall",
        kind: "skip-or-focus",
        marker: "fit(",
        positive: 'fit("works", () => {});',
        negative: "const fitness = 1;",
    },
    {
        name: "xunitSkip",
        kind: "skip-or-focus",
        marker: "Skip =",
        positive: '[Fact(Skip = "flaky")]',
        negative: "const SkipCount = 1;",
    },
];

for (const row of MARKER_ROWS) {
    test(`scanSuppressionLine reports ${row.name}`, () => {
        // Act
        const matches = scanSuppressionLine({ text: row.positive, line: 5 });

        // Assert
        assert.deepEqual(matches, [
            {
                kind: row.kind,
                line: 5,
                marker: row.marker,
                text: row.positive,
            },
        ]);
    });

    test(`scanSuppressionLine ignores the negative ${row.name} spelling`, () => {
        // Act
        const matches = scanSuppressionLine({ text: row.negative, line: 5 });

        // Assert
        assert.deepEqual(matches, []);
    });
}

test("scanSuppressionLine reports every marker on one line in grammar order", () => {
    // Arrange
    const text = "// @ts-ignore NOSONAR test.skip(1)";

    // Act
    const matches = scanSuppressionLine({ text, line: 12 });

    // Assert
    assert.deepEqual(matches, [
        {
            kind: "disabled-rule",
            line: 12,
            marker: "NOSONAR",
            text,
        },
        {
            kind: "disabled-rule",
            line: 12,
            marker: "@ts-ignore",
            text,
        },
        {
            kind: "skip-or-focus",
            line: 12,
            marker: ".skip(",
            text,
        },
    ]);
});

test("scanSuppressionLine ignores an empty line", () => {
    // Act & Assert
    assert.deepEqual(scanSuppressionLine({ text: "", line: 1 }), []);
});

test("scanSuppressionLine ignores a whitespace-only line", () => {
    // Act & Assert
    assert.deepEqual(scanSuppressionLine({ text: "   ", line: 1 }), []);
});

// Why not use property here: three audit-only spellings outside the reflect
// surface's historical marker set, an explicit contract list.
const REFLECT_EXCLUDED_ROWS = [
    { name: "nosonar", text: "// NOSONAR" },
    { name: "v8Ignore", text: "/* v8 ignore next */" },
    { name: "todoCall", text: 'test.todo("later");' },
] as const;

for (const row of REFLECT_EXCLUDED_ROWS) {
    test(`scanSuppressionLine reflect surface ignores ${row.name}`, () => {
        // Act & Assert
        assert.deepEqual(
            scanSuppressionLine({
                text: row.text,
                line: 1,
                surface: "reflect",
            }),
            [],
        );
    });
}

test("scanSuppressionLine reflect surface keeps an original marker", () => {
    // Arrange
    const text = "// eslint-disable-next-line complexity";

    // Act & Assert
    assert.deepEqual(
        scanSuppressionLine({ text, line: 3, surface: "reflect" }),
        [
            {
                kind: "disabled-rule",
                line: 3,
                marker: "eslint-disable",
                text,
            },
        ],
    );
});

// Why not use property here: the two non-code extensions are a fixed
// contract list, not a generated domain.
const SOURCE_FILE_ROWS = [
    { file: "src/a.mts", expected: true },
    { file: "README.md", expected: false },
    { file: "meta.json", expected: false },
] as const;

for (const row of SOURCE_FILE_ROWS) {
    test(`isMarkerSourceFile ${row.file} returns ${row.expected}`, () => {
        // Act & Assert
        assert.equal(isMarkerSourceFile({ file: row.file }), row.expected);
    });
}
