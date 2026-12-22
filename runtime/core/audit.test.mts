// Tests for core/audit.mts: audit findings, hint attachment and JSON render.
// Run: node --test runtime/core/audit.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Diagnostic } from "./report.mts";
import { renderAudit, markerFindings, type AuditScope } from "./audit.mts";
import { auditConfig } from "./audit-config.mts";

const EMPTY_DECLARATIONS = {
    pureModules: [],
    commands: [],
    queries: [],
    adapters: [],
    frontier: [],
};
const REPO_SCOPE: AuditScope = { mode: "repo", files: [] };

function knownAuditRule(rule: string): boolean {
    return rule.startsWith("audit/");
}

function rawFinding(rule: string): Diagnostic {
    return {
        check: "audit",
        kind: "finding",
        rule,
        message: `message for ${rule}`,
        file: ".defined.json",
    };
}

test("renderAudit_emptyMin_rendersTheBareAuditedLine", () => {
    // Act & Assert
    assert.equal(
        renderAudit({
            findings: [],
            scope: REPO_SCOPE,
            declarations: EMPTY_DECLARATIONS,
            presentation: "min",
            isKnownRule: knownAuditRule,
        }),
        '{"status":"audited"}',
    );
});

test("renderAudit_configAndMarkerFindings_matchesTheTargetLine", () => {
    // Arrange
    const configText = JSON.stringify({
        coverage: {
            node: {
                command: "node --test --coverage",
                exclude: ["**/*.test.mts"],
            },
        },
    });
    const findings = [
        ...auditConfig({ configText, sonarText: null }),
        ...markerFindings({
            file: "lib/proc.mts",
            text: `${"\n".repeat(11)}// eslint-disable-next-line house/no-boolean-flag\n`,
        }),
    ];

    // Act
    const line = renderAudit({
        findings,
        scope: REPO_SCOPE,
        declarations: EMPTY_DECLARATIONS,
        presentation: "min",
        isKnownRule: knownAuditRule,
    });

    // Assert
    assert.equal(
        line,
        '{"status":"audited","findings":[{"check":"audit","kind":"finding","rule":"audit/coverage-exclusion","message":"coverage exclusion configured: \\"**/*.test.mts\\" (node) — files behind it are never measured","file":".defined.json","hint":"defined explain audit/coverage-exclusion"},{"check":"audit","kind":"finding","rule":"audit/suppression-marker","message":"suppression marker: eslint-disable","file":"lib/proc.mts","line":12,"source":"// eslint-disable-next-line house/no-boolean-flag","hint":"defined explain audit/suppression-marker"}]}',
    );
});

test("renderAudit_full_addsScopeAndDeclarations", () => {
    // Arrange
    const scope: AuditScope = {
        mode: "diff",
        files: ["lib/proc.mts"],
        base: "a".repeat(40),
        mergeBase: "b".repeat(40),
        head: "c".repeat(40),
    };
    const declarations = {
        pureModules: ["lib/a.mts"],
        commands: [{ file: "lib/a.mts", name: "save" }],
        queries: [],
        adapters: ["lib/proc.mts"],
        frontier: ["lib/a.mts", "lib/proc.mts"],
    };

    // Act
    const line = renderAudit({
        findings: [],
        scope,
        declarations,
        presentation: "full",
        isKnownRule: knownAuditRule,
    });

    // Assert
    assert.deepEqual(JSON.parse(line), {
        status: "audited",
        scope,
        declarations,
    });
});

test("renderAudit_configAndMarkerFindings_orderConfigFirstThenCallerOrder", () => {
    // Arrange
    const findings = [
        rawFinding("audit/config-invalid"),
        rawFinding("audit/suppression-marker"),
        rawFinding("audit/config-weakening"),
        rawFinding("audit/purity-undeclared"),
    ];

    // Act
    const parsed = JSON.parse(
        renderAudit({
            findings,
            scope: REPO_SCOPE,
            declarations: EMPTY_DECLARATIONS,
            presentation: "min",
            isKnownRule: knownAuditRule,
        }),
    ) as { findings: Diagnostic[] };

    // Assert
    assert.deepEqual(
        parsed.findings.map((finding) => finding.rule),
        [
            "audit/config-weakening",
            "audit/purity-undeclared",
            "audit/config-invalid",
            "audit/suppression-marker",
        ],
    );
});

