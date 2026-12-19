// core/agents-block.mts — managed AGENTS.md block decisions.
//
// Pure marker extraction, upsert and status classification. The shell
// (`runtime/lib/agents-block.mts`) owns the file reads and writes through the
// fs adapter.

/** Opening marker of the gate-managed AGENTS.md block. */
export const BLOCK_START = "<!-- defined:start -->";

/** Closing marker of the gate-managed AGENTS.md block. */
export const BLOCK_END = "<!-- defined:end -->";

/** Install/verify state of the managed AGENTS.md block. */
export type MarkedBlockStatus = "present" | "absent" | "drift" | "corrupt";

/**
 * Extract the managed block from a template: the span from BLOCK_START to
 * BLOCK_END inclusive. Throws when either marker is missing or out of order,
 * so a malformed template fails in setup, never mid-install.
 *
 * @param input The template text and its path for the error message.
 * @param input.text The template content.
 * @param input.templatePath Path named when a marker is missing or out of order.
 * @returns The marked span.
 */
export function extractMarkedBlock({
    text,
    templatePath,
}: {
    text: string;
    templatePath: string;
}): string {
    const lines = text.split("\n");
    const startLine = lines.findIndex((line) => line.includes(BLOCK_START));
    const endLine = lines.findIndex((line) => line.includes(BLOCK_END));
    if (startLine === -1 || endLine === -1 || startLine > endLine) {
        throw new Error(
            `template ${templatePath} must contain ${BLOCK_START} before ${BLOCK_END}`,
        );
    }
    return lines.slice(startLine, endLine + 1).join("\n");
}

/**
 * Upsert the managed block in existing content (line-oriented). Absent
 * content: the block becomes the whole file. Present but unmarked: the block
 * is appended (one newline separates it from existing content). Present and
 * marked: only the marked lines are replaced, everything else untouched.
 *
 * @param input Existing content, target path and block to install.
 * @param input.existing Existing file content, or `""` when absent.
 * @param input.filePath Path named when the markers are corrupt.
 * @param input.block The block to install.
 * @returns The next file content.
 */
export function upsertMarkedBlock({
    existing,
    filePath,
    block,
}: {
    existing: string;
    filePath: string;
    block: string;
}): string {
    const lines = existing === "" ? [] : existing.split("\n");
    const startLine = lines.findIndex((line) => line.includes(BLOCK_START));
    const endLine = lines.findIndex((line) => line.includes(BLOCK_END));
    if (
        (startLine === -1) !== (endLine === -1) ||
        (startLine !== -1 && startLine > endLine)
    ) {
        throw new Error(
            `${filePath} has a half-written or out-of-order defined block — resolve by hand, do not rerun`,
        );
    }

    const blockLines = block.split("\n");
    if (startLine === -1) {
        // A content file that ends with "\n" splits into a trailing ""; dropping
        // it before appending keeps the block's marker as the sole separator
        // (no stray blank line), and is stable across re-runs.
        const base = lines.at(-1) === "" ? lines.slice(0, -1) : lines;
        return base.concat(blockLines).join("\n");
    }
    return lines
        .slice(0, startLine)
        .concat(blockLines, lines.slice(endLine + 1))
        .join("\n");
}

/**
 * Classify the managed block in existing content without writing a byte.
 *
 * - `corrupt`: one marker present, the other missing, or out of order.
 * - `absent`: no markers in the file.
 * - `drift`: marked block present but differs from the template.
 * - `present`: marked block matches the template exactly.
 *
 * @param input Existing content and expected block.
 * @param input.existing Existing file content, or `""` when absent.
 * @param input.block The expected block.
 * @returns The block status.
 */
export function markedBlockStatus({
    existing,
    block,
}: {
    existing: string;
    block: string;
}): MarkedBlockStatus {
    const lines = existing === "" ? [] : existing.split("\n");
    const startLine = lines.findIndex((line) => line.includes(BLOCK_START));
    const endLine = lines.findIndex((line) => line.includes(BLOCK_END));
    if (
        (startLine === -1) !== (endLine === -1) ||
        (startLine !== -1 && startLine > endLine)
    ) {
        return "corrupt";
    }
    if (startLine === -1) {
        return "absent";
    }
    const present = lines.slice(startLine, endLine + 1).join("\n");
    return present === block ? "present" : "drift";
}
