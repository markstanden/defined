// Tests for core/managed-files.mts: pure managed-file status decisions.
// Run: node --test runtime/core/managed-files.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { classifyCheck, classifyInstall } from "./managed-files.mts";

const INSTALL_CASES = [
    {
        label: "an empty existing reading",
        existing: "",
        desired: "root = true\n",
        expected: "installed",
    },
    {
        label: "an identical existing file",
        existing: "root = true\n",
        desired: "root = true\n",
        expected: "unchanged",
    },
    {
        label: "a differing existing file",
        existing: "indent = 2\n",
        desired: "root = true\n",
        expected: "updated",
    },
];

for (const row of INSTALL_CASES) {
    test(`classifyInstall reports ${row.expected} for ${row.label}`, () => {
        // Act & Assert
        assert.equal(
            classifyInstall({ existing: row.existing, desired: row.desired }),
            row.expected,
        );
    });
}

const CHECK_CASES = [
    {
        label: "an empty existing reading",
        existing: "",
        desired: "root = true\n",
        expected: "absent",
    },
    {
        label: "an identical existing file",
        existing: "root = true\n",
        desired: "root = true\n",
        expected: "present",
    },
    {
        label: "a differing existing file",
        existing: "indent = 2\n",
        desired: "root = true\n",
        expected: "drift",
    },
];

for (const row of CHECK_CASES) {
    test(`classifyCheck reports ${row.expected} for ${row.label}`, () => {
        // Act & Assert
        assert.equal(
            classifyCheck({ existing: row.existing, desired: row.desired }),
            row.expected,
        );
    });
}
