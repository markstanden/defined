// Tests for core/test-review/discovery.mts: the discovery-parity rule.
// Run: node --test runtime/core/test-review/discovery.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    isTestFilePath,
    reviewDiscovery,
    type SuiteCommand,
} from "./discovery.mts";

/** One declared suite command, rooted at the repo. */
function suite(command: string, dir?: string): SuiteCommand {
    return { command, dir, source: ".defined.json" };
}

/** A map of repo-relative test sources, for the file-level why-note. */
function sources(entries: Record<string, string> = {}): Map<string, string> {
    return new Map(Object.entries(entries));
}

// Why use multi-statement-act here: one behaviour (the accepted and rejected
// file-name shapes), with the failing row named by its value.
test("isTestFilePath recognises Node test file names only", () => {
    // Act & Assert
    assert.equal(isTestFilePath("src/foo.test.ts"), true);
    assert.equal(isTestFilePath("src/foo.spec.mts"), true);
    assert.equal(isTestFilePath("src/foo.test.tsx"), true);
    assert.equal(isTestFilePath("src/foo.spec.cjs"), true);
    assert.equal(isTestFilePath("src/foo.ts"), false);
    assert.equal(isTestFilePath("src/foo.test.cs"), false);
    assert.equal(isTestFilePath("src/contest.ts"), false);
});

test("reviewDiscovery reports an orphan test file no selector reaches", () => {
    // Arrange — the selector reaches a unit file, never the orphan.
    const input = {
        trackedFiles: ["src/foo.test.ts", "src/foo.ts", "tests/a.test.ts"],
        commands: [suite("node --test 'tests/*.test.ts'")],
        fileContents: sources(),
    };

    // Act
    const report = reviewDiscovery(input);

    // Assert
    assert.equal(report.unproven, null);
    assert.deepEqual(report.findings, [
        {
            rule: "test-discovery-parity",
            file: "src/foo.test.ts",
            line: 1,
            message:
                'test file "src/foo.test.ts" is not reached by any declared suite command',
        },
    ]);
});

test("reviewDiscovery leaves a matched test file silent", () => {
    // Arrange
    const input = {
        trackedFiles: ["tests/a.test.ts", "tests/b.test.ts"],
        commands: [suite("node --test 'tests/*.test.ts'")],
        fileContents: sources(),
    };

    // Act
    const report = reviewDiscovery(input);

    // Assert
    assert.deepEqual(report.findings, []);
});

test("reviewDiscovery reports a selector that reaches no tracked file", () => {
    // Arrange
    const input = {
        trackedFiles: ["src/foo.test.ts"],
        commands: [suite("node --test 'tests/*.test.ts' src/foo.test.ts")],
        fileContents: sources(),
    };

    // Act
    const report = reviewDiscovery(input);

    // Assert
    assert.deepEqual(report.findings, [
        {
            rule: "test-discovery-parity",
            file: ".defined.json",
            line: 1,
            message:
                'suite selector "tests/*.test.ts" reaches no tracked file (stale or mistyped)',
        },
    ]);
});

test("reviewDiscovery unions multiple selectors", () => {
    // Arrange — one file per selector, both reached.
    const input = {
        trackedFiles: ["cli/a.test.mts", "lib/b.test.mts"],
        commands: [suite("node --test 'cli/*.test.mts' 'lib/*.test.mts'")],
        fileContents: sources(),
    };

    // Act
    const report = reviewDiscovery(input);

    // Assert
    assert.deepEqual(report.findings, []);
});

test("reviewDiscovery reads an unquoted selector too", () => {
    // Arrange
    const input = {
        trackedFiles: ["tests/a.test.ts"],
        commands: [suite("node --test tests/*.test.ts")],
        fileContents: sources(),
    };

    // Act
    const report = reviewDiscovery(input);

    // Assert
    assert.deepEqual(report.findings, []);
});

test("reviewDiscovery reads selectors from a declared script", () => {
    // Arrange — the command names quality/tests.sh, which carries the globs.
    const input = {
        trackedFiles: ["src/a.test.ts", "quality/tests.sh"],
        commands: [suite("quality/tests.sh")],
        scripts: new Map([
            [
                "quality/tests.sh",
                "#!/usr/bin/env bash\nnode --test 'src/**/*.test.ts'\n",
            ],
        ]),
        fileContents: sources(),
    };

    // Act
    const report = reviewDiscovery(input);

    // Assert
    assert.deepEqual(report.findings, []);
});

test("reviewDiscovery reports an opaque command as unproven", () => {
    // Arrange
    const input = {
        trackedFiles: ["src/a.test.ts"],
        commands: [suite("npm test")],
        fileContents: sources(),
    };

    // Act
    const report = reviewDiscovery(input);

    // Assert
    assert.deepEqual(report.findings, []);
    assert.match(report.unproven ?? "", /opaque/u);
});

