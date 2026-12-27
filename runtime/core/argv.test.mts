// Tests for core/argv.mts: command-line parsing.
// Run: node --test runtime/core/argv.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { parseCommand } from "./argv.mts";

test("parseCommand_acceptsTheResultVerbs_defaultingToMin", () => {
    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["comply"] }), {
        verb: "comply",
        help: false,
        presentation: "min",
        timings: false,
    });

    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["verify"] }), {
        verb: "verify",
        help: false,
        presentation: "min",
        timings: false,
    });

    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["scan"] }), {
        verb: "scan",
        help: false,
        presentation: "min",
        timings: false,
    });
});

test("parseCommand_acceptsMinAndFullFlags", () => {
    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["comply", "--min"] }), {
        verb: "comply",
        help: false,
        presentation: "min",
        timings: false,
    });

    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["verify", "--full"] }), {
        verb: "verify",
        help: false,
        presentation: "full",
        timings: false,
    });
});

test("parseCommand_acceptsTimingsAloneAndAlongsidePresentation", () => {
    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["comply", "--timings"] }), {
        verb: "comply",
        help: false,
        presentation: "min",
        timings: true,
    });

    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["verify", "--full", "--timings"] }), {
        verb: "verify",
        help: false,
        presentation: "full",
        timings: true,
    });

    // Act & Assert — scan takes the same presentation surface as the pair.
    assert.deepEqual(parseCommand({ argv: ["scan", "--full", "--timings"] }), {
        verb: "scan",
        help: false,
        presentation: "full",
        timings: true,
    });
});

test("parseCommand_rejectsConflictingPresentationFlags", () => {
    // Act & Assert
    assert.throws(
        () => parseCommand({ argv: ["comply", "--min", "--full"] }),
        /conflicting presentation flags/u,
    );
    // Act & Assert
    assert.throws(
        () => parseCommand({ argv: ["comply", "--full", "--min"] }),
        /conflicting presentation flags/u,
    );
});

test("parseCommand_acceptsExplainWithATopic", () => {
    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["explain", "shell"] }), {
        verb: "explain",
        help: false,
        presentation: "min",
        timings: false,
        topic: "shell",
    });

    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["explain", "SC2086"] }), {
        verb: "explain",
        help: false,
        presentation: "min",
        timings: false,
        topic: "SC2086",
    });
});

test("parseCommand_rejectsExplainWithoutATopic", () => {
    // Act & Assert
    assert.throws(() => parseCommand({ argv: ["explain"] }), /needs a topic/u);
    // Act & Assert
    assert.throws(() => parseCommand({ argv: ["explain", "--min"] }), /needs a topic/u);
});

test("parseCommand_rejectsExtraExplainArguments", () => {
    // Act & Assert
    assert.throws(
        () => parseCommand({ argv: ["explain", "shell", "extra"] }),
        /unexpected argument/u,
    );
});

test("parseCommand_reportsHelp", () => {
    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["-h"] }), {
        verb: "verify",
        help: true,
        presentation: "min",
        timings: false,
    });

    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["--help"] }), {
        verb: "verify",
        help: true,
        presentation: "min",
        timings: false,
    });
});

test("parseCommand_rejectsArgumentsAfterHelp", () => {
    // Act & Assert
    assert.throws(() => parseCommand({ argv: ["--help", "extra"] }), /unexpected argument/u);
});

// Why not use property here: the rows are the fixed verb and help-flag inventory, not a law.
for (const verb of ["comply", "verify", "scan", "explain", "reflect", "audit"]) {
    for (const flag of ["--help", "-h"]) {
        test(`parseCommand reports ${verb} ${flag} as help`, () => {
            // Act & Assert
            assert.deepEqual(parseCommand({ argv: [verb, flag] }), {
                verb,
                help: true,
                presentation: "min",
                timings: false,
            });
        });
    }
}

// Why not use property here: the rows are the fixed CLI help-flag inventory, not a law.
for (const flag of ["--help", "-h"]) {
    test(`parseCommand rejects an unknown verb with ${flag}`, () => {
        // Act & Assert
        assert.throws(() => parseCommand({ argv: ["wat", flag] }), /unknown command/u);
    });
}

test("parseCommand rejects extra arguments after subcommand help", () => {
    // Act & Assert
    assert.throws(
        () => parseCommand({ argv: ["comply", "--help", "extra"] }),
        /unexpected argument: --help/u,
    );
});

test("parseCommand_rejectsAMissingCommand", () => {
    // Act & Assert
    assert.throws(
        () => parseCommand({ argv: [] }),
        /missing command — expected 'comply', 'verify', 'scan', 'explain', 'reflect' or 'audit'/u,
    );
});

test("parseCommand_rejectsUnknownVerbs", () => {
    // Act & Assert
    assert.throws(() => parseCommand({ argv: ["wat"] }), /unknown command/u);
    // Act & Assert
    assert.throws(() => parseCommand({ argv: ["setup"] }), /no longer public/u);
});

test("parseCommand_rejectsTheRetiredFlags", () => {
    // Act & Assert
    assert.throws(() => parseCommand({ argv: ["--fix"] }), /'--fix' is gone/u);
    // Act & Assert
    assert.throws(() => parseCommand({ argv: ["--no-fix"] }), /'--no-fix' is gone/u);
    // Act & Assert
    assert.throws(() => parseCommand({ argv: ["--silent"] }), /'--silent' is gone/u);
});

test("parseCommand_acceptsReflectWithEffort", () => {
    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["reflect", "--effort", "reflect-verb"] }), {
        verb: "reflect",
        help: false,
        presentation: "min",
        timings: false,
        effort: "reflect-verb",
    });
});

