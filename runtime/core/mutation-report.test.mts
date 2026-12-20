// Tests for runtime/core/mutation-report.mts: the survivor-ledger parsing,
// summary and comparison the audit's commands share. Pure; no Stryker run.
// Run: node --test runtime/core/mutation-report.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    codepointOrder,
    compareMutationReports,
    compareReport,
    compareSurvivors,
    lineHitsFromLcov,
    mutantRecord,
    parseDryRunNetMs,
    parseSurvivorsCsv,
    renderMutationBaseline,
    summariseMutation,
    survivorKey,
    type MutationReport,
    type Survivor,
} from "./mutation-report.mts";

/** One ledger row, with the identity fields a test does not vary. */
function survivor(overrides: Partial<Survivor> = {}): Survivor {
    return {
        file: "lib/a.mts",
        line: 10,
        column: 5,
        status: "Survived",
        mutator: "ConditionalExpression",
        replacement: "false",
        ...overrides,
    };
}

/** A mutant, with the fields a summary test does not vary. */
function mutant(
    status: string,
    line: number,
    overrides: Partial<{
        mutatorName: string;
        replacement: string;
        column: number;
        coveredBy: string[];
    }> = {},
): {
    mutatorName: string;
    replacement: string;
    status: string;
    coveredBy: string[];
    location: { start: { line: number; column: number } };
} {
    return {
        mutatorName: overrides.mutatorName ?? "ConditionalExpression",
        replacement: overrides.replacement ?? "false",
        status,
        coveredBy: overrides.coveredBy ?? [],
        location: { start: { line, column: overrides.column ?? 1 } },
    };
}

test("parseSurvivorsCsv reads the header-led ledger", () => {
    // Arrange
    const csv = [
        "file,line,column,status,mutator,replacement",
        'lib/a.mts,10,5,Survived,ConditionalExpression,"false"',
        'lib/b.mts,3,1,NoCoverage,ArithmeticOperator,"a, b"',
        "",
    ].join("\n");

    // Act
    const rows = parseSurvivorsCsv(csv);

    // Assert
    assert.deepEqual(rows, [
        survivor(),
        survivor({
            file: "lib/b.mts",
            line: 3,
            column: 1,
            status: "NoCoverage",
            mutator: "ArithmeticOperator",
            replacement: "a, b",
        }),
    ]);
});

test("parseSurvivorsCsv unescapes doubled quotes", () => {
    // Arrange
    const csv = [
        "file,line,column,status,mutator,replacement",
        'lib/a.mts,1,1,Survived,StringLiteral,"""quoted"""',
    ].join("\n");

    // Act
    const [row] = parseSurvivorsCsv(csv);

    // Assert
    assert.equal(row?.replacement, '"quoted"');
});

test("parseSurvivorsCsv skips a malformed row", () => {
    // Arrange
    const csv = [
        "file,line,column,status,mutator,replacement",
        "lib/a.mts,10,5,Survived",
        "lib/b.mts,3,1,Survived,BooleanLiteral,true",
    ].join("\n");

    // Act
    const rows = parseSurvivorsCsv(csv);

    // Assert
    assert.deepEqual(
        rows.map((row) => row.file),
        ["lib/b.mts"],
    );
});

test("a moved surviving mutant is unchanged, not removed and added", () => {
    // Act
    const diff = compareSurvivors(
        [survivor({ line: 10 })],
        [survivor({ line: 40, column: 9 })],
    );

    // Assert
    assert.deepEqual(diff, { added: [], removed: [], unchanged: 1 });
});

test("a changed replacement is a removal and an addition", () => {
    // Act
    const diff = compareSurvivors(
        [survivor({ replacement: "false" })],
        [survivor({ replacement: "true" })],
    );

    // Assert
    assert.deepEqual(
        diff.added.map((row) => row.replacement),
        ["true"],
    );
    assert.deepEqual(
        diff.removed.map((row) => row.replacement),
        ["false"],
    );
    assert.equal(diff.unchanged, 0);
});

