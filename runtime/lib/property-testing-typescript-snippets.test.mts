// Guards the TypeScript shapes in standards/testing/property-testing-typescript.md:
// every `<!-- snippet: name -->` block must appear verbatim in its shipping
// source, so a fast-check API drift is a red build rather than stale prose.
// Run: node --test runtime/lib/property-testing-typescript-snippets.test.mts

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const REPO_ROOT = join(import.meta.dirname, "..", "..");
const PAGE = join(
    REPO_ROOT,
    "standards",
    "testing",
    "property-testing-typescript.md",
);

/** The shipping file that carries each marked snippet, repo-relative. */
const SOURCE_BY_SNIPPET: Readonly<Record<string, string>> = {
    law: "runtime/lib/test-review/mask.property.test.mts",
    clause: "runtime/lib/test-review/mask.property.test.mts",
    generator: "runtime/lib/test-review/mask.property.test.mts",
    canary: "runtime/lib/test-review/mask.property.test.mts",
    "seed-channel": "runtime/lib/property-seed.mts",
};

const MARKER = /^<!-- snippet: (?<name>[a-z0-9-]+) -->$/u;
const FENCE_OPEN = /^```typescript$/u;
const FENCE_CLOSE = /^```$/u;

/**
 * Extract each marked snippet's fenced TypeScript body, keyed by marker name.
 *
 * @param doc The markdown page carrying the markers.
 * @returns Name → block text, without the fences or a trailing newline.
 * @throws When a marker is declared twice, or has no `typescript` fence in its
 *   own region before the next marker.
 */
function snippetsFrom(doc: string): Map<string, string> {
    const lines = doc.split("\n");
    const snippets = new Map<string, string>();
    for (let index = 0; index < lines.length; index += 1) {
        const marker = MARKER.exec(lines[index] ?? "");
        if (marker === null) {
            continue;
        }
        const name = marker.groups?.["name"] ?? "";
        if (snippets.has(name)) {
            throw new Error(`snippet "${name}" is declared more than once`);
        }
        const nextMarker = lines.findIndex(
            (line, candidate) => candidate > index && MARKER.test(line),
        );
        const regionEnd = nextMarker === -1 ? lines.length : nextMarker;
        const open = lines.findIndex(
            (line, candidate) =>
                candidate > index &&
                candidate < regionEnd &&
                FENCE_OPEN.test(line),
        );
        if (open === -1) {
            throw new Error(`snippet "${name}" has no typescript fence`);
        }
        const close = lines.findIndex(
            (line, candidate) =>
                candidate > open &&
                candidate < regionEnd &&
                FENCE_CLOSE.test(line),
        );
        if (close === -1) {
            throw new Error(`snippet "${name}" has an unterminated fence`);
        }
        snippets.set(name, lines.slice(open + 1, close).join("\n"));
    }
    return snippets;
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
    const drift: string[] = [];
    for (const [name, block] of snippetsFrom(doc)) {
        const sourcePath = SOURCE_BY_SNIPPET[name];
        if (sourcePath === undefined) {
            drift.push(`snippet "${name}" has no source registered`);
            continue;
        }
        if (block.length === 0) {
            drift.push(`snippet "${name}" is empty`);
            continue;
        }
        if (!sourceContent(sourcePath).includes(block)) {
            drift.push(
                `snippet "${name}" does not appear verbatim in ${sourcePath}`,
            );
        }
    }
    return drift;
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
    const names = [...snippetsFrom(doc).keys()];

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
        'snippet "law" does not appear verbatim in runtime/lib/test-review/mask.property.test.mts',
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
    assert.throws(() => snippetsFrom(doc), /"law" is declared more than once/u);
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
    assert.throws(() => snippetsFrom(doc), /"law" has no typescript fence/u);
});
