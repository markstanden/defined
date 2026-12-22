// End-to-end audit fixture: a temp git repo through the real wiring in all
// three modes.
// Run: node --test runtime/audit-fixture.test.mts

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { auditReport } from "./lib/audit-wiring.mts";
import type { Environment } from "./lib/adapters/env.mts";
import type { Diagnostic } from "./core/report.mts";
import { makeGitRepo, removeFixtureRepo } from "./test-helpers.mts";

// The gate's read-only verify lends GIT_DIR/GIT_WORK_TREE/GIT_OPTIONAL_LOCKS
// to scratch children; this fixture suite removes them from the test process so
// its git commands target their own temporary repositories.
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_OPTIONAL_LOCKS"]) {
    delete process.env[key];
}

const NO_BASE_ENV: Environment = {
    read: () => undefined,
    all: () => ({}),
    tmpdir: () => "/tmp",
    homedir: () => "/home",
    cpuModel: () => "Test CPU",
    logicalCores: () => 1,
};

const CONFIG = JSON.stringify(
    {
        eslint: { disable: true },
        coverage: {
            node: {
                command: "node --test --coverage",
                exclude: ["**/*.test.mts"],
                source: ["lib/**", "src/**"],
            },
        },
        legacyCodebase: {
            migrations: [
                {
                    rule: "coverage.fileMinimums.line",
                    from: 90,
                    to: 100,
                    owner: "mark",
                    ticket: "t-1",
                    due: "2027-02-01",
                },
            ],
        },
        purity: {
            pureModules: ["lib/pure.mts"],
            effects: {
                scope: ["lib/**", "src/**"],
                allow: { "lib/adapter.mts": ["fs"] },
            },
        },
    },
    null,
    4,
);

const FILES: Record<string, string> = {
    ".defined.json": `${CONFIG}\n`,
    "README.md": "eslint-disable is a marker in docs and must be skipped\n",
    "sonar-project.properties": "sonar.exclusions=**/*.min.js\n",
    "lib/adapter.mts": [
        "// eslint-disable-next-line complexity",
        'export function read(): string { return "x"; }',
        "",
    ].join("\n"),
    "lib/pure.mts": [
        "export function add(left: number, right: number): number {",
        "    return left + right;",
        "}",
        "",
    ].join("\n"),
    "lib/skip.test.mts": ['test.skip("later", () => {});', ""].join("\n"),
    "src/app.mts": "export const app = 1;\n",
    "tools/orphan.mts": "export const orphan = 1;\n",
};

async function makeFixture(): Promise<string> {
    return makeGitRepo({ files: FILES, prefix: "audit-fixture-" });
}

function parsed(line: string): {
    status: string;
    findings?: Diagnostic[];
    scope?: Record<string, unknown>;
} {
    return JSON.parse(line) as {
        status: string;
        findings?: Diagnostic[];
        scope?: Record<string, unknown>;
    };
}

function triples(findings: readonly Diagnostic[] | undefined) {
    return (findings ?? []).map((finding) => [
        finding.rule,
        finding.file ?? null,
        finding.line ?? null,
    ]);
}

const BASE_FINDINGS = [
    ["audit/config-weakening", ".defined.json", null],
    ["audit/coverage-exclusion", ".defined.json", null],
    ["audit/legacy-migration", ".defined.json", null],
    ["audit/sonar-exclusion", "sonar-project.properties", 1],
    ["audit/undeclared-file", "tools/orphan.mts", null],
];

test("auditFixture_repoMode_reportsConfigDeclarationsAndAllMarkers", async () => {
    // Arrange
    const root = await makeFixture();
    try {
        // Act
        const outcome = await auditReport({
            repoRoot: root,
            mode: "repo",
            presentation: "full",
            deps: { env: NO_BASE_ENV },
        });

        // Assert
        assert.equal(outcome.kind, "ok");
        if (outcome.kind !== "ok") {
            return;
        }
        const output = parsed(outcome.line);
        assert.equal(output.status, "audited");
        assert.deepEqual(output.scope, {
            mode: "repo",
            files: [
                "lib/adapter.mts",
                "lib/pure.mts",
                "lib/skip.test.mts",
                "sonar-project.properties",
                "src/app.mts",
                "tools/orphan.mts",
            ],
        });
        assert.deepEqual(triples(output.findings), [
            ...BASE_FINDINGS,
            ["audit/suppression-marker", "lib/adapter.mts", 1],
            ["audit/skip-or-focus", "lib/skip.test.mts", 1],
        ]);
    } finally {
        await removeFixtureRepo(root);
    }
});

test("auditFixture_filesMode_scansOnlyNamedMarkerFiles", async () => {
    // Arrange
    const root = await makeFixture();
    try {
        // Act
        const outcome = await auditReport({
            repoRoot: root,
            mode: "files",
            files: ["lib/adapter.mts"],
            presentation: "full",
            deps: { env: NO_BASE_ENV },
        });

        // Assert
        assert.equal(outcome.kind, "ok");
        if (outcome.kind !== "ok") {
            return;
        }
        const output = parsed(outcome.line);
        assert.deepEqual(output.scope, {
            mode: "files",
            files: ["lib/adapter.mts"],
        });
        assert.deepEqual(triples(output.findings), [
            ...BASE_FINDINGS,
            ["audit/suppression-marker", "lib/adapter.mts", 1],
        ]);
    } finally {
        await removeFixtureRepo(root);
    }
});

test("auditFixture_diffMode_scansWholeChangedAndUntrackedFiles", async () => {
    // Arrange
    const root = await makeFixture();
    try {
        await writeFile(
            join(root, "lib/adapter.mts"),
            [
                "// eslint-disable-next-line complexity",
                'export function read(): string { return "x"; }',
                "// touched",
                "",
            ].join("\n"),
        );
        await mkdir(join(root, "src"), { recursive: true });
        await writeFile(
            join(root, "src/new.mts"),
            'test.only("one", () => {});\n',
        );

        // Act
        const outcome = await auditReport({
            repoRoot: root,
            mode: "diff",
            presentation: "full",
            deps: { env: NO_BASE_ENV },
        });

        // Assert
        assert.equal(outcome.kind, "ok");
        if (outcome.kind !== "ok") {
            return;
        }
        const output = parsed(outcome.line);
        assert.equal(output.scope?.mode, "diff");
        assert.deepEqual(output.scope?.files, [
            "lib/adapter.mts",
            "src/new.mts",
        ]);
        assert.deepEqual(triples(output.findings), [
            ...BASE_FINDINGS,
            ["audit/suppression-marker", "lib/adapter.mts", 1],
            ["audit/skip-or-focus", "src/new.mts", 1],
        ]);
    } finally {
        await removeFixtureRepo(root);
    }
});

test("auditFixture_diffMode_untrackedOnly_reportsOnlyUntrackedMarkers", async () => {
    // Arrange
    const root = await makeFixture();
    try {
        await mkdir(join(root, "src"), { recursive: true });
        await writeFile(
            join(root, "src/new.mts"),
            'test.only("one", () => {});\n',
        );

        // Act
        const outcome = await auditReport({
            repoRoot: root,
            mode: "diff",
            presentation: "min",
            deps: { env: NO_BASE_ENV },
        });

        // Assert
        assert.equal(outcome.kind, "ok");
        if (outcome.kind !== "ok") {
            return;
        }
        const output = parsed(outcome.line);
        assert.deepEqual(triples(output.findings), [
            ...BASE_FINDINGS,
            ["audit/skip-or-focus", "src/new.mts", 1],
        ]);
    } finally {
        await removeFixtureRepo(root);
    }
});