test("a different mutator at the same site is its own identity", () => {
    // Act
    const diff = compareSurvivors(
        [survivor({ mutator: "BooleanLiteral" })],
        [survivor({ mutator: "ConditionalExpression" })],
    );

    // Assert
    assert.equal(diff.added.length, 1);
    assert.equal(diff.removed.length, 1);
});

test("the survivor key excludes line and column", () => {
    // Act & Assert
    assert.equal(
        survivorKey(survivor({ line: 1, column: 1 })),
        survivorKey(survivor({ line: 99, column: 42 })),
    );
});

test("parseDryRunNetMs reads the net time through ANSI colour", () => {
    // Arrange
    const log =
        "\u001b[32m06:48:36 (14508) INFO DryRunExecutor\u001b[39m Initial test run succeeded. Ran 103 tests in 18 seconds (net 10945.133901000001 ms, overhead 7318.866098999999 ms).\n";

    // Act & Assert
    assert.equal(parseDryRunNetMs(log), 10945.133901000001);
});

test("parseDryRunNetMs returns null when the line is absent", () => {
    // Act & Assert
    assert.equal(parseDryRunNetMs("no dry run here"), null);
});

test("two identical survivors are two identities, not one", () => {
    // Arrange — the same mutator and replacement at two lines.
    const before = [survivor({ line: 10 }), survivor({ line: 20 })];

    // Act — one of the two is gone after the change.
    const diff = compareSurvivors(before, [survivor({ line: 10 })]);

    // Assert
    assert.equal(diff.added.length, 0);
    assert.equal(diff.removed.length, 1);
    assert.equal(diff.unchanged, 1);
});

test("lineHitsFromLcov keeps the larger count for a duplicate record", () => {
    // Arrange
    const lcov = [
        "SF:lib/a.mts",
        "DA:10,0",
        "DA:11,2",
        "end_of_record",
        "SF:lib/a.mts",
        "DA:10,3",
        "end_of_record",
    ].join("\n");

    // Act
    const hits = lineHitsFromLcov(lcov);

    // Assert
    assert.equal(hits.get("lib/a.mts")?.get(10), 3);
    assert.equal(hits.get("lib/a.mts")?.get(11), 2);
});

// Why not use property here: the mutant statuses and CSV quoting are a fixed
// ledger contract, not a law over generated inputs.
const MUTANT_RECORD_CASES: readonly {
    readonly name: string;
    readonly status: string;
    readonly replacement?: string;
    readonly expected: {
        readonly status: string;
        readonly survivorMutator: string | null;
        readonly ledgerRow: string | null;
    };
}[] = [
    {
        name: "Survived",
        status: "Survived",
        expected: {
            status: "Survived",
            survivorMutator: "ConditionalExpression",
            ledgerRow: 'lib/a.mts,3,1,Survived,ConditionalExpression,"false"',
        },
    },
    {
        name: "SurvivedQuotedReplacement",
        status: "Survived",
        replacement: 'a "b"',
        expected: {
            status: "Survived",
            survivorMutator: "ConditionalExpression",
            ledgerRow: 'lib/a.mts,3,1,Survived,ConditionalExpression,"a ""b"""',
        },
    },
    {
        name: "SurvivedMultilineReplacement",
        status: "Survived",
        replacement: "a\r\nb\nc",
        expected: {
            status: "Survived",
            survivorMutator: "ConditionalExpression",
            ledgerRow:
                'lib/a.mts,3,1,Survived,ConditionalExpression,"a\\nb\\nc"',
        },
    },
    {
        name: "NoCoverage",
        status: "NoCoverage",
        expected: {
            status: "NoCoverage",
            survivorMutator: null,
            ledgerRow: 'lib/a.mts,3,1,NoCoverage,ConditionalExpression,"false"',
        },
    },
    {
        name: "Killed",
        status: "Killed",
        expected: {
            status: "Killed",
            survivorMutator: null,
            ledgerRow: null,
        },
    },
    {
        name: "Timeout",
        status: "Timeout",
        expected: {
            status: "Timeout",
            survivorMutator: null,
            ledgerRow: null,
        },
    },
];

