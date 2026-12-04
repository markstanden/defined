// Tests for lib/agents-block.mts: managed-block upsert into AGENTS.md.
// Run: node --test runtime/lib/agents-block.test.mts

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import fc from "fast-check";

import { PROPERTY_SEED } from "./property-seed.mts";
import {
    BLOCK_END,
    BLOCK_START,
    checkMarkedBlock,
    readMarkedBlock,
    readContentsOrEmpty,
    writeMarkedBlock,
} from "./agents-block.mts";

const BLOCK = [
    BLOCK_START,
    "House standards index: https://github.com/markstanden/defined",
    BLOCK_END,
].join("\n");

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

test("readMarkedBlock returns the marked span, newline-terminated", async () => {
    // Arrange
    const root = await makeTempTree();
    try {
        const tpl = join(root, "template.md");
        await writeFile(tpl, `lead-in\n${BLOCK}\ntrailing\n`);

        // Act & Assert
        assert.equal(await readMarkedBlock({ templatePath: tpl }), BLOCK);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("readMarkedBlock throws when a marker is missing", async () => {
    // Arrange
    const root = await makeTempTree();
    try {
        const tpl = join(root, "template.md");
        await writeFile(tpl, `only ${BLOCK_START} here\n`);

        // Act & Assert
        await assert.rejects(
            () => readMarkedBlock({ templatePath: tpl }),
            /must contain/u,
        );
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("writeMarkedBlock creates AGENTS.md when absent", async () => {
    // Arrange
    const root = await makeTempTree();
    try {
        const target = join(root, "AGENTS.md");

        // Act
        await writeMarkedBlock({ filePath: target, block: BLOCK });

        // Assert
        assert.equal(await readFile(target, "utf8"), BLOCK);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("writeMarkedBlock appends after unmarked content, preserving it verbatim", async () => {
    // Arrange
    const root = await makeTempTree();
    try {
        const target = join(root, "AGENTS.md");
        const mine = "# My Project\n\nSome private conventions.\n";
        await writeFile(target, mine);

        // Act
        await writeMarkedBlock({ filePath: target, block: BLOCK });

        // Assert
        assert.equal(await readFile(target, "utf8"), `${mine}${BLOCK}`);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("writeMarkedBlock inserts a newline before the block when content lacks one", async () => {
    // Arrange
    const root = await makeTempTree();
    try {
        const target = join(root, "AGENTS.md");
        await writeFile(target, "no trailing newline");

        // Act
        await writeMarkedBlock({ filePath: target, block: BLOCK });

        // Assert
        assert.equal(
            await readFile(target, "utf8"),
            `no trailing newline\n${BLOCK}`,
        );
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("writeMarkedBlock replaces only marked lines on re-run, preserving neighbours", async () => {
    // Arrange
    const root = await makeTempTree();
    try {
        const target = join(root, "AGENTS.md");
        const before = "# Project\n\nI own this bit.\n";
        const after = "\nCopyright: me.\n";
        await writeFile(target, `${before}${BLOCK}${after}`);
        const replacement = [
            BLOCK_START,
            "Newer standards pointer.",
            BLOCK_END,
        ].join("\n");

        // Act
        await writeMarkedBlock({ filePath: target, block: replacement });

        // Assert
        assert.equal(
            await readFile(target, "utf8"),
            `${before}${replacement}${after}`,
        );
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("writeMarkedBlock is idempotent: a second run leaves the file byte-identical", async () => {
    // Arrange — install once, then capture the bytes.
    const root = await makeTempTree();
    try {
        const target = join(root, "AGENTS.md");
        await writeFile(target, `# Project\n\n${BLOCK}\nabove all, be kind.\n`);
        await writeMarkedBlock({ filePath: target, block: BLOCK });
        const first = await readFile(target, "utf8");

        // Act — install a second time.
        await writeMarkedBlock({ filePath: target, block: BLOCK });

        // Assert
        assert.equal(await readFile(target, "utf8"), first);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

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

test("writeMarkedBlock throws on a half-written block", async () => {
    // Arrange
    const root = await makeTempTree();
    try {
        const target = join(root, "AGENTS.md");
        await writeFile(target, `${BLOCK_END} without its start\n`);

        // Act & Assert
        await assert.rejects(
            () => writeMarkedBlock({ filePath: target, block: BLOCK }),
            /half-written or out-of-order/u,
        );
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("readContentsOrEmpty returns empty string for a missing file", async () => {
    // Arrange
    const root = await makeTempTree();
    try {
        // Act & Assert
        assert.equal(
            await readContentsOrEmpty({ filePath: join(root, "nope") }),
            "",
        );
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

// Why use assertion-in-loop here: the loop walks one table of states, and each
// row's name is the assertion message, so a failure names the case.
test("checkMarkedBlock reports absent, present, drift or corrupt", async () => {
    // Arrange — one row per state: no file, the block verbatim, a body that has
    // moved on, and an end marker with no start. The absent row must run first.
    const drifted = [BLOCK_START, "Out-of-date pointer.", BLOCK_END].join("\n");
    const cases: Array<{ state: string; content?: string; expected: string }> =
        [
            { state: "absent", expected: "absent" },
            { state: "present", content: BLOCK, expected: "present" },
            { state: "drift", content: drifted, expected: "drift" },
            {
                state: "corrupt",
                content: `${BLOCK_END} without its start\n`,
                expected: "corrupt",
            },
        ];
    const root = await makeTempTree();
    try {
        const target = join(root, "AGENTS.md");
        for (const { state, content, expected } of cases) {
            // Act & Assert — the row name lands in the failure message
            if (content !== undefined) {
                await writeFile(target, content);
            }
            assert.equal(
                await checkMarkedBlock({ filePath: target, block: BLOCK }),
                expected,
                state,
            );
        }
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
