// core/bounded-output.mts — a tool result's last words, bounded for a notice.
//
// A failure notice names its cause at the end of a stream (a stack trace, a
// summary), so the tail is kept and the whole capped by line count and bytes.
// Shared by the steps that word their own crash or config notice.

import type { CommandResult } from "../../lib/proc.mts";

/** Lines of output kept in a failure notice, and its hard character bound. */
const TAIL_LINES = 6;
export const TAIL_CHARS = 360;

/** Output of a result as one trimmed block: stderr first, then stdout. */
export function outputBlock({ result }: { result: CommandResult }): string {
    return [result.stderr, result.stdout]
        .map((stream) => stream.trim())
        .filter((stream) => stream !== "")
        .join("\n");
}

/**
 * The last few lines of a result's output on one line, bounded by count and
 * characters — a heap dump or stack trace names its cause at the end.
 *
 * @param root0 the parameter object
 * @param root0.result the child-process result whose output is summarised
 * @returns the bounded tail, or "no output" when both streams are empty
 */
export function boundedTail({ result }: { result: CommandResult }): string {
    const text = outputBlock({ result });
    if (text === "") {
        return "no output";
    }
    const lines = text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "");
    return boundText({ text: lines.slice(-TAIL_LINES).join(" | ") });
}

/**
 * Truncate text to the notice byte bound, keeping its end.
 *
 * @param root0 the parameter object
 * @param root0.text the text to bound
 * @returns the text when it fits, else an ellipsis plus the final bytes
 */
export function boundText({ text }: { text: string }): string {
    if (Buffer.byteLength(text) <= TAIL_CHARS) {
        return text;
    }
    const chars = [...text];
    const kept: string[] = [];
    let bytes = 0;
    for (let index = chars.length - 1; index >= 0; index -= 1) {
        const char = chars[index]!;
        const width = Buffer.byteLength(char);
        if (bytes + width > TAIL_CHARS - 3) {
            break;
        }
        kept.unshift(char);
        bytes += width;
    }
    return `...${kept.join("")}`;
}