for (const row of MUTANT_RECORD_CASES) {
    test(`mutantRecord_${row.name}_returnsMutantRecord`, () => {
        // Arrange
        const input = mutant(row.status, 3, {
            mutatorName: "ConditionalExpression",
            replacement: row.replacement ?? "false",
        });

        // Act
        const record = mutantRecord({ file: "lib/a.mts", mutant: input });

        // Assert
        assert.deepEqual(record, row.expected);
    });
}

test("mutantRecord_existingMutant_leavesInputUntouched", () => {
    // Arrange
    const input = mutant("Survived", 3, { replacement: 'a "b"' });
    const before = structuredClone(input);

    // Act
    mutantRecord({ file: "lib/a.mts", mutant: input });

    // Assert
    assert.deepEqual(input, before);
});

// Why not use property here: the three codepoint comparison outcomes are a
// fixed ordering boundary, not a law over generated strings.
const CODEPOINT_ORDER_CASES: readonly {
    readonly name: string;
    readonly left: string;
    readonly right: string;
    readonly expected: number;
}[] = [
    { name: "Before", left: "a", right: "b", expected: -1 },
    { name: "After", left: "b", right: "a", expected: 1 },
    { name: "Equal", left: "a", right: "a", expected: 0 },
    { name: "CaseMismatch", left: "a", right: "B", expected: 1 },
    { name: "AccentMismatch", left: "é", right: "z", expected: 1 },
];

for (const row of CODEPOINT_ORDER_CASES) {
    test(`codepointOrder_${row.name}_returnsExpectedOrder`, () => {
        // Act & Assert
        assert.equal(codepointOrder(row.left, row.right), row.expected);
    });
}

test("summariseMutation scores an empty report at zero", () => {
    // Arrange
    const report: MutationReport = { files: {} };

    // Act
    const summary = summariseMutation({ report, lcov: "" });

    // Assert
    assert.deepEqual(summary.totals, {
        mutants: 0,
        killed: 0,
        survived: 0,
        timeout: 0,
        noCoverage: 0,
    });
    assert.match(summary.console[0] ?? "", /strict=0\.00%/u);
});

test("summariseMutation scores no covered mutants at zero", () => {
    // Arrange
    const report: MutationReport = {
        files: {
            "lib/a.mts": { mutants: [mutant("NoCoverage", 1)] },
        },
    };

    // Act
    const summary = summariseMutation({ report, lcov: "" });

    // Assert
    assert.equal(summary.rows[0]?.coveredScore, "0.00");
});

test("summariseMutation sorts equal survivor counts by file", () => {
    // Arrange
    const report: MutationReport = {
        files: {
            "lib/b.mts": { mutants: [mutant("Survived", 1)] },
            "lib/a.mts": { mutants: [mutant("Survived", 1)] },
        },
    };

    // Act
    const summary = summariseMutation({ report, lcov: "" });

    // Assert
    assert.deepEqual(
        summary.rows.map((row) => row.file),
        ["lib/a.mts", "lib/b.mts"],
    );
});

test("summariseMutation orders mutator families by count then name", () => {
    // Arrange
    const report: MutationReport = {
        files: {
            "lib/a.mts": {
                mutants: [
                    mutant("Survived", 1, {
                        mutatorName: "ConditionalExpression",
                    }),
                    mutant("Survived", 2, { mutatorName: "BooleanLiteral" }),
                ],
            },
        },
    };

    // Act
    const summary = summariseMutation({ report, lcov: "" });

    // Assert
    assert.ok(
        summary.console.includes(
            "survivors by mutator: BooleanLiteral:1 ConditionalExpression:1",
        ),
    );
});

