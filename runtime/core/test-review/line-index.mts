// core/test-review/line-index.mts — one line table per reviewed source.
//
// The test-hygiene engine asks for offsets and line text repeatedly across a
// single source. Building the line starts and text once per source keeps
// `lineAt` and comment-block lookups off the O(offset) and O(file) paths.

/** A source's precomputed line table: offset-to-line and line-to-text lookups. */
export interface LineIndex {
    /** The source lines as `split("\n")` yields them (trailing empty line included). */
    readonly lines: readonly string[];
    /** 1-based line number holding character offset `index`. */
    lineAt(index: number): number;
    /** The text of 1-based line `line`, or "" when it is past the source. */
    line(line: number): string;
}

/**
 * Build a source's line index once.
 *
 * @param input the source text
 * @param input.content full UTF-8 source contents
 * @returns the per-source line index
 */
export function createLineIndex({ content }: { content: string }): LineIndex {
    const lines = content.split("\n");
    const starts: number[] = [];
    let offset = 0;
    for (const line of lines) {
        starts.push(offset);
        offset += line.length + 1;
    }
    return {
        lines,
        lineAt(index: number): number {
            const limit = Math.min(index, content.length);
            let low = 0;
            let high = starts.length;
            while (low < high) {
                const mid = (low + high) >> 1;
                if (starts[mid]! <= limit) {
                    low = mid + 1;
                } else {
                    high = mid;
                }
            }
            return Math.max(1, low);
        },
        line(line: number): string {
            return lines[line - 1] ?? "";
        },
    };
}
