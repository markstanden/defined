// Consumer-owned mutation-config helpers tests for the defined harness.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    codepointOrder,
    parseConcurrency,
    selectTestFiles,
} from "./stryker-config.mts";

test("parseConcurrency defaults to four when unset", () => {
    // Act & Assert
    assert.equal(parseConcurrency(undefined), 4);
});

test("parseConcurrency defaults to four when empty", () => {
    // Act & Assert
    assert.equal(parseConcurrency(""), 4);
});

const VALID_CONCURRENCY = [
    ["1", 1],
    ["16", 16],
    [String(Number.MAX_SAFE_INTEGER), 9007199254740991],
] as const;

for (const [raw, expected] of VALID_CONCURRENCY) {
    test(`parseConcurrency accepts ${raw}`, () => {
        // Act & Assert
        assert.equal(parseConcurrency(raw), expected);
    });
}

// Why not use property here: fixed parser boundaries pin the regex and safe-integer branches; generated digits mostly repeat the same success path.
const INVALID_CONCURRENCY = [
    "0",
    "-1",
    "1.5",
    "abc",
    "08",
    " 4",
    "4 ",
    "9007199254740992",
];

for (const raw of INVALID_CONCURRENCY) {
    test(`parseConcurrency rejects ${JSON.stringify(raw)}`, () => {
        // Act & Assert
        assert.throws(() => parseConcurrency(raw), {
            message: `MUTATION_CONCURRENCY must be a positive integer; got: ${raw}`,
        });
    });
}

const ORDER_CASES = [
    ["a", "b", -1],
    ["b", "a", 1],
    ["a", "a", 0],
] as const;

for (const [left, right, expected] of ORDER_CASES) {
    test(`codepointOrder orders ${left} against ${right}`, () => {
        // Act & Assert
        assert.equal(codepointOrder(left, right), expected);
    });
}

test("selectTestFiles trims blank lines, filters exclusions and sorts", () => {
    // Arrange
    const gitFiles = "z.test.mts\n\n a.test.mts \nskip.test.mts\n";

    // Act
    const files = selectTestFiles({
        gitFiles,
        excludedTests: new Set(["skip.test.mts"]),
    });

    // Assert
    assert.deepEqual(files, ["a.test.mts", "z.test.mts"]);
});