test("summariseMutation orders mutator families by survivor count", () => {
    // Arrange
    const report: MutationReport = {
        files: {
            "lib/a.mts": {
                mutants: [
                    mutant("Survived", 1, {
                        mutatorName: "ConditionalExpression",
                    }),
                    mutant("Survived", 2, {
                        mutatorName: "ConditionalExpression",
                    }),
                    mutant("Survived", 3, { mutatorName: "BooleanLiteral" }),
                ],
            },
        },
    };

    // Act
    const summary = summariseMutation({ report, lcov: "" });

    // Assert
    assert.ok(
        summary.console.includes(
            "survivors by mutator: ConditionalExpression:2 BooleanLiteral:1",
        ),
    );
});

test("summariseMutation merges status and mutator counts across files", () => {
    // Arrange
    const report: MutationReport = {
        files: {
            "lib/a.mts": {
                mutants: [
                    mutant("Killed", 1),
                    mutant("Survived", 2, {
                        mutatorName: "ConditionalExpression",
                    }),
                ],
            },
            "lib/b.mts": {
                mutants: [
                    mutant("Killed", 3),
                    mutant("Survived", 4, {
                        mutatorName: "ConditionalExpression",
                    }),
                    mutant("Survived", 5, { mutatorName: "BooleanLiteral" }),
                ],
            },
        },
    };

    // Act
    const summary = summariseMutation({ report, lcov: "" });

    // Assert
    assert.deepEqual(summary.mutantsByStatus, { Killed: 2, Survived: 3 });
    assert.deepEqual(summary.survivorsByMutator, {
        ConditionalExpression: 2,
        BooleanLiteral: 1,
    });
    assert.ok(summary.console.includes('statuses: {"Killed":2,"Survived":3}'));
    assert.ok(
        summary.console.includes(
            "survivors by mutator: ConditionalExpression:2 BooleanLiteral:1",
        ),
    );
});

test("summariseMutation ignores an empty test-file entry", () => {
    // Arrange
    const report: MutationReport = {
        files: {
            "lib/a.mts": { mutants: [mutant("Killed", 1)] },
        },
        testFiles: { "tests/empty.test.mts": {} },
    };

    // Act
    const summary = summariseMutation({ report, lcov: "" });

    // Assert
    assert.deepEqual(summary.notCoveringTests, []);
});

test("compareMutationReports converts duplicate timeouts back to survivors", () => {
    // Arrange
    const before: MutationReport = {
        files: {
            "lib/a.mts": {
                mutants: [mutant("Timeout", 10), mutant("Timeout", 10)],
            },
        },
    };
    const after: MutationReport = {
        files: {
            "lib/a.mts": {
                mutants: [mutant("Survived", 10), mutant("Survived", 10)],
            },
        },
    };

    // Act
    const diff = compareMutationReports(before, after);

    // Assert
    assert.deepEqual(diff.added, []);
    assert.deepEqual(
        diff.conversions.map((row) => `${row.from}->${row.to}`),
        ["Timeout->Survived", "Timeout->Survived"],
    );
});

test("compareMutationReports keeps a new survivor as an addition", () => {
    // Arrange
    const before: MutationReport = { files: {} };
    const after: MutationReport = {
        files: {
            "lib/a.mts": { mutants: [mutant("Survived", 10)] },
        },
    };

    // Act
    const diff = compareMutationReports(before, after);

    // Assert
    assert.equal(diff.added.length, 1);
    assert.deepEqual(diff.conversions, []);
});

