// Property laws for the managed-block upsert: a second install is idempotent,
// neighbours survive verbatim, and only the marked span is replaced. The named
// examples stay in agents-block.test.mts.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import fc from "fast-check";

import { PROPERTY_SEED } from "./property-seed.mts";
import { BLOCK_END, BLOCK_START, writeMarkedBlock } from "./agents-block.mts";

async function makeTempTree(): Promise<string> {
    return mkdtemp(join(tmpdir(), "quality-agents-block-"));
}

/** Install the managed block twice in a row, returning the file after each write. */
async function rewriteTwice({
    target,
    block,
}: {
    target: string;
    block: string;
}): Promise<[string, string]> {
    await writeMarkedBlock({ filePath: target, block });
    const first = await readFile(target, "utf8");
    await writeMarkedBlock({ filePath: target, block });
    const second = await readFile(target, "utf8");
    return [first, second];
}

const FRESH_BLOCK_LINES = [BLOCK_START, "fresh block", BLOCK_END];
const FRESH_BLOCK = FRESH_BLOCK_LINES.join("\n");

const neighbourLine = fc.constantFrom(
    "text",
    "## heading",
    "",
    "- item",
    "```",
    "trailing  ",
);
/** The documented neighbour domain: text, a heading, blank, a list item, a fence and trailing spaces, up to six lines. */
const neighbourLines = fc.array(neighbourLine, { maxLength: 6 });

/** Writes a stale block between neighbours, then installs the fresh block twice. */
async function rewriteWithNeighbours({
    before,
    after,
}: {
    before: string[];
    after: string[];
}): Promise<{ first: string; second: string }> {
    const root = await makeTempTree();
    try {
        const target = join(root, "AGENTS.md");
        await writeFile(
            target,
            [...before, BLOCK_START, "stale", BLOCK_END, ...after].join("\n"),
        );
        const [first, second] = await rewriteTwice({
            target,
            block: FRESH_BLOCK,
        });
        return { first, second };
    } finally {
        await rm(root, { recursive: true, force: true });
    }
}

/** Whether a second write leaves the file byte-identical. */
function isIdempotent({
    first,
    second,
}: {
    first: string;
    second: string;
}): boolean {
    return second === first;
}

/** Whether the content above and below the marked span survives verbatim. */
function hasPreservedNeighbours({
    before,
    after,
    first,
}: {
    before: string[];
    after: string[];
    first: string;
}): boolean {
    const lines = first.split("\n");
    return (
        lines.slice(0, before.length).join("\n") === before.join("\n") &&
        lines.slice(lines.length - after.length).join("\n") === after.join("\n")
    );
}

/** Whether the marked span itself holds the fresh block. */
function hasOnlyTheMarkedSpanReplaced({
    before,
    first,
}: {
    before: string[];
    first: string;
}): boolean {
    const lines = first.split("\n");
    return (
        lines
            .slice(before.length, before.length + FRESH_BLOCK_LINES.length)
            .join("\n") === FRESH_BLOCK
    );
}

// Why use real-filesystem here: the managed-block write is the subject, so the law exercises a real file.
/** The documented idempotence: installing the managed block twice changes nothing, for any neighbour lines around it. */
test("writeMarkedBlock_WhenInstalledTwice_IsIdempotent", async () => {
    // Act & Assert
    await fc.assert(
        fc.asyncProperty(
            neighbourLines,
            neighbourLines,
            async (before, after) => {
                // Act
                const { first, second } = await rewriteWithNeighbours({
                    before,
                    after,
                });

                // Assert
                return isIdempotent({ first, second });
            },
        ),
        { seed: PROPERTY_SEED },
    );
});

/** A rewrite leaves every line before and after the managed block untouched. */
test("writeMarkedBlock_OnEveryRewrite_PreservesNeighbours", async () => {
    // Act & Assert
    await fc.assert(
        fc.asyncProperty(
            neighbourLines,
            neighbourLines,
            async (before, after) => {
                // Act
                const { first } = await rewriteWithNeighbours({
                    before,
                    after,
                });

                // Assert
                return hasPreservedNeighbours({ before, after, first });
            },
        ),
        { seed: PROPERTY_SEED },
    );
});

/** A stale marked span is replaced in place; the surrounding document is unchanged. */
test("writeMarkedBlock_ForAnyStaleSpan_ReplacesOnlyTheMarkedSpan", async () => {
    // Act & Assert
    await fc.assert(
        fc.asyncProperty(
            neighbourLines,
            neighbourLines,
            async (before, after) => {
                // Act
                const { first } = await rewriteWithNeighbours({
                    before,
                    after,
                });

                // Assert
                return hasOnlyTheMarkedSpanReplaced({ before, first });
            },
        ),
        { seed: PROPERTY_SEED },
    );
});

test("neighbourLines_reachesTheDocumentedEdges", () => {
    // Act
    const samples = fc.sample(neighbourLines, {
        seed: PROPERTY_SEED,
        numRuns: 200,
    });

    // Assert
    assert.equal(
        samples.some((lines) => lines.length === 0),
        true,
        "the empty neighbour list is reached",
    );
    const values = [...new Set(samples.flat())].sort();
    assert.deepEqual(values, [
        "",
        "## heading",
        "- item",
        "```",
        "text",
        "trailing  ",
    ]);
});

/** One row of the canary matrix. */
interface MutationCase {
    readonly because: string;
    readonly expected: boolean;
    readonly judge: () => boolean;
}

const CANARY_BEFORE = ["# Project", "", "I own this bit."];
const CANARY_AFTER = ["", "Copyright: me."];

test("writeMarkedBlock_WhenTheImplementationIsMutated_IsFalsified", async () => {
    // Arrange
    const { first, second } = await rewriteWithNeighbours({
        before: CANARY_BEFORE,
        after: CANARY_AFTER,
    });
    const mutations: MutationCase[] = [
        {
            because:
                "control: the real rewrite is idempotent and keeps its neighbours",
            expected: true,
            judge: () =>
                isIdempotent({ first, second }) &&
                hasPreservedNeighbours({
                    before: CANARY_BEFORE,
                    after: CANARY_AFTER,
                    first,
                }) &&
                hasOnlyTheMarkedSpanReplaced({
                    before: CANARY_BEFORE,
                    first,
                }),
        },
        {
            because: "a second write that changes the file must be caught",
            expected: false,
            judge: () => isIdempotent({ first, second: `${second}\n` }),
        },
        {
            because: "a rewrite that drops a neighbour must be caught",
            expected: false,
            judge: () =>
                hasPreservedNeighbours({
                    before: CANARY_BEFORE,
                    after: CANARY_AFTER,
                    first: first.split("\n").slice(1).join("\n"),
                }),
        },
        {
            because: "a stale block left in place must be caught",
            expected: false,
            judge: () =>
                hasOnlyTheMarkedSpanReplaced({
                    before: CANARY_BEFORE,
                    first: first.replace("fresh block", "stale"),
                }),
        },
    ];

    // Act
    const failed = mutations
        .filter(({ expected, judge }) => judge() !== expected)
        .map(({ because }) => because);

    // Assert
    assert.deepEqual(failed, []);
});
