// Tests for core/audit-config.mts: repo-config and Sonar exclusion findings.
// Run: node --test runtime/core/audit-config.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { auditConfig, parseSonarExclusions } from "./audit-config.mts";

const CONFIG_FILE = ".defined.json";
const SONAR_FILE = "sonar-project.properties";

function json(value: unknown): string {
    return JSON.stringify(value);
}

test("auditConfig_cleanConfig_returnsNoFindings", () => {
    // Act & Assert
    assert.deepEqual(
        auditConfig({
            configText: json({}),
            sonarText: null,
        }),
        [],
    );
});

test("auditConfig_missingConfig_returnsNoFindings", () => {
    // Act & Assert
    assert.deepEqual(auditConfig({ configText: null, sonarText: null }), []);
});

// Why not use property here: the three house disable switches are a fixed
// contract list, not a generated domain.
const DISABLE_SWITCH_ROWS = [
    {
        name: "eslint",
        config: { eslint: { disable: true } },
        message: "eslint.disable: disables the house ESLint floor",
    },
    {
        name: "dotnet",
        config: { dotnet: { disable: true } },
        message: "dotnet.disable: disables the house .NET steps",
    },
    {
        name: "typecheck",
        config: { typecheck: { disable: true } },
        message: "typecheck.disable: disables the house typecheck step",
    },
] as const;

for (const row of DISABLE_SWITCH_ROWS) {
    test(`auditConfig_${row.name}Disabled_reportsConfigWeakening`, () => {
        // Act & Assert
        assert.deepEqual(
            auditConfig({ configText: json(row.config), sonarText: null }),
            [
                {
                    check: "audit",
                    kind: "finding",
                    rule: "audit/config-weakening",
                    message: row.message,
                    file: CONFIG_FILE,
                },
            ],
        );
    });
}

// Why not use property here: the house line floor is the fixed boundary 80;
// the rows pin 80 itself and both sides.
const LINE_MINIMUM_ROWS = [
    {
        line: 79,
        findings: [
            {
                check: "audit",
                kind: "finding",
                rule: "audit/config-weakening",
                message:
                    "coverage.node.minimums.line: 79 is below the house minimum 80",
                file: CONFIG_FILE,
            },
        ],
    },
    { line: 80, findings: [] },
    { line: 81, findings: [] },
] as const;

for (const row of LINE_MINIMUM_ROWS) {
    test(`auditConfig_lineMinimum${row.line}_returnsExpectedFindings`, () => {
        // Arrange
        const configText = json({
            coverage: {
                node: {
                    command: "node --test --coverage",
                    minimums: { line: row.line },
                },
            },
        });

        // Act & Assert
        assert.deepEqual(
            auditConfig({ configText, sonarText: null }),
            row.findings,
        );
    });
}

test("auditConfig_scopeInclude_reportsConfigWeakening", () => {
    // Arrange
    const configText = json({
        scope: { include: ["src/**"] },
    });

    // Act & Assert
    assert.deepEqual(auditConfig({ configText, sonarText: null }), [
        {
            check: "audit",
            kind: "finding",
            rule: "audit/config-weakening",
            message:
                "scope.include: narrows the content checks to 1 selector(s)",
            file: CONFIG_FILE,
        },
    ]);
});

test("auditConfig_excludesAcrossTwoEcosystems_reportsEachInCodeUnitOrder", () => {
    // Arrange
    const configText = json({
        coverage: {
            node: {
                command: "node --test --coverage",
                exclude: ["node/**"],
            },
            dotnet: {
                command: "dotnet test",
                exclude: ["**/*.generated.cs"],
            },
        },
    });

    // Act & Assert
    assert.deepEqual(auditConfig({ configText, sonarText: null }), [
        {
            check: "audit",
            kind: "finding",
            rule: "audit/coverage-exclusion",
            message:
                'coverage exclusion configured: "**/*.generated.cs" (dotnet) — files behind it are never measured',
            file: CONFIG_FILE,
        },
        {
            check: "audit",
            kind: "finding",
            rule: "audit/coverage-exclusion",
            message:
                'coverage exclusion configured: "node/**" (node) — files behind it are never measured',
            file: CONFIG_FILE,
        },
    ]);
});