test("summariseMutation counts each mutant status", () => {
    // Arrange
    const report: MutationReport = {
        files: {
            "lib/quiet.mts": {
                mutants: [mutant("Killed", 1), mutant("Timeout", 2)],
            },
            "lib/noisy.mts": {
                mutants: [
                    mutant("Survived", 3),
                    mutant("Survived", 4),
                    mutant("NoCoverage", 5),
                    mutant("Killed", 6),
                ],
            },
        },
    };

    // Act
    const summary = summariseMutation({ report, lcov: "" });

    // Assert
    assert.deepEqual(summary.totals, {
        mutants: 6,
        killed: 2,
        survived: 2,
        timeout: 1,
        noCoverage: 1,
    });
});

test("summariseMutation sorts modules by survivor count", () => {
    // Arrange
    const report: MutationReport = {
        files: {
            "lib/quiet.mts": {
                mutants: [mutant("Killed", 1), mutant("Timeout", 2)],
            },
            "lib/noisy.mts": {
                mutants: [
                    mutant("Survived", 3),
                    mutant("Survived", 4),
                    mutant("NoCoverage", 5),
                    mutant("Killed", 6),
                ],
            },
        },
    };

    // Act
    const summary = summariseMutation({ report, lcov: "" });

    // Assert
    assert.deepEqual(
        summary.rows.map((row) => row.file),
        ["lib/noisy.mts", "lib/quiet.mts"],
    );
});

test("summariseMutation counts covered survivor lines", () => {
    // Arrange — one of the two survivor lines is hit in the report.
    const report: MutationReport = {
        files: {
            "lib/noisy.mts": {
                mutants: [mutant("Survived", 3), mutant("Survived", 4)],
            },
        },
    };
    const lcov = ["SF:lib/noisy.mts", "DA:3,1", "DA:4,0", "end_of_record"].join(
        "\n",
    );

    // Act
    const summary = summariseMutation({ report, lcov });

    // Assert
    assert.equal(summary.rows[0]?.coveredSurvivorLines, 1);
});

test("summariseMutation writes survivors and no-coverage to the ledger", () => {
    // Arrange
    const report: MutationReport = {
        files: {
            "lib/a.mts": {
                mutants: [
                    mutant("Survived", 3, { replacement: 'a "b"' }),
                    mutant("NoCoverage", 4),
                    mutant("Killed", 5),
                ],
            },
        },
    };

    // Act
    const summary = summariseMutation({ report, lcov: "" });

    // Assert
    assert.match(
        summary.ledger,
        /^file,line,column,status,mutator,replacement$/mu,
    );
    assert.match(summary.ledger, /lib\/a\.mts,3,1,Survived,/u);
    assert.match(summary.ledger, /lib\/a\.mts,4,1,NoCoverage,/u);
    assert.match(summary.ledger, /"a ""b"""/u);
    assert.doesNotMatch(summary.ledger, /Killed/u);
});

test("summariseMutation reports strict kills separately from timeouts", () => {
    // Arrange
    const report: MutationReport = {
        files: {
            "lib/a.mts": {
                mutants: [
                    mutant("Killed", 1),
                    mutant("Killed", 2),
                    mutant("Timeout", 3),
                    mutant("Timeout", 4),
                ],
            },
        },
    };

    // Act
    const summary = summariseMutation({ report, lcov: "" });

    // Assert
    assert.match(
        summary.markdown,
        /Strict kills \(timeouts excluded\): \*\*50\.00%\*\*/u,
    );
    assert.match(summary.markdown, /\*\*100\.00%\*\*/u);
    assert.match(summary.console[0] ?? "", /strict=50\.00%/u);
});

test("compareReport groups churn by module and keeps moved rows neutral", () => {
    // Arrange
    const diff = compareSurvivors(
        [
            survivor({ file: "lib/a.mts", line: 1 }),
            survivor({ file: "lib/b.mts", line: 2 }),
        ],
        [
            survivor({ file: "lib/a.mts", line: 90 }),
            survivor({ file: "lib/c.mts", line: 3 }),
        ],
    );

    // Act
    const report = compareReport(diff);

    // Assert
    assert.deepEqual(report.totals, {
        added: 1,
        removed: 1,
        unchanged: 1,
        converted: 0,
    });
    assert.deepEqual(
        report.rows.map((row) => row.file),
        ["lib/b.mts", "lib/c.mts"],
    );
    assert.match(report.markdown, /Unchanged survivors: \*\*1\*\*/u);
});

