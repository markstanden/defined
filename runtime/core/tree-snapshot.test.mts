// Tests for core/tree-snapshot.mts: the stat-identity comparison.
// Run: node --test runtime/core/tree-snapshot.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import { changedPaths, treeChanged } from "./tree-snapshot.mts";

test("treeChanged notices a size-only difference", () => {
    // Arrange — the after tree has one extra file and no changed entries.
    const before = new Map([["a.ts", "one"]]);
    const after = new Map([
        ["a.ts", "one"],
        ["b.ts", "two"],
    ]);

    // Act
    const changed = treeChanged(before, after);

    // Assert
    assert.equal(changed, true);
});

test("treeChanged notices an identity change", () => {
    // Act
    const changed = treeChanged(
        new Map([["a.ts", "one"]]),
        new Map([["a.ts", "two"]]),
    );

    // Assert
    assert.equal(changed, true);
});

test("treeChanged reports an unchanged tree", () => {
    // Act
    const unchanged = treeChanged(
        new Map([["a.ts", "one"]]),
        new Map([["a.ts", "one"]]),
    );

    // Assert
    assert.equal(unchanged, false);
});

test("changedPaths lists changed and appearing entries in after order", () => {
    // Arrange
    const before = new Map([
        ["same.ts", "1"],
        ["changed.ts", "1"],
    ]);
    const after = new Map([
        ["same.ts", "1"],
        ["changed.ts", "2"],
        ["appeared.ts", "3"],
    ]);

    // Act
    const changed = changedPaths({ before, after });

    // Assert
    assert.deepEqual(changed, ["changed.ts", "appeared.ts"]);
});

test("changedPaths ignores entries missing after the window", () => {
    // Act
    const changed = changedPaths({
        before: new Map([["gone.ts", "1"]]),
        after: new Map([["gone.ts", "missing"]]),
    });

    // Assert
    assert.deepEqual(changed, []);
});