test("renderAudit_mixedMarkersAcrossLines_keepCallerFileAndLineOrder", () => {
    // Arrange — markers arrive in inventory file order then line order.
    const lateSuppression: Diagnostic = {
        check: "audit",
        kind: "finding",
        rule: "audit/suppression-marker",
        message: "suppression marker: eslint-disable",
        file: "lib/b.mts",
        line: 10,
        source: "// eslint-disable-next-line complexity",
    };
    const earlySkip: Diagnostic = {
        check: "audit",
        kind: "finding",
        rule: "audit/skip-or-focus",
        message: "skip or focus marker: .skip(",
        file: "lib/a.mts",
        line: 2,
        source: 'test.skip("later", () => {});',
    };
    const sameFileLateSuppression: Diagnostic = {
        ...lateSuppression,
        file: "lib/a.mts",
        line: 8,
    };

    // Act
    const parsed = JSON.parse(
        renderAudit({
            findings: [
                rawFinding("audit/config-invalid"),
                earlySkip,
                sameFileLateSuppression,
                lateSuppression,
            ],
            scope: REPO_SCOPE,
            declarations: EMPTY_DECLARATIONS,
            presentation: "min",
            isKnownRule: knownAuditRule,
        }),
    ) as { findings: Diagnostic[] };

    // Assert
    assert.deepEqual(
        parsed.findings.map((finding) => [
            finding.rule,
            finding.file,
            finding.line,
        ]),
        [
            ["audit/config-invalid", ".defined.json", undefined],
            ["audit/skip-or-focus", "lib/a.mts", 2],
            ["audit/suppression-marker", "lib/a.mts", 8],
            ["audit/suppression-marker", "lib/b.mts", 10],
        ],
    );
});

test("renderAudit_knownRule_getsAHint", () => {
    // Arrange
    const finding = rawFinding("audit/config-weakening");

    // Act
    const parsed = JSON.parse(
        renderAudit({
            findings: [finding],
            scope: REPO_SCOPE,
            declarations: EMPTY_DECLARATIONS,
            presentation: "min",
            isKnownRule: (rule) => rule === "audit/config-weakening",
        }),
    ) as { findings: Diagnostic[] };

    // Assert
    assert.equal(
        parsed.findings[0]!.hint,
        "defined explain audit/config-weakening",
    );
});

test("renderAudit_unknownRule_getsNoHint", () => {
    // Arrange — include a ranked finding so ordering compares the unknown rank.
    const findings = [
        rawFinding("audit/config-weakening"),
        rawFinding("custom/unknown"),
    ];

    // Act
    const parsed = JSON.parse(
        renderAudit({
            findings,
            scope: REPO_SCOPE,
            declarations: EMPTY_DECLARATIONS,
            presentation: "min",
            isKnownRule: (rule) => rule === "audit/config-weakening",
        }),
    ) as { findings: Diagnostic[] };

    // Assert
    const unknown = parsed.findings.find(
        (finding) => finding.rule === "custom/unknown",
    )!;
    assert.equal(Object.hasOwn(unknown, "hint"), false);
});

test("renderAudit_withoutAKnownRuleChecker_addsNoHint", () => {
    // Arrange
    const finding = rawFinding("audit/config-weakening");

    // Act
    const parsed = JSON.parse(
        renderAudit({
            findings: [finding],
            scope: REPO_SCOPE,
            declarations: EMPTY_DECLARATIONS,
            presentation: "min",
        }),
    ) as { findings: Diagnostic[] };

    // Assert
    assert.equal(Object.hasOwn(parsed.findings[0]!, "hint"), false);
});

test("renderAudit_findingWithoutRule_hasNoHintAndSortsLast", () => {
    // Arrange
    const finding: Diagnostic = {
        check: "audit",
        kind: "finding",
        message: "rule-less finding",
        file: ".defined.json",
    };

    // Act
    const parsed = JSON.parse(
        renderAudit({
            findings: [finding, rawFinding("audit/config-weakening")],
            scope: REPO_SCOPE,
            declarations: EMPTY_DECLARATIONS,
            presentation: "min",
            isKnownRule: knownAuditRule,
        }),
    ) as { findings: Diagnostic[] };

    // Assert
    assert.equal(parsed.findings.at(-1)!.message, "rule-less finding");
    assert.equal(Object.hasOwn(parsed.findings.at(-1)!, "hint"), false);
});

test("renderAudit_doesNotMutateTheInputFindings", () => {
    // Arrange
    const finding = rawFinding("audit/config-weakening");

    // Act
    renderAudit({
        findings: [finding],
        scope: REPO_SCOPE,
        declarations: EMPTY_DECLARATIONS,
        presentation: "min",
        isKnownRule: knownAuditRule,
    });

    // Assert
    assert.equal(Object.hasOwn(finding, "hint"), false);
});

test("markerFindings_skipMarkerInTestFile_returnsSkipOrFocusFinding", () => {
    // Arrange
    const text = ["const a = 1;", 'test.skip("later", () => {});'].join("\n");

    // Act & Assert
    assert.deepEqual(markerFindings({ file: "lib/a.test.mts", text }), [
        {
            check: "audit",
            kind: "finding",
            rule: "audit/skip-or-focus",
            message: "skip or focus marker: .skip(",
            file: "lib/a.test.mts",
            line: 2,
            source: 'test.skip("later", () => {});',
        },
    ]);
});