test("summariseMutation renders the dry-run net time when given", () => {
    // Arrange
    const report: MutationReport = {
        files: {
            "lib/a.mts": { mutants: [mutant("Killed", 1)] },
        },
    };

    // Act
    const summary = summariseMutation({ report, lcov: "", dryRunNetMs: 1234 });

    // Assert
    assert.match(summary.markdown, /Dry-run net: 1234 ms/u);
    assert.match(summary.console[1] ?? "", /dryRunNetMs=1234/u);
});

test("compareReport counts two added survivors in one module", () => {
    // Arrange
    const diff = compareSurvivors(
        [],
        [
            survivor({ file: "lib/a.mts", line: 1 }),
            survivor({ file: "lib/a.mts", line: 2 }),
        ],
    );

    // Act
    const report = compareReport(diff);

    // Assert
    assert.equal(report.rows[0]?.added, 2);
    assert.equal(report.totals.added, 2);
});

test("summariseMutation reports timeout coveredBy median and p90 fan-out", () => {
    // Arrange
    const report: MutationReport = {
        files: {
            "lib/a.mts": {
                mutants: [
                    mutant("Timeout", 1, { coveredBy: ["1"] }),
                    mutant("Timeout", 2, { coveredBy: ["1", "2"] }),
                    mutant("Timeout", 3, { coveredBy: ["1", "2", "3"] }),
                    mutant("Timeout", 4, {
                        coveredBy: [
                            "1",
                            "2",
                            "3",
                            "4",
                            "5",
                            "6",
                            "7",
                            "8",
                            "9",
                            "10",
                        ],
                    }),
                ],
            },
        },
    };

    // Act
    const summary = summariseMutation({ report, lcov: "" });

    // Assert
    assert.deepEqual(summary.timeoutFanOut, {
        count: 4,
        median: 2.5,
        p90: 10,
        max: 10,
    });
    assert.match(
        summary.markdown,
        /Timeout coveredBy fan-out: median \*\*2\.5\*\*, p90 \*\*10\*\*, max 10 \(n=4\)/u,
    );
    assert.ok(
        summary.console.some((line) =>
            line.includes("timeoutFanOut=median=2.5 p90=10 max=10 n=4"),
        ),
    );
});

test("summariseMutation labels NotCovering test files plainly", () => {
    // Arrange
    const report: MutationReport = {
        files: {
            "lib/a.mts": {
                mutants: [
                    mutant("Killed", 1, { coveredBy: ["1"] }),
                    mutant("Survived", 2, { coveredBy: ["2"] }),
                ],
            },
        },
        testFiles: {
            "tests/a.test.mts": {
                tests: [
                    { id: "1", name: "a" },
                    { id: "4", name: "a second test" },
                ],
            },
            "tests/b.test.mts": { tests: [{ id: "2", name: "b" }] },
            "tests/c.test.mts": { tests: [{ id: "3", name: "c" }] },
        },
    };

    // Act
    const summary = summariseMutation({ report, lcov: "" });

    // Assert
    assert.deepEqual(summary.notCoveringTests, ["tests/c.test.mts"]);
    assert.match(
        summary.markdown,
        /Tests covering no mutants \(NotCovering\): \*\*1\*\* — `tests\/c\.test\.mts`\./u,
    );
    assert.ok(
        summary.console.some(
            (line) => line === "notCoveringTests=tests/c.test.mts",
        ),
    );
});

