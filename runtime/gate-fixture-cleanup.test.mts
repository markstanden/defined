// Meta-test: every real-container fixture must remove the gate volumes its
// shim run creates. runtime/comply.sh names a `defined-node` and a
// `defined-cache` volume per checkout hash; a fixture that only removes its
// temp repo leaves both behind. The 2026-12-11 audit found hundreds of them.
// Run: node --test runtime/gate-fixture-cleanup.test.mts

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const RUNTIME = import.meta.dirname;

/** The shim call looked for, built so this file never matches itself. */
const GATE_CALL = "gateShim" + "(";

/** The cleanup contract each container fixture must honour: an awaited call. */
const CLEANUP_CALL = "await removeFixtureRepo(";

/** Fixture sources that drive a real container run through the shim. */
function containerFixtureSources(): Map<string, string> {
    const sources = new Map<string, string>();
    for (const entry of readdirSync(RUNTIME)) {
        if (!entry.endsWith(".test.mts")) {
            continue;
        }
        const source = readFileSync(join(RUNTIME, entry), "utf8");
        if (source.includes(GATE_CALL)) {
            sources.set(entry, source);
        }
    }
    return sources;
}

test("every container fixture removes the gate volumes its shim creates", () => {
    // Arrange
    const sources = containerFixtureSources();

    // Act
    const withoutCleanup = [...sources]
        .filter(([, source]) => !source.includes(CLEANUP_CALL))
        .map(([entry]) => entry);

    // Assert
    assert.ok(sources.size >= 3, "the real-engine fixtures are discoverable");
    assert.deepEqual(withoutCleanup, []);
});
