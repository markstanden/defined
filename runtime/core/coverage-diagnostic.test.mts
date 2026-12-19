// Tests for core/coverage-diagnostic.mts: recognising a Node --test coverage
// command for a diagnostic rerun and bounding that rerun's output.
// Run: node --test runtime/core/coverage-diagnostic.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    diagnosticTail,
    failureOutputTail,
    nodeTestDiagnosticCommand,
} from "./coverage-diagnostic.mts";

const DIAGNOSTIC_FLAGS =
    "--test-reporter=spec --test-reporter-destination=stdout";

// Why not use property here: the contract is a finite list of shell command
// shapes, and each row pins one exact recognition boundary.
for (const row of [
    {
        name: "inserts the visible reporter after --test",
        command: "node --test 'cli/*.test.mts'",
        expected: `node --test ${DIAGNOSTIC_FLAGS} 'cli/*.test.mts'`,
    },
    {
        name: "inserts after --test following a prefix command joined with &&",
        command:
            "mkdir -p coverage && node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info 'cli/*.test.mts'",
        expected:
            "mkdir -p coverage && node --test " +
            DIAGNOSTIC_FLAGS +
            " --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info 'cli/*.test.mts'",
    },
    {
        name: "recognises --test after another node flag",
        command: "node --experimental-test-coverage --test runtime/a.test.mts",
        expected: `node --experimental-test-coverage --test ${DIAGNOSTIC_FLAGS} runtime/a.test.mts`,
    },
    {
        name: "recognises a node path after environment assignments",
        command:
            "NODE_OPTIONS=--max-old-space-size=4096 node --test a.test.mts",
        expected: `NODE_OPTIONS=--max-old-space-size=4096 node --test ${DIAGNOSTIC_FLAGS} a.test.mts`,
    },
    {
        name: "recognises an underscore-and-digit environment assignment",
        command: "A_1=x node --test a.test.mts",
        expected: `A_1=x node --test ${DIAGNOSTIC_FLAGS} a.test.mts`,
    },
    {
        name: "rejects an environment-looking token starting with a digit",
        command: "1A=x node --test a.test.mts",
        expected: null,
    },
    {
        name: "recognises a node invocation after ||",
        command: "mkdir -p coverage || node --test a.test.mts",
        expected: `mkdir -p coverage || node --test ${DIAGNOSTIC_FLAGS} a.test.mts`,
    },
    {
        name: "ignores a separator inside single quotes",
        command: "node --test --test-name-pattern='a;b' a.test.mts",
        expected: `node --test ${DIAGNOSTIC_FLAGS} --test-name-pattern='a;b' a.test.mts`,
    },
    {
        name: "ignores a separator inside double quotes",
        command: 'node --test "a && b" a.test.mts',
        expected: `node --test ${DIAGNOSTIC_FLAGS} "a && b" a.test.mts`,
    },
    {
        name: "recognises an absolute node binary",
        command: "/usr/local/bin/node --test a.test.mts",
        expected: `/usr/local/bin/node --test ${DIAGNOSTIC_FLAGS} a.test.mts`,
    },
    {
        name: "trims trailing whitespace before inserting",
        command: "node --test a.test.mts\n",
        expected: `node --test ${DIAGNOSTIC_FLAGS} a.test.mts`,
    },
    {
        name: "rejects a non-node command",
        command: "npm test",
        expected: null,
    },
    {
        name: "rejects node without --test",
        command: "node script.mjs",
        expected: null,
    },
    {
        name: "rejects --test only as a prefix of another flag",
        command: "node --test-only a.test.mts",
        expected: null,
    },
    {
        name: "rejects node mentioned as an argument to another command",
        command: "echo node --test a.test.mts",
        expected: null,
    },
    {
        name: "rejects node --test followed by another command",
        command: "node --test a.test.mts; echo done",
        expected: null,
    },
    {
        name: "rejects an empty command",
        command: "   ",
        expected: null,
    },
]) {
    test(`nodeTestDiagnosticCommand_${row.name}`, () => {
        // Act & Assert
        assert.equal(
            nodeTestDiagnosticCommand({ command: row.command }),
            row.expected,
        );
    });
}

test("diagnosticTail_reportsEmptyOutputAsNoOutput", () => {
    // Act & Assert
    assert.equal(diagnosticTail({ stdout: " \n\t", stderr: "" }), "no output");
});

test("diagnosticTail_keepsStderrFirstThenStdout", () => {
    // Act & Assert
    assert.equal(
        diagnosticTail({ stdout: "  out line\n", stderr: "err line  " }),
        "err line\nout line",
    );
});