test("parseCommand_acceptsReflectWithBaseInEitherOrder", () => {
    // Act & Assert
    assert.deepEqual(
        parseCommand({
            argv: ["reflect", "--base", "main", "--effort", "reflect-verb"],
        }),
        {
            verb: "reflect",
            help: false,
            presentation: "min",
            timings: false,
            effort: "reflect-verb",
            base: "main",
        },
    );
});

test("parseCommand_rejectsReflectWithoutEffort", () => {
    // Act & Assert
    assert.throws(
        () => parseCommand({ argv: ["reflect"] }),
        /reflect needs --effort <name> — e\.g\. 'defined reflect --effort timings-identity'/u,
    );
    // Act & Assert
    assert.throws(
        () => parseCommand({ argv: ["reflect", "--base", "main"] }),
        /reflect needs --effort <name>/u,
    );
});

test("parseCommand_rejectsReflectFlagsWithoutValues", () => {
    // Act & Assert
    assert.throws(() => parseCommand({ argv: ["reflect", "--effort"] }), /--effort needs a value/u);
    // Act & Assert
    assert.throws(
        () => parseCommand({ argv: ["reflect", "--effort", "x", "--base"] }),
        /--base needs a value/u,
    );
    // Act & Assert
    assert.throws(
        () => parseCommand({ argv: ["reflect", "--effort", "--base", "main"] }),
        /--effort needs a value/u,
    );
});

test("parseCommand_rejectsUnknownReflectArguments", () => {
    // Act & Assert
    assert.throws(
        () =>
            parseCommand({
                argv: ["reflect", "--effort", "x", "--full"],
            }),
        /unexpected argument: --full/u,
    );
    // Act & Assert
    assert.throws(
        () =>
            parseCommand({
                argv: ["reflect", "--effort", "x", "extra"],
            }),
        /unexpected argument: extra/u,
    );
});

test("parseCommand_rejectsTrailingArguments", () => {
    // Act & Assert
    assert.throws(() => parseCommand({ argv: ["comply", "--silent"] }), /unexpected argument/u);
    // Act & Assert
    assert.throws(() => parseCommand({ argv: ["verify", "extra"] }), /unexpected argument/u);
});

test("parseCommand_acceptsFilesValuesForScan", () => {
    // Act & Assert
    assert.deepEqual(
        parseCommand({
            argv: ["scan", "--files", "a.test.ts", "b.cs", "--full"],
        }),
        {
            verb: "scan",
            help: false,
            presentation: "full",
            timings: false,
            files: ["a.test.ts", "b.cs"],
        },
    );
});

test("parseCommand_rejectsFilesWithoutValues", () => {
    // Act & Assert
    assert.throws(() => parseCommand({ argv: ["scan", "--files"] }), /at least one path/u);
});

test("parseCommand_rejectsFilesForVerify", () => {
    // Act & Assert
    assert.throws(() => parseCommand({ argv: ["verify", "--files", "a.test.ts"] }), /scan flag/u);
});

test("parseCommand_acceptsAudit_defaultingToMin", () => {
    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["audit"] }), {
        verb: "audit",
        help: false,
        presentation: "min",
        timings: false,
    });
});

test("parseCommand_acceptsAuditDiff", () => {
    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["audit", "--diff"] }), {
        verb: "audit",
        help: false,
        presentation: "min",
        timings: false,
        diff: true,
    });
});

test("parseCommand_acceptsAuditDiffWithBase", () => {
    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["audit", "--diff", "--base", "main"] }), {
        verb: "audit",
        help: false,
        presentation: "min",
        timings: false,
        diff: true,
        base: "main",
    });
});

test("parseCommand_acceptsAuditFiles", () => {
    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["audit", "--files", "a.ts", "b.ts"] }), {
        verb: "audit",
        help: false,
        presentation: "min",
        timings: false,
        files: ["a.ts", "b.ts"],
    });
});

test("parseCommand_acceptsAuditFullPresentation", () => {
    // Act & Assert
    assert.deepEqual(parseCommand({ argv: ["audit", "--full"] }), {
        verb: "audit",
        help: false,
        presentation: "full",
        timings: false,
    });
});

test("parseCommand_rejectsAuditBaseWithoutDiff", () => {
    // Act & Assert
    assert.throws(
        () => parseCommand({ argv: ["audit", "--base", "main"] }),
        /--base requires --diff/u,
    );
});

test("parseCommand_rejectsAuditBaseWithoutValue", () => {
    // Act & Assert
    assert.throws(
        () => parseCommand({ argv: ["audit", "--diff", "--base"] }),
        /--base needs a value/u,
    );
});

test("parseCommand_rejectsAuditFilesWithoutValues", () => {
    // Act & Assert
    assert.throws(() => parseCommand({ argv: ["audit", "--files"] }), /at least one path/u);
});

test("parseCommand_rejectsAuditDiffCombinedWithFiles", () => {
    // Act & Assert
    assert.throws(
        () =>
            parseCommand({
                argv: ["audit", "--files", "a.ts", "--diff"],
            }),
        /--diff and --files cannot be combined/u,
    );
});

test("parseCommand_rejectsAuditTimings", () => {
    // Act & Assert
    assert.throws(
        () => parseCommand({ argv: ["audit", "--timings"] }),
        /audit takes no --timings/u,
    );
});

test("parseCommand_rejectsUnknownAuditArguments", () => {
    // Act & Assert
    assert.throws(() => parseCommand({ argv: ["audit", "extra"] }), /unexpected argument: extra/u);
});

test("parseCommand_listsAuditAmongExpectedVerbs", () => {
    // Act & Assert
    assert.throws(
        () => parseCommand({ argv: ["wat"] }),
        /unknown command 'wat' — expected .*'audit'/u,
    );
});
