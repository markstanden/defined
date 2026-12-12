// Tests for test-helpers.mts: the fixture-volume contract shared by the
// container fixtures. A fixture's temp checkout gets two pin-keyed named
// volumes; the helper that removes the checkout must remove exactly those.
// Run: node --test runtime/test-helpers.test.mts

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
    chmodSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { gateVolumeNames, removeGateVolumes } from "./test-helpers.mts";

/** Run a test body against a fresh temp root, always removing it. */
async function withTempRoot(
    fn: (root: string) => Promise<void>,
): Promise<void> {
    const root = mkdtempSync(join(tmpdir(), "defined-volume-"));
    try {
        await fn(root);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

/** The names the shim must mount, derived independently of the helper. */
function expectedNames(root: string): string[] {
    const pin = createHash("sha256")
        .update(readFileSync(resolve(import.meta.dirname, "tool-versions.env")))
        .digest("hex")
        .slice(0, 12);
    const repo = createHash("sha256")
        .update(realpathSync(root))
        .digest("hex")
        .slice(0, 12);
    return [`defined-node-${pin}-${repo}`, `defined-cache-${pin}-${repo}`];
}

/** A fake engine that records each invocation's arguments. */
function fakeEngine(root: string): { engine: string; log: string } {
    const engine = join(root, "engine");
    const log = join(root, "engine.log");
    writeFileSync(
        engine,
        `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${log}"\n`,
    );
    chmodSync(engine, 0o755);
    return { engine, log };
}

/** The recorded engine invocations, one line each. */
function logged(log: string): string {
    return readFileSync(log, "utf8");
}

test("gateVolumeNames returns the shim's dependency and cache volumes", () => {
    // Arrange
    const root = import.meta.dirname;

    // Act
    const names = gateVolumeNames(root);

    // Assert
    assert.deepEqual(names, expectedNames(root));
});

test("removeGateVolumes removes both volumes through the engine", async () => {
    await withTempRoot(async (root) => {
        // Arrange
        const { engine, log } = fakeEngine(root);

        // Act
        removeGateVolumes(root, engine);

        // Assert
        assert.equal(
            logged(log),
            `volume rm -f ${expectedNames(root).join(" ")}\n`,
        );
    });
});