test("diagnosticTail_keepsExactlyThirtyLinesUnchanged", () => {
    // Arrange
    const lines = Array.from({ length: 30 }, (_, index) => `line-${index + 1}`);

    // Act
    const tail = diagnosticTail({ stdout: lines.join("\n"), stderr: "" });

    // Assert
    assert.equal(tail, lines.join("\n"));
});

test("diagnosticTail_dropsTheOldestLineBeyondThirty", () => {
    // Arrange
    const lines = Array.from({ length: 30 }, (_, index) => `line-${index + 1}`);
    const oneMore = ["line-0", ...lines];

    // Act
    const tail = diagnosticTail({ stdout: oneMore.join("\n"), stderr: "" });

    // Assert
    assert.equal(tail, lines.join("\n"));
});

test("diagnosticTail_boundsALongTailKeepingItsEnd", () => {
    // Arrange
    const longLine = "a".repeat(4100);

    // Act
    const tail = diagnosticTail({ stdout: longLine, stderr: "" });

    // Assert
    assert.equal(tail, `...${"a".repeat(3997)}`);
});

test("failureOutputTail_keepsOnlyTheFailingTestsBlock", () => {
    // Arrange — passing lines precede the reporter's failing-tests summary.
    const stdout = [
        "✔ passes first",
        "✔ passes second",
        "✖ failing tests:",
        "test at a.test.mts:1",
        "AssertionError: Expected 1 to equal 2",
    ].join("\n");

    // Act
    const tail = failureOutputTail({ stdout, stderr: "" });

    // Assert
    assert.equal(
        tail,
        [
            "✖ failing tests:",
            "test at a.test.mts:1",
            "AssertionError: Expected 1 to equal 2",
        ].join("\n"),
    );
});

test("failureOutputTail_recognisesATrimmedFailingTestsMarker", () => {
    // Arrange
    const stdout = "  ✖ failing tests:  \nfailed detail";

    // Act
    const tail = failureOutputTail({ stdout, stderr: "" });

    // Assert
    assert.equal(tail, "✖ failing tests:\nfailed detail");
});

test("failureOutputTail_fallsBackToTheBoundedTail", () => {
    // Arrange
    const lines = Array.from({ length: 32 }, (_, index) => `line-${index + 1}`);

    // Act
    const tail = failureOutputTail({ stdout: lines.join("\n"), stderr: "" });

    // Assert
    assert.equal(tail, lines.slice(2).join("\n"));
});

test("failureOutputTail_reportsEmptyOutputAsNoOutput", () => {
    // Act & Assert
    assert.equal(
        failureOutputTail({ stdout: " \n\t", stderr: "" }),
        "no output",
    );
});

test("failureOutputTail_keepsStderrBeforeStdoutWhenNoMarkerExists", () => {
    // Act & Assert
    assert.equal(
        failureOutputTail({ stdout: "out line", stderr: "err line" }),
        "err line\nout line",
    );
});

test("failureOutputTail_keepsStdoutAfterAStderrMarker", () => {
    // Arrange
    const stderr = "stderr noise\n✖ failing tests:\nfrom stderr";
    const stdout = "from stdout";

    // Act
    const tail = failureOutputTail({ stdout, stderr });

    // Assert
    assert.equal(tail, "✖ failing tests:\nfrom stderr\nfrom stdout");
});

test("failureOutputTail_boundsAMarkerBlockToThirtyLines", () => {
    // Arrange
    const lines = [
        "✖ failing tests:",
        ...Array.from({ length: 30 }, (_, index) => `failure-${index + 1}`),
    ];

    // Act
    const tail = failureOutputTail({ stdout: lines.join("\n"), stderr: "" });

    // Assert
    assert.equal(tail, lines.slice(-30).join("\n"));
});

test("failureOutputTail_boundsALongMarkerBlockToFourThousandCharacters", () => {
    // Arrange
    const longLine = "a".repeat(4100);
    const stdout = ["✖ failing tests:", longLine].join("\n");

    // Act
    const tail = failureOutputTail({ stdout, stderr: "" });

    // Assert
    assert.equal(tail, `...${"a".repeat(3997)}`);
});

test("failureOutputTail_ignoresALineWithExtraMarkerText", () => {
    // Arrange
    const stdout = "log: ✖ failing tests: not a marker\nline-2";

    // Act
    const tail = failureOutputTail({ stdout, stderr: "" });

    // Assert
    assert.equal(tail, stdout);
});

test("diagnosticTail_keepsExactlyFourThousandCharactersUnchanged", () => {
    // Arrange
    const line = "a".repeat(4000);

    // Act
    const tail = diagnosticTail({ stdout: line, stderr: "" });

    // Assert
    assert.equal(tail, line);
});
