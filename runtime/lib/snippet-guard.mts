// snippet-guard.mts — shared guard for documentation snippets pinned to source.
//
// A `<!-- snippet: name -->` marker in a page names a fenced block that must
// appear verbatim in its registered source file, so API drift is a red build
// rather than stale prose.

const SNIPPET_MARKER = /^<!-- snippet: ([a-z0-9-]+) -->$/u;

/** Extract one marker's fenced block, or throw on a missing fence. */
function snippetBlock({
    lines,
    index,
    name,
    fence,
}: {
    lines: string[];
    index: number;
    name: string;
    fence: string;
}): string {
    const nextMarker = lines.findIndex(
        (line, candidate) => candidate > index && SNIPPET_MARKER.test(line),
    );
    const regionEnd = nextMarker === -1 ? lines.length : nextMarker;
    const openFence = `\`\`\`${fence}`;
    const open = lines.findIndex(
        (line, candidate) =>
            candidate > index && candidate < regionEnd && line === openFence,
    );
    if (open === -1) {
        throw new Error(`snippet "${name}" has no ${fence} fence`);
    }
    const close = lines.findIndex(
        (line, candidate) =>
            candidate > open && candidate < regionEnd && line === "```",
    );
    if (close === -1) {
        throw new Error(`snippet "${name}" has an unterminated fence`);
    }
    return lines.slice(open + 1, close).join("\n");
}

/**
 * Extract each marked snippet's fenced source block, keyed by marker name.
 *
 * @param input The page text and fence language.
 * @param input.doc The markdown page carrying the markers.
 * @param input.fence The fenced-block language tag (for example `typescript`).
 * @returns Marker name → block text, without fences or a trailing newline.
 * @throws When a marker is repeated, lacks its fence, or has an unterminated
 *   fence in its own region.
 */
export function snippetsFrom({
    doc,
    fence,
}: {
    doc: string;
    fence: string;
}): Map<string, string> {
    const lines = doc.split("\n");
    const snippets = new Map<string, string>();
    for (let index = 0; index < lines.length; index += 1) {
        const match = SNIPPET_MARKER.exec(lines[index]!);
        if (match === null) {
            continue;
        }
        const name = match[1]!;
        if (snippets.has(name)) {
            throw new Error(`snippet "${name}" is declared more than once`);
        }
        snippets.set(name, snippetBlock({ lines, index, name, fence }));
    }
    return snippets;
}

/**
 * Report every marked snippet that is unknown or absent from its source.
 *
 * @param input The page, fence, source map and reader.
 * @param input.doc The markdown page text.
 * @param input.fence The fenced-block language tag.
 * @param input.sourceBySnippet Marker name → repo-relative source path.
 * @param input.sourceContent Reads a repo-relative source path to its text.
 * @returns One message per drift; empty when every snippet matches.
 */
export function snippetDrift({
    doc,
    fence,
    sourceBySnippet,
    sourceContent,
}: {
    doc: string;
    fence: string;
    sourceBySnippet: Readonly<Record<string, string>>;
    sourceContent: (path: string) => string;
}): string[] {
    const drift: string[] = [];
    for (const [name, block] of snippetsFrom({ doc, fence })) {
        const sourcePath = sourceBySnippet[name];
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