test("auditConfig_legacyMigration_reportsAllFieldsInTheMessage", () => {
    // Arrange
    const configText = json({
        legacyCodebase: {
            migrations: [
                {
                    rule: "coverage.fileMinimums.line",
                    from: 90,
                    to: 100,
                    owner: "mark",
                    ticket: "ticket-1",
                    due: "2027-02-01",
                },
            ],
        },
    });

    // Act & Assert
    assert.deepEqual(auditConfig({ configText, sonarText: null }), [
        {
            check: "audit",
            kind: "finding",
            rule: "audit/legacy-migration",
            message:
                "legacy migration: coverage.fileMinimums.line from 90 to 100 due 2027-02-01 ticket ticket-1 owner mark",
            file: CONFIG_FILE,
        },
    ]);
});

test("auditConfig_sonarLines_reportsOnlyActiveEntries", () => {
    // Arrange
    const sonarText = [
        "# sonar.exclusions=commented",
        "sonar.exclusions=**/*.min.js",
        "  sonar.coverage.exclusions=**/*.test.ts  ",
        "",
        "sonar.issue.ignore.multicriteria.e1.resourceKey=**/*.java",
        "sonar.projectKey=demo",
    ].join("\n");

    // Act & Assert
    assert.deepEqual(auditConfig({ configText: null, sonarText }), [
        {
            check: "audit",
            kind: "finding",
            rule: "audit/sonar-exclusion",
            message: "sonar exclusion: sonar.exclusions=**/*.min.js",
            file: SONAR_FILE,
            line: 2,
            source: "sonar.exclusions=**/*.min.js",
        },
        {
            check: "audit",
            kind: "finding",
            rule: "audit/sonar-exclusion",
            message: "sonar exclusion: sonar.coverage.exclusions=**/*.test.ts",
            file: SONAR_FILE,
            line: 3,
            source: "sonar.coverage.exclusions=**/*.test.ts",
        },
        {
            check: "audit",
            kind: "finding",
            rule: "audit/sonar-exclusion",
            message:
                "sonar exclusion: sonar.issue.ignore.multicriteria.e1.resourceKey=**/*.java",
            file: SONAR_FILE,
            line: 5,
            source: "sonar.issue.ignore.multicriteria.e1.resourceKey=**/*.java",
        },
    ]);
});

test("auditConfig_malformedConfigJson_returnsOneConfigInvalidFinding", () => {
    // Act & Assert
    assert.deepEqual(auditConfig({ configText: "{", sonarText: null }), [
        {
            check: "audit",
            kind: "finding",
            rule: "audit/config-invalid",
            message: "config invalid: .defined.json: invalid JSON",
            file: CONFIG_FILE,
        },
    ]);
});

test("auditConfig_schemaInvalidConfig_returnsOneConfigInvalidFinding", () => {
    // Act & Assert
    assert.deepEqual(
        auditConfig({
            configText: json({ version: "not-a-pin" }),
            sonarText: null,
        }),
        [
            {
                check: "audit",
                kind: "finding",
                rule: "audit/config-invalid",
                message:
                    'config invalid: .defined.json: "version" must be a 7–40 character hex SHA',
                file: CONFIG_FILE,
            },
        ],
    );
});

test("parseSonarExclusions_absentText_returnsEmpty", () => {
    // Act & Assert
    assert.deepEqual(parseSonarExclusions({ text: null }), []);
});

test("parseSonarExclusions_nonExclusionLines_areIgnored", () => {
    // Arrange
    const text = [
        "",
        "   ",
        "# sonar.exclusions=a",
        "sonar.projectKey=demo",
        "sonar.exclusions=",
    ].join("\n");

    // Act & Assert
    assert.deepEqual(parseSonarExclusions({ text }), []);
});
