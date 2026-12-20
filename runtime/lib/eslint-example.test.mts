// Tests for runtime/lib/eslint-example.mts: the house-example sidecar's
// exclusion lifecycle. Run: node --test runtime/lib/eslint-example.test.mts

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { cleanupTempDirs, makeTempDir } from "../test-helpers.mts";
import { ESLINT_EXAMPLE_NAME } from "../core/eslint-config.mts";
import {
    excludeExample,
    pruneExampleExclusion,
    removeExample,
    writeExample,
} from "./eslint-example.mts";

afterEach(cleanupTempDirs);

/** The exclusion path for a temp repo. */
function excludePath(root: string): string {
    return join(root, ".git", "info", "exclude");
}

test("excludeExample is a no-op without a git info directory", async () => {
    // Arrange
    const root = await makeTempDir("eslint-example-");

    // Act
    const written = await excludeExample({ repoRoot: root });

    // Assert
    assert.equal(written, false);
    assert.equal(existsSync(excludePath(root)), false);
});

test("excludeExample appends the entry after a missing trailing newline", async () => {
    // Arrange
    const root = await makeTempDir("eslint-example-");
    await mkdir(join(root, ".git", "info"), { recursive: true });
    await writeFile(excludePath(root), "existing");

    // Act
    const written = await excludeExample({ repoRoot: root });

    // Assert
    assert.equal(written, true);
    assert.equal(
        await readFile(excludePath(root), "utf8"),
        `existing\n${ESLINT_EXAMPLE_NAME}\n`,
    );
});

test("excludeExample leaves an existing entry alone", async () => {
    // Arrange
    const root = await makeTempDir("eslint-example-");
    await mkdir(join(root, ".git", "info"), { recursive: true });
    await writeFile(excludePath(root), `${ESLINT_EXAMPLE_NAME}\n`);

    // Act
    const written = await excludeExample({ repoRoot: root });

    // Assert
    assert.equal(written, false);
});

test("pruneExampleExclusion tolerates a missing exclude file", async () => {
    // Arrange
    const root = await makeTempDir("eslint-example-");

    // Act & Assert
    await assert.doesNotReject(() => pruneExampleExclusion({ repoRoot: root }));
});

test("pruneExampleExclusion removes only the sidecar line", async () => {
    // Arrange
    const root = await makeTempDir("eslint-example-");
    await mkdir(join(root, ".git", "info"), { recursive: true });
    await writeFile(excludePath(root), `keep.ts\n${ESLINT_EXAMPLE_NAME}\n`);

    // Act
    await pruneExampleExclusion({ repoRoot: root });

    // Assert
    assert.equal(await readFile(excludePath(root), "utf8"), "keep.ts\n");
});

test("removeExample tolerates a missing sidecar", async () => {
    // Arrange
    const root = await makeTempDir("eslint-example-");

    // Act & Assert
    await assert.doesNotReject(() => removeExample({ workingRoot: root }));
});

test("removeExample deletes the sidecar and its exclusion", async () => {
    // Arrange
    const root = await makeTempDir("eslint-example-");
    await mkdir(join(root, ".git", "info"), { recursive: true });
    await writeFile(join(root, ESLINT_EXAMPLE_NAME), "export default [];\n");
    await writeFile(excludePath(root), `${ESLINT_EXAMPLE_NAME}\n`);

    // Act
    await removeExample({ workingRoot: root });

    // Assert
    assert.equal(existsSync(join(root, ESLINT_EXAMPLE_NAME)), false);
    assert.equal(await readFile(excludePath(root), "utf8"), "");
});

test("writeExample writes the sidecar and notices the exclusion", async () => {
    // Arrange
    const root = await makeTempDir("eslint-example-");
    await mkdir(join(root, ".git", "info"), { recursive: true });
    const notes: string[] = [];

    // Act
    await writeExample({
        workingRoot: root,
        desired: "export default [];\n",
        notify: (line) => notes.push(line),
    });

    // Assert
    assert.equal(
        await readFile(join(root, ESLINT_EXAMPLE_NAME), "utf8"),
        "export default [];\n",
    );
    assert.match(notes[0] ?? "", /added it to \.git\/info\/exclude/u);
});

test("writeExample leaves an identical read-only sidecar untouched", async () => {
    // Arrange — an unchanged sidecar that cannot be rewritten.
    const root = await makeTempDir("eslint-example-");
    const path = join(root, ESLINT_EXAMPLE_NAME);
    await writeFile(path, "export default [];\n");
    await chmod(path, 0o444);

    // Act
    await writeExample({
        workingRoot: root,
        desired: "export default [];\n",
        notify: () => {},
    });

    // Assert
    assert.equal(await readFile(path, "utf8"), "export default [];\n");
});

test("writeExample omits the exclusion suffix when git info is absent", async () => {
    // Arrange
    const root = await makeTempDir("eslint-example-");
    const notes: string[] = [];

    // Act
    await writeExample({
        workingRoot: root,
        desired: "export default [];\n",
        notify: (line) => notes.push(line),
    });

    // Assert
    assert.doesNotMatch(notes[0] ?? "", /added it to/u);
});
