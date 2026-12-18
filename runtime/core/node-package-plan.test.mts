// Tests for core/node-package-plan.mts: which packages a pass resolves and
// restores. Pure decisions; no filesystem.
// Run: node --test runtime/core/node-package-plan.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    filterPackageJsons,
    packagesToRestore,
    resolvePackageDir,
    type RestoreTarget,
} from "./node-package-plan.mts";

test("filterPackageJsons finds package.json files at any depth", () => {
    // Act & Assert
    assert.deepEqual(
        filterPackageJsons({
            files: ["package.json", "lib/package.json", "a.sh"],
        }),
        ["package.json", "lib/package.json"],
    );
});

test("resolvePackageDir uses the sole tracked package.json without a dir", () => {
    // Act & Assert
    assert.deepEqual(
        resolvePackageDir({
            files: ["lib/package.json", "a.sh"],
            dir: undefined,
        }),
        { dir: "lib" },
    );
});

test("resolvePackageDir rejects several packages without a dir", () => {
    // Act
    const resolved = resolvePackageDir({
        files: ["package.json", "lib/package.json"],
        dir: undefined,
    });

    // Assert
    assert.ok("error" in resolved);
    assert.match(resolved.error, /multiple package\.json/u);
});

test("resolvePackageDir rejects a tree with no tracked manifest", () => {
    // Act
    const resolved = resolvePackageDir({
        files: ["lib/main.mts"],
        dir: undefined,
    });

    // Assert
    assert.deepEqual(resolved, { error: "no tracked package.json found" });
});

test("resolvePackageDir honours an explicit root dir", () => {
    // Act & Assert
    assert.deepEqual(
        resolvePackageDir({ files: ["lib/package.json"], dir: "" }),
        { dir: "" },
    );
});

test("packagesToRestore leaves the declared list alone with no consumer config", () => {
    // Arrange
    const declared = [{ dir: "frontend" }];

    // Act & Assert
    assert.deepEqual(
        packagesToRestore({
            declared,
            trackedFiles: ["frontend/package.json", "package.json"],
        }),
        declared,
    );
});

test("packagesToRestore adds the root package when a consumer Prettier config is tracked", () => {
    // Act & Assert
    assert.deepEqual(
        packagesToRestore({
            declared: [],
            trackedFiles: ["package.json", "prettier.config.mjs"],
        }),
        [{ dir: "" }],
    );
});

test("packagesToRestore adds the root package for a consumer ESLint config", () => {
    // Act & Assert
    assert.deepEqual(
        packagesToRestore({
            declared: [],
            trackedFiles: [
                "package.json",
                "package-lock.json",
                "eslint.config.mjs",
            ],
        }),
        [{ dir: "" }],
    );
});

test("packagesToRestore skips the ESLint-triggered root when ESLint is disabled", () => {
    // Act & Assert
    assert.deepEqual(
        packagesToRestore({
            declared: [],
            trackedFiles: ["package.json", "eslint.config.mjs"],
            rootConfigs: ["prettier"],
        }),
        [],
    );
});

test("packagesToRestore dedupes two declarations for the same package", () => {
    // Arrange
    const cases = [
        { declared: [{ dir: "" }], trackedFiles: ["package.json"] },
        { declared: [{ dir: "app" }], trackedFiles: ["app/package.json"] },
    ];

    // Act
    const restored = cases.map((declaration) => packagesToRestore(declaration));

    // Assert
    assert.deepEqual(restored, [[{ dir: "" }], [{ dir: "app" }]]);
});

test("packagesToRestore never duplicates a declared root and honours its opt-out", () => {
    // Arrange
    // A declared root (even install:false) owns the root: no auto-added copy.
    const declared: RestoreTarget[] = [{ dir: "", install: false }];

    // Act & Assert
    assert.deepEqual(
        packagesToRestore({
            declared,
            trackedFiles: ["package.json", "prettier.config.mjs"],
        }),
        declared,
    );
});

test("packagesToRestore dedupes declarations that resolve to the same directory", () => {
    // Arrange
    const declared: RestoreTarget[] = [{ dir: "" }, { dir: "" }];

    // Act
    const restored = packagesToRestore({
        declared,
        trackedFiles: ["package.json"],
    });

    // Assert
    assert.deepEqual(restored, [{ dir: "" }]);
});

test("packagesToRestore keeps a target whose package cannot be resolved", () => {
    // Arrange
    const declared: RestoreTarget[] = [{ dir: undefined }];

    // Act
    const restored = packagesToRestore({
        declared,
        trackedFiles: ["package.json", "lib/package.json"],
    });

    // Assert
    assert.deepEqual(restored, declared);
});
