// Guards the TypeScript shapes in standards/testing/property-testing-typescript.md:
// every `<!-- snippet: name -->` block must appear verbatim in its shipping
// source, so a fast-check API drift is a red build rather than stale prose.
// Run: node --test runtime/lib/property-testing-typescript-snippets.test.mts

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { snippetDrift, snippetsFrom } from "../core/snippet-guard.mts";

const REPO_ROOT = join(import.meta.dirname, "..", "..");
const PAGE = join(
    REPO_ROOT,
    "standards",
    "testing",
    "property-testing-typescript.md",
);

/** The shipping file that carries each marked snippet, repo-relative. */
const SOURCE_BY_SNIPPET: Readonly<Record<string, string>> = {
    law: "runtime/core/test-review/mask.property.test.mts",
    clause: "runtime/core/test-review/mask.property.test.mts",
    generator: "runtime/core/test-review/mask.property.test.mts",
    canary: "runtime/core/test-review/mask.property.test.mts",
    "seed-channel": "runtime/lib/property-seed.mts",
};

function extractSnippets(doc: string): Map<string, string> {
    return snippetsFrom({ doc, fence: "typescript" });
}

/**
 * Report every marked snippet that is unknown or absent from its source.
 *
 * @param root0 The page and the source reader to check.
 * @param root0.doc The markdown page text.
 * @param root0.sourceContent Reads a repo-relative source path to its text.
 * @returns One message per drift; empty when every snippet matches.
 */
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

/** Read a shipping source beside the page under test. */
function sourceContent(path: string): string {
    return readFileSync(join(REPO_ROOT, path), "utf8");
}

test("propertyTestingTypescriptSnippets_markedBlocks_areContainedInTheirSources", () => {
    // Arrange
    const doc = readFileSync(PAGE, "utf8");

    // Act
    const drift = findDrift({ doc, sourceContent });

    // Assert
    assert.deepEqual(drift, []);
});

test("propertyTestingTypescriptSnippets_everyRegisteredMarker_hasABlock", () => {
    // Arrange
    const doc = readFileSync(PAGE, "utf8");

    // Act
    const names = [...extractSnippets(doc).keys()];

    // Assert
    assert.deepEqual(names.sort(), Object.keys(SOURCE_BY_SNIPPET).sort());
});

test("propertyTestingTypescriptSnippets_mutatedBlock_isReportedAsDrift", () => {
    // Arrange — the page says "PreservesOffsets"; the source says "Changed".
    const doc = [
        "<!-- snippet: law -->",
        "```typescript",
        'test("maskTestSource_ForAnySource_PreservesOffsets", () => {',
        "```",
    ].join("\n");
    const changedSource = () =>
        'test("maskTestSource_ForAnySource_PreservesChanged", () => {';

    // Act
    const drift = findDrift({ doc, sourceContent: changedSource });

    // Assert
    assert.deepEqual(drift, [
        'snippet "law" does not appear verbatim in runtime/core/test-review/mask.property.test.mts',
    ]);
});

test("propertyTestingTypescriptSnippets_unknownMarker_isReported", () => {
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

test("propertyTestingTypescriptSnippets_duplicateMarker_isReported", () => {
    // Arrange
    const doc = [
        "<!-- snippet: law -->",
        "```typescript",
        "one();",
        "```",
        "",
        "<!-- snippet: law -->",
        "```typescript",
        "two();",
        "```",
    ].join("\n");

    // Act / Assert
    assert.throws(
        () => extractSnippets(doc),
        /"law" is declared more than once/u,
    );
});

test("propertyTestingTypescriptSnippets_markerWithoutTypeScriptFence_doesNotBorrowTheNextBlock", () => {
    // Arrange — the first marker's fence is tagged `ts`, not `typescript`.
    const doc = [
        "<!-- snippet: law -->",
        "```ts",
        "one();",
        "```",
        "",
        "<!-- snippet: round-trips -->",
        "```typescript",
        "two();",
        "```",
    ].join("\n");

    // Act / Assert
    assert.throws(() => extractSnippets(doc), /"law" has no typescript fence/u);
});
