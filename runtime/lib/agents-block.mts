// runtime/lib/agents-block.mts — decision #14: seed, never own, a consumer AGENTS.md.
//
// Writes a marker-delimited managed block (<!-- defined:start --> …
// <!-- defined:end -->) into a target AGENTS.md from a template. Re-runs
// rewrite only the marked lines; project content above and below is preserved
// verbatim. A half-written block (one marker present) is treated as a broken
// install and fails loudly rather than being clobbered.
//
// Pure marker decisions live in core/agents-block.mts; this shell reads and
// writes through the fs adapter and re-exports the contract.

import { isErrno } from "../core/errno.mts";
import {
    extractMarkedBlock,
    markedBlockStatus,
    upsertMarkedBlock,
    type MarkedBlockStatus,
} from "../core/agents-block.mts";
import { nodeFs } from "./adapters/fs.mts";

export { BLOCK_START, BLOCK_END } from "../core/agents-block.mts";
export type { MarkedBlockStatus } from "../core/agents-block.mts";

/** Read a file's text, returning "" when it does not exist. */
export async function readContentsOrEmpty({
    filePath,
}: {
    filePath: string;
}): Promise<string> {
    try {
        return await nodeFs.readText({ path: filePath });
    } catch (err) {
        if (isErrno(err, "ENOENT")) return "";
        throw err;
    }
}

/**
 * Extract the managed block from a template file: the span from BLOCK_START to
 * BLOCK_END inclusive. Throws when either marker is missing or out of order,
 * so a malformed template fails in setup, never mid-install.
 */
export async function readMarkedBlock({
    templatePath,
}: {
    templatePath: string;
}): Promise<string> {
    const text = await nodeFs.readText({ path: templatePath });
    return extractMarkedBlock({ text, templatePath });
}

/**
 * Upsert the managed block in filePath (line-oriented). Absent target: the
 * block becomes the whole file. Present but unmarked: the block is appended
 * (one newline separates it from existing content). Present and marked: only
 * the marked lines are replaced, everything else untouched.
 */
export async function writeMarkedBlock({
    filePath,
    block,
}: {
    filePath: string;
    block: string;
}): Promise<void> {
    const existing = await readContentsOrEmpty({ filePath });
    const next = upsertMarkedBlock({ existing, filePath, block });
    await nodeFs.writeText({ path: filePath, text: next });
}

/**
 * Read-only counterpart of writeMarkedBlock: classify the managed block in
 * filePath without writing a byte. Used by `verify` to detect absence, drift
 * or marker corruption before the check pass.
 */
export async function checkMarkedBlock({
    filePath,
    block,
}: {
    filePath: string;
    block: string;
}): Promise<MarkedBlockStatus> {
    const existing = await readContentsOrEmpty({ filePath });
    return markedBlockStatus({ existing, block });
}