test("reviewDiscovery reports no command as unproven", () => {
    // Act
    const report = reviewDiscovery({
        trackedFiles: ["src/a.test.ts"],
        commands: [],
        fileContents: sources(),
    });

    // Assert
    assert.deepEqual(report.findings, []);
    assert.match(report.unproven ?? "", /no declared suite command/u);
});

test("reviewDiscovery honours a file-level why-note", () => {
    // Arrange — the integration suite is deliberately separate.
    const input = {
        trackedFiles: ["integration/a.test.ts", "unit/b.test.ts"],
        commands: [suite("node --test 'unit/**/*.test.ts'")],
        fileContents: sources({
            "integration/a.test.ts":
                "// Why use test-discovery-parity here: the integration suite runs in its own pipeline job.\nimport { test } from 'node:test';\n",
        }),
    };

    // Act
    const report = reviewDiscovery(input);

    // Assert
    assert.deepEqual(report.findings, []);
});

test("reviewDiscovery does not honour a vacuous why-note", () => {
    // Arrange
    const input = {
        trackedFiles: ["integration/a.test.ts", "unit/b.test.ts"],
        commands: [suite("node --test 'unit/**/*.test.ts'")],
        fileContents: sources({
            "integration/a.test.ts":
                "// Why use test-discovery-parity here: intentional\nimport { test } from 'node:test';\n",
        }),
    };

    // Act
    const report = reviewDiscovery(input);

    // Assert
    assert.equal(report.findings[0]?.rule, "test-discovery-parity");
});

test("reviewDiscovery applies a package directory to a relative selector", () => {
    // Arrange — the check runs inside the workspace, so its glob is relative.
    const input = {
        trackedFiles: ["web/src/a.test.ts"],
        commands: [suite("node --test 'src/*.test.ts'", "web")],
        fileContents: sources(),
    };

    // Act
    const report = reviewDiscovery(input);

    // Assert
    assert.deepEqual(report.findings, []);
});

test("reviewDiscovery reports an unread suite script as unproven", () => {
    // Arrange — the command names a script the detector was not given.
    const input = {
        trackedFiles: ["unit/a.test.ts"],
        commands: [suite("quality/tests.sh")],
        fileContents: sources(),
    };

    // Act
    const report = reviewDiscovery(input);

    // Assert
    assert.deepEqual(report.findings, []);
    assert.match(report.unproven ?? "", /was not read/u);
});

test("reviewDiscovery reports a shell-expanded selector as unproven", () => {
    // Arrange — the glob is assembled by the shell, so it cannot be read.
    const input = {
        trackedFiles: ["unit/a.test.ts"],
        commands: [suite("node --test '$DIR/*.test.ts'")],
        fileContents: sources(),
    };

    // Act
    const report = reviewDiscovery(input);

    // Assert
    assert.deepEqual(report.findings, []);
    assert.match(report.unproven ?? "", /shell expansion/u);
});

test("reviewDiscovery reports a script's shell-expanded selector as unproven", () => {
    // Arrange
    const input = {
        trackedFiles: ["unit/a.test.ts", "quality/tests.sh"],
        commands: [suite("quality/tests.sh")],
        scripts: new Map([
            ["quality/tests.sh", 'node --test "$DIR/*.test.ts"\n'],
        ]),
        fileContents: sources(),
    };

    // Act
    const report = reviewDiscovery(input);

    // Assert
    assert.deepEqual(report.findings, []);
    assert.match(report.unproven ?? "", /shell expansion/u);
});

test("reviewDiscovery roots a selector already carrying its package dir", () => {
    // Arrange — a trailing-slash dir and a selector already below it.
    const input = {
        trackedFiles: ["web/src/a.test.ts"],
        commands: [suite("node --test 'web/src/*.test.ts'", "web/")],
        fileContents: sources(),
    };

    // Act
    const report = reviewDiscovery(input);

    // Assert
    assert.deepEqual(report.findings, []);
});

test("reviewDiscovery treats a selector outside the inventory as stale", () => {
    // Arrange — a directory glob that matches no tracked file.
    const input = {
        trackedFiles: ["src/a.test.ts"],
        commands: [suite("node --test 'src/a.test.ts' 'missing/**/*.test.ts'")],
        fileContents: sources(),
    };

    // Act
    const report = reviewDiscovery(input);

    // Assert
    assert.deepEqual(
        report.findings.map((finding) => finding.message),
        [
            'suite selector "missing/**/*.test.ts" reaches no tracked file (stale or mistyped)',
        ],
    );
});
