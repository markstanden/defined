// Guards the TypeScript shapes in docs/defined/effect-frontier.md: every
// `<!-- snippet: name -->` block must appear verbatim in its shipping source,
// so the facade example cannot drift from the adapters.
// Run: node --test runtime/lib/effect-frontier-snippets.test.mts

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { snippetDrift, snippetsFrom } from "../core/snippet-guard.mts";

const REPO_ROOT = join(import.meta.dirname, "..", "..");
const PAGE = join(REPO_ROOT, "docs", "defined", "effect-frontier.md");

/** The shipping source carrying each marked snippet, repo-relative. */
const SOURCE_BY_SNIPPET: Readonly<Record<string, string>> = {
    "clock-adapter": "runtime/lib/adapters/clock.mts",
    "console-adapter": "runtime/lib/adapters/console.mts",
    "pure-core": "docs/fixtures/effect-frontier/pure-core/fixture.mts",
    "fake-port-use-case": "docs/fixtures/effect-frontier/use-case/fixture.mts",
    "adapter-round-trip": "runtime/lib/adapters/clock.test.mts",
};

function extractSnippets(doc: string): Map<string, string> {
    return snippetsFrom({ doc, fence: "typescript" });
}

function findDrift({
    doc,
    sourceContent,
}: {
    doc: string;
    sourceContent: (path: string) => string;
}): string[] {
    return snippetDrift({
        doc,
        fence: "typescript",
        sourceBySnippet: SOURCE_BY_SNIPPET,
        sourceContent,
    });
}

test("effectFrontierSnippets_markedBlocks_areContainedInTheirSources", () => {
    // Arrange
    const doc = readFileSync(PAGE, "utf8");

    // Act
    const drift = findDrift({
        doc,
        sourceContent: (path) => readFileSync(join(REPO_ROOT, path), "utf8"),
    });

    // Assert
    assert.deepEqual(drift, []);
});

test("effectFrontierSnippets_everyRegisteredMarker_hasABlock", () => {
    // Arrange
    const doc = readFileSync(PAGE, "utf8");

    // Act
    const names = [...extractSnippets(doc).keys()];

    // Assert
    assert.deepEqual(names.sort(), Object.keys(SOURCE_BY_SNIPPET).sort());
});

test("effectFrontierSnippets_mutatedBlock_isReportedAsDrift", () => {
    // Arrange
    const doc = [
        "<!-- snippet: pure-core -->",
        "```typescript",
        "export function changed(): boolean {",
        "```",
    ].join("\n");

    // Act
    const drift = findDrift({ doc, sourceContent: () => "export const other" });

    // Assert
    assert.deepEqual(drift, [
        'snippet "pure-core" does not appear verbatim in docs/fixtures/effect-frontier/pure-core/fixture.mts',
    ]);
});

test("effectFrontierSnippets_unknownMarker_isReported", () => {
    // Arrange
    const doc = [
        "<!-- snippet: unknown -->",
        "```typescript",
        "one();",
        "```",
    ].join("\n");

    // Act
    const drift = findDrift({ doc, sourceContent: () => "one();" });

    // Assert
    assert.deepEqual(drift, ['snippet "unknown" has no source registered']);
});

test("effectFrontierSnippets_emptyBlock_isReported", () => {
    // Arrange
    const doc = ["<!-- snippet: pure-core -->", "```typescript", "```"].join(
        "\n",
    );

    // Act
    const drift = findDrift({ doc, sourceContent: () => "" });

    // Assert
    assert.deepEqual(drift, ['snippet "pure-core" is empty']);
});

test("effectFrontierSnippets_unterminatedFence_isRejected", () => {
    // Arrange
    const doc = ["<!-- snippet: pure-core -->", "```typescript", "one();"].join(
        "\n",
    );

    // Act & Assert
    assert.throws(
        () => extractSnippets(doc),
        /"pure-core" has an unterminated fence/u,
    );
});