test("compareMutationReports renders Survived to Timeout as a conversion", () => {
    // Arrange
    const before: MutationReport = {
        files: {
            "lib/a.mts": { mutants: [mutant("Survived", 10)] },
        },
    };
    const after: MutationReport = {
        files: {
            "lib/a.mts": { mutants: [mutant("Timeout", 10)] },
        },
    };

    // Act
    const diff = compareMutationReports(before, after);

    // Assert
    assert.deepEqual(diff.added, []);
    assert.deepEqual(diff.removed, []);
    assert.equal(diff.unchanged, 0);
    assert.deepEqual(diff.conversions, [
        {
            file: "lib/a.mts",
            line: 10,
            column: 1,
            mutator: "ConditionalExpression",
            replacement: "false",
            from: "Survived",
            to: "Timeout",
        },
    ]);
});

test("compareReport renders a timeout conversion instead of a removal", () => {
    // Arrange
    const diff = {
        added: [],
        removed: [],
        unchanged: 0,
        conversions: [
            {
                file: "lib/a.mts",
                line: 10,
                column: 1,
                mutator: "ConditionalExpression",
                replacement: "false",
                from: "Survived",
                to: "Timeout",
            },
        ],
    };

    // Act
    const report = compareReport(diff);

    // Assert
    assert.deepEqual(report.totals, {
        added: 0,
        removed: 0,
        unchanged: 0,
        converted: 1,
    });
    assert.match(report.markdown, /Survived → Timeout/u);
});

test("compareMutationReports keeps a genuine kill as a removal", () => {
    // Arrange
    const before: MutationReport = {
        files: {
            "lib/a.mts": { mutants: [mutant("Survived", 10)] },
        },
    };
    const after: MutationReport = {
        files: {
            "lib/a.mts": { mutants: [mutant("Killed", 10)] },
        },
    };

    // Act
    const diff = compareMutationReports(before, after);

    // Assert
    assert.equal(diff.removed.length, 1);
    assert.deepEqual(diff.conversions, []);
});

test("renderMutationBaseline_ReportWithAllStatuses_RendersTotalsScoresTableAndNotes", () => {
    // Arrange
    const report: MutationReport = {
        files: {
            "lib/b.mts": {
                mutants: [
                    mutant("Killed", 1),
                    mutant("Survived", 2),
                    mutant("NoCoverage", 3),
                ],
            },
            "lib/a.mts": {
                mutants: [
                    mutant("Killed", 1),
                    mutant("Timeout", 2, { coveredBy: ["1", "2"] }),
                    mutant("RuntimeError", 3),
                    mutant("Survived", 4),
                ],
            },
        },
        testFiles: {
            "tests/a.test.mts": {
                tests: [
                    { id: "1", name: "a" },
                    { id: "2", name: "a second" },
                ],
            },
            "tests/b.test.mts": { tests: [{ id: "3", name: "b" }] },
            "tests/c.test.mts": { tests: [{ id: "4", name: "c" }] },
            "tests/empty.test.mts": { tests: [] },
        },
    };
    const lcov = [
        "SF:lib/a.mts",
        "DA:4,0",
        "end_of_record",
        "SF:lib/b.mts",
        "DA:2,1",
        "end_of_record",
        "",
    ].join("\n");

    // Act
    const markdown = renderMutationBaseline({
        report,
        lcov,
        dryRunNetMs: 1234,
    });

    // Assert
    assert.equal(
        markdown,
        [
            "# Mutation audit baseline",
            "",
            "Generated from the Stryker JSON report, fresh lcov and run log under `.mutation-testing/`",
            "by `npm --prefix tools/mutation run mutation:baseline`. Raw reports remain",
            "gitignored; compare later audits against these counts.",
            "",
            "Audit commands: `npm --prefix tools/mutation run mutation:coverage`, `mutation`",
            "and `mutation:summary`.",
            "",
            "- **Scope:** 2 source files, 7 mutants.",
            "- **Test selection:** 4 test files.",
            "- **Result:** 2 killed, 2 survived, 1 timeout, 1 no coverage, 1 runtime errors.",
            "- **Scores:** 50.00% total, 60.00% covered, 33.33% strict kills (timeouts excluded).",
            "- **Dry-run net:** 1234 ms (the timeout comparison input).",
            "- **Timeout fan-out:** coveredBy median 2, p90 2, max 2 (n=1).",
            "- **Not covering:** 2 — `tests/b.test.mts`, `tests/c.test.mts`.",
            "",
            "| Module | Mutants | Killed | Survived | Timeout | No cov | Score | Covered | Survivor lines | Covered survivor lines |",
            "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
            "| `lib/a.mts` | 4 | 1 | 1 | 1 | 0 | 66.67% | 66.67% | 1 | 0 |",
            "| `lib/b.mts` | 3 | 1 | 1 | 0 | 1 | 33.33% | 50.00% | 1 | 1 |",
            "| **All** | **7** | **2** | **2** | **1** | **1** | **50.00%** | **60.00%** | — | — |",
            "",
            "Survivors are audit follow-up, not a gate failure; triage by survivor cluster",
            "rather than relying on the aggregate score alone.",
            "",
        ].join("\n"),
    );
});