test("markerFindings_cleanSource_returnsNoFindings", () => {
    // Act & Assert
    assert.deepEqual(
        markerFindings({
            file: "lib/a.mts",
            text: "export const value = 1;\n",
        }),
        [],
    );
});

test("markerFindings_stringLiteral_returnsNoFindings", () => {
    // Act & Assert
    assert.deepEqual(
        markerFindings({
            file: "lib/a.mts",
            text: 'const sample = "test.skip(1); // @ts-ignore";\n',
        }),
        [],
    );
});

test("markerFindings_templateLiteralAcrossLines_returnsNoFindings", () => {
    // Arrange — the marker-like line sits inside a multi-line template literal.
    const text = [
        "const template = `",
        "script:post-response {",
        "  // @ts-ignore",
        "  expect(res.status).to.equal(200);",
        "}",
        "`;",
        "",
    ].join("\n");

    // Act & Assert
    assert.deepEqual(markerFindings({ file: "fixtures/build.mjs", text }), []);
});

test("markerFindings_regexLiteral_returnsNoFindings", () => {
    // Act & Assert
    assert.deepEqual(
        markerFindings({
            file: "lib/scan.mts",
            text: "const skip = /pytest\\.mark\\.skip(?:if)?\\b/.exec(text);\n",
        }),
        [],
    );
});

test("markerFindings_regexAfterReturnWithQuote_reportsFollowingMarker", () => {
    // Arrange
    const text = 'return /"/.test(x); // @ts-ignore';

    // Act & Assert
    assert.deepEqual(markerFindings({ file: "lib/scan.mts", text }), [
        {
            check: "audit",
            kind: "finding",
            rule: "audit/suppression-marker",
            message: "suppression marker: @ts-ignore",
            file: "lib/scan.mts",
            line: 1,
            source: text,
        },
    ]);
});

test("markerFindings_regexAfterReturnContainingMarkerWord_returnsNoFindings", () => {
    // Arrange
    const text = "return /noqa/u.test(x);\n";

    // Act & Assert
    assert.deepEqual(markerFindings({ file: "lib/scan.mts", text }), []);
});

test("markerFindings_stringAndCodeOnOneLine_reportsOnlyTheRealMarker", () => {
    // Arrange
    const text = 'const sample = "test.skip("; test.only("x", () => {});\n';

    // Act & Assert
    assert.deepEqual(markerFindings({ file: "lib/a.test.mts", text }), [
        {
            check: "audit",
            kind: "finding",
            rule: "audit/skip-or-focus",
            message: "skip or focus marker: .only(",
            file: "lib/a.test.mts",
            line: 1,
            source: text.trim(),
        },
    ]);
});

const NON_JS_COMMENT_CASES = [
    {
        name: "shell",
        file: "scripts/build.sh",
        text: "# don't touch\n# NOSONAR\n",
        marker: "NOSONAR",
    },
    {
        name: "Python",
        file: "tools/scan.py",
        text: "# don't panic\n# noqa\n",
        marker: "noqa",
    },
];

for (const row of NON_JS_COMMENT_CASES) {
    test(`markerFindings_${row.name}CommentWithApostrophe_reportsFollowingMarker`, () => {
        // Arrange
        const lines = row.text.split("\n");

        // Act
        const findings = markerFindings({ file: row.file, text: row.text });

        // Assert
        assert.deepEqual(findings, [
            {
                check: "audit",
                kind: "finding",
                rule: "audit/suppression-marker",
                message: `suppression marker: ${row.marker}`,
                file: row.file,
                line: 2,
                source: lines[1]!,
            },
        ]);
    });
}

test("markerFindings_typescriptCommentWithApostrophe_reportsFollowingMarker", () => {
    // Arrange
    const text = "// don't panic\n// @ts-ignore\n";

    // Act & Assert
    assert.deepEqual(markerFindings({ file: "lib/audit.mts", text }), [
        {
            check: "audit",
            kind: "finding",
            rule: "audit/suppression-marker",
            message: "suppression marker: @ts-ignore",
            file: "lib/audit.mts",
            line: 2,
            source: "// @ts-ignore",
        },
    ]);
});

const JSX_APOSTROPHE_CASES = [
    { name: "jsx", file: "components/view.jsx" },
    { name: "tsx", file: "components/view.tsx" },
];

for (const row of JSX_APOSTROPHE_CASES) {
    test(`markerFindings_${row.name}TextWithApostrophe_reportsFollowingMarker`, () => {
        // Arrange
        const text =
            "export const View = () => <p>don't panic</p>;\n// @ts-ignore\n";

        // Act & Assert
        assert.deepEqual(markerFindings({ file: row.file, text }), [
            {
                check: "audit",
                kind: "finding",
                rule: "audit/suppression-marker",
                message: "suppression marker: @ts-ignore",
                file: row.file,
                line: 2,
                source: "// @ts-ignore",
            },
        ]);
    });
}
