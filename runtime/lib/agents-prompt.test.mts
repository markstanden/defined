// Tests for the managed agent block (issue #73): the injected guidance must
// keep the promises the gate actually makes, and must survive a round trip
// through the installer without clobbering project content.
// Run: node --test runtime/lib/agents-prompt.test.mts

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
    BLOCK_END,
    BLOCK_START,
    readMarkedBlock,
    writeMarkedBlock,
} from "./agents-block.mts";

const TEMPLATE = join(import.meta.dirname, "..", "config", "agents-block.md");

async function block(): Promise<string> {
    return readMarkedBlock({ templatePath: TEMPLATE });
}

test("the block is well formed and non-trivial", async () => {
    // Act
    const text = await block();

    // Assert
    assert.ok(text.startsWith(BLOCK_START), "block starts with the marker");
    assert.ok(text.endsWith(BLOCK_END), "block ends with the marker");
    // A guidance block that loses its substance should fail loudly.
    assert.ok(text.split("\n").length > 12, "block carries real guidance");
});

test("the block tells agents to run comply alone rather than chain a read-only verb", async () => {
    // Act
    const text = await block();

    // Assert
    assert.match(text, /Run `comply` alone/u);
    assert.match(text, /never chain\s+`comply && scan`/u);
    assert.match(text, /doubles the CPU time/u);
});

test("the block names defined scan --files as the inner loop with its selection notice", async () => {
    // Act
    const text = await block();

    // Assert
    assert.match(text, /`defined scan --files`/u);
    assert.match(text, /inner\s+loop/u);
    assert.match(text, /selection.? notice/u);
    assert.match(text, /run `comply` for the full\s+verdict/u);
});

test("the block states run timing: after edits, before commit or handoff", async () => {
    // Act
    const text = await block();

    // Assert
    assert.match(text, /After a coherent set of edits/u);
    assert.match(text, /before committing or\s+handing work back/u);
});

test("the block tells the agent to inspect repairs and rerun only after a fix", async () => {
    // Act
    const text = await block();

    // Assert
    assert.match(text, /git diff/u);
    assert.match(text, /do not repeat an unchanged\s+failing command/u);
});

test("the block tells the agent to report a blocked check, not retry it", async () => {
    // Act
    const text = await block();

    // Assert
    assert.match(text, /could not run at all/u);
    assert.match(text, /report the failing step/u);
});

test("the block forbids weakening checks to get green", async () => {
    // Act
    const text = await block();

    // Assert
    assert.match(text, /Do not weaken or disable a check/u);
});

test("the block makes the seed allowlist the install contract", async () => {
    // Act
    const text = await block();

    // Assert
    assert.match(text, /unless `\.defined\.json` `seed`\s+names it/u);
    assert.match(text, /is\s+gate-owned/u);
    assert.match(text, /reports a hand-edit as\s+drift/u);
    assert.match(text, /never fork them locally/u);
});

test("the block states concise output by default and --full for context", async () => {
    // Act
    const text = await block();

    // Assert
    assert.match(text, /one compact JSON line/u);
    assert.match(text, /`--full`/u);
    assert.match(text, /results/u);
});

test("the block points at the offline explain surface for lookups", async () => {
    // Act
    const text = await block();

    // Assert
    assert.match(text, /defined explain/u);
    assert.match(text, /offline/u);
});

test("the block points at the knowledge-docs convention", async () => {
    // Act
    const text = await block();

    // Assert
    assert.match(text, /Knowledge is documented/u);
    assert.match(text, /standards\/documentation\.md/u);
});

test("the block points at mutation-friendly design and the ratchet rule", async () => {
    // Act
    const text = await block();

    // Assert
    assert.match(text, /defined explain mutation-friendly/u);
    assert.match(text, /Never weaken a ratchet/u);
    assert.match(text, /never a lowering/u);
});

test("the block carries the first-time oracle checks", async () => {
    // Act
    const text = await block();

    // Assert — the five estate-measured survivor classes, named for an agent
    // that never opens the test guides.
    assert.match(text, /limit ± 1/u);
    assert.match(text, /both ends of\s+`\.trim\(\)`/u);
    assert.match(text, /≥2-element/u);
    assert.match(text, /whole-shape `deepEqual`/u);
    assert.match(text, /positive and negative per named/u);
    assert.match(text, /untested `\?\.`\/`\?\?`/u);
});

test("the block preserves project content above and below on re-install", async () => {
    // Arrange
    const template = await block();
    const root = await mkdtemp(join(tmpdir(), "quality-agents-prompt-"));
    try {
        const target = join(root, "AGENTS.md");
        const above = "# Project\n\nOur house rules.\n\n";
        const below = "\n\n## License\n\nMIT.\n";
        await writeFile(target, `${above}${template}${below}`);
        // A fresh template (simulating a gate update) must replace only the block.
        const updated = template.replace(
            "Tighten the floor",
            "Tighten the floor (updated)",
        );
        // Act
        await writeMarkedBlock({ filePath: target, block: updated });

        // Assert
        const result = await readFile(target, "utf8");
        assert.ok(result.startsWith(above), "content above is verbatim");
        assert.ok(result.endsWith(below), "content below is verbatim");
        assert.match(result, /floor \(updated\)/u);
        assert.equal(result.includes("Our house rules."), true);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