test("renderMutationBaseline_ExtraStrykerStatuses_CountsOnlyRuntimeAndCompileErrors", () => {
    // Arrange
    const report: MutationReport = {
        files: {
            "lib/a.mts": {
                mutants: [
                    mutant("Killed", 1),
                    mutant("RuntimeError", 2),
                    mutant("CompileError", 3),
                    mutant("Ignored", 4),
                ],
            },
        },
    };

    // Act
    const markdown = renderMutationBaseline({ report, lcov: "" });

    // Assert
    assert.match(
        markdown,
        /- \*\*Result:\*\* 1 killed, 0 survived, 0 timeout, 0 no coverage, 2 runtime errors\./u,
    );
    assert.match(
        markdown,
        /- \*\*Scores:\*\* 100\.00% total, 100\.00% covered, 100\.00% strict kills/u,
    );
    assert.match(
        markdown,
        /\| `lib\/a\.mts` \| 4 \| 1 \| 0 \| 0 \| 0 \| 100\.00% \| 100\.00% \|/u,
    );
});

test("summariseMutation strict kills use the valid-mutant denominator", () => {
    // Arrange
    const report: MutationReport = {
        files: {
            "lib/a.mts": {
                mutants: [
                    mutant("Killed", 1),
                    mutant("Killed", 2),
                    mutant("Killed", 3),
                    mutant("Survived", 4),
                    mutant("RuntimeError", 5),
                    mutant("CompileError", 6),
                    mutant("Ignored", 7),
                ],
            },
        },
    };

    // Act
    const summary = summariseMutation({ report, lcov: "" });

    // Assert
    assert.match(
        summary.markdown,
        /Strict kills \(timeouts excluded\): \*\*75\.00%\*\* \(killed\/valid\)\./u,
    );
    assert.match(summary.console[0] ?? "", /strict=75\.00%/u);
});

test("renderMutationBaseline_EmptyReportWithoutOptionalInputs_OmitsOptionalNotes", () => {
    // Arrange
    const report: MutationReport = { files: {} };

    // Act
    const markdown = renderMutationBaseline({ report, lcov: "" });

    // Assert
    assert.match(markdown, /- \*\*Scope:\*\* 0 source files, 0 mutants\./u);
    assert.match(
        markdown,
        /- \*\*Scores:\*\* 0\.00% total, 0\.00% covered, 0\.00% strict kills/u,
    );
    assert.doesNotMatch(markdown, /\*\*Dry-run net:\*\*/u);
    assert.doesNotMatch(markdown, /\*\*Timeout fan-out:\*\*/u);
    assert.doesNotMatch(markdown, /\*\*Not covering:\*\*/u);
});
