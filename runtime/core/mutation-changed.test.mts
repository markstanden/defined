// Tests for runtime/core/mutation-changed.mts: changed-module selection and
// the new-survivor diff. Pure; no git or Stryker run.
// Run: node --test runtime/core/mutation-changed.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    changedModules,
    isMutatedPath,
    newSurvivors,
} from "./mutation-changed.mts";
import type { Survivor } from "./mutation-report.mts";

const MUTATE = [
    "runtime/**/*.mts",
    "lib/**/*.mts",
    "!**/*.test.mts",
    "!**/fixture.mts",
];

/** One ledger row with the identity fields a test does not vary. */
function survivor(overrides: Partial<Survivor> = {}): Survivor {
    return {
        file: "runtime/lib/a.mts",
        line: 10,
        column: 1,
        status: "Survived",
        mutator: "ConditionalExpression",
        replacement: "false",
        ...overrides,
    };
}

test("isMutatedPath accepts a shipping source file", () => {
    // Act & Assert
    assert.equal(
        isMutatedPath({ path: "runtime/lib/a.mts", mutate: MUTATE }),
        true,
    );
});

test("isMutatedPath rejects a test file", () => {
    // Act & Assert
    assert.equal(
        isMutatedPath({
            path: "runtime/lib/a.test.mts",
            mutate: MUTATE,
        }),
        false,
    );
});

test("isMutatedPath rejects a file outside the include list", () => {
    // Act & Assert
    assert.equal(isMutatedPath({ path: "README.md", mutate: MUTATE }), false);
});

test("isMutatedPath accepts a match-all include selector", () => {
    // Act & Assert
    assert.equal(
        isMutatedPath({ path: "lib/a.mts", mutate: ["**/*.mts"] }),
        true,
    );
});

test("changedModules keeps only the mutated paths, in changed order", () => {
    // Act
    const modules = changedModules({
        changedFiles: [
            "README.md",
            "runtime/lib/b.mts",
            "runtime/lib/a.test.mts",
            "lib/a.mts",
        ],
        mutate: MUTATE,
    });

    // Assert
    assert.deepEqual(modules, ["runtime/lib/b.mts", "lib/a.mts"]);
});

test("newSurvivors returns only additions in the changed modules", () => {
    // Arrange
    const baseline = [survivor({ line: 10 })];
    const untouched = survivor({ file: "runtime/lib/other.mts", line: 5 });
    const first = survivor({ file: "runtime/lib/b.mts", line: 5 });
    const second = survivor({ file: "runtime/lib/c.mts", line: 5 });
    const current = [survivor({ line: 90 }), untouched, first, second];

    // Act
    const added = newSurvivors({
        baseline,
        current,
        modules: ["runtime/lib/c.mts", "runtime/lib/b.mts"],
    });

    // Assert — moved survivor unchanged, untouched module filtered out,
    // touched additions returned whole in current-ledger order.
    assert.deepEqual(added, [first, second]);
});

test("newSurvivors ignores a survivor the base already carried", () => {
    // Arrange
    const baseline = [survivor()];
    const current = [survivor({ line: 40 })];

    // Act
    const added = newSurvivors({
        baseline,
        current,
        modules: ["runtime/lib/a.mts"],
    });

    // Assert
    assert.deepEqual(added, []);
});
