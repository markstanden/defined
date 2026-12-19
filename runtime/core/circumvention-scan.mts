// runtime/core/circumvention-scan.mts — mechanical circumvention candidates
// from an effort's diff, for the reflection report's Circumventions section.
//
// Pure diff analysis over an injected git runner: no spawn, no filesystem.
// These are candidates the reviewer/agent must triage, never verdicts; a diff
// cannot show retry-until-green or a check that never ran, so the report says
// so beside the list.

import { runGit, type BaseTreeRunner } from "../core/base-tree-git.mts";

/** The mechanical candidate classes the scan reports. */
export type CircumventionKind =
    | "disabled-rule"
    | "skip-or-focus"
    | "deleted-test-file"
    | "net-removed-assertions"
    | "gate-config-changed"
    | "why-note"
    | "environment-detection";

/** One candidate line for the report: evidence, not a verdict. */
export interface CircumventionCandidate {
    /** Which candidate class matched. */
    kind: CircumventionKind;
    /** Repo-relative path the evidence sits in (or was deleted from). */
    file: string;
    /** 1-based line in the new file; 0 for a whole-file candidate. */
    line: number;
    /** Short evidence text for the report. */
    detail: string;
}

const DISABLED_RULE_PATTERNS = [
    /eslint-disable/u,
    /@ts-ignore/u,
    /@ts-expect-error/u,
    /@ts-nocheck/u,
    /\bSuppressMessage\b/u,
    /\bnoqa\b/u,
    /#pragma\s+warning\s+disable/u,
    /\bc8\s+ignore\b/u,
    /\bistanbul\s+ignore\b/u,
    /\bExcludeFromCodeCoverage\b/u,
] as const;

const SKIP_FOCUS_PATTERNS = [
    /\.skip\s*\(/u,
    /\.only\s*\(/u,
    /\bxit\s*\(/u,
    /\bfit\s*\(/u,
    /\bSkip\s*=/u,
] as const;

const WHY_NOTE_PATTERN = /Why (?:not )?use [a-z0-9-]+ here:/u;

const ENVIRONMENT_MARKERS = [
    "process.env",
    "Environment.GetEnvironmentVariable",
    "os.environ",
    "getenv(",
] as const;

const ASSERTION_MARKERS = [
    "assert.",
    "assert(",
    "Assert.",
    "expect(",
    "expect.",
    "should",
] as const;

const GATE_CONFIG_FILES = new Set([
    ".defined.json",
    "Directory.Build.props",
    "Directory.Build.targets",
    "sonar-project.properties",
    "tsconfig.json",
    ".editorconfig",
    ".gitattributes",
]);

const GATE_VERIFY_WORKFLOW = ".github/workflows/defined--verify.yml";
const ESLINT_CONFIG_FILE = /^eslint\.config\.[^/]+$/u;
const TEST_FILE_PATH = /\.(?:test|spec)\.[^/]+$/u;
const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u;
const STRING_LITERAL =
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/gu;
const NON_CODE_EXTENSIONS = [".md", ".json"] as const;

interface FileScan {
    oldPath: string | null;
    newPath: string | null;
    added: string[];
    removed: string[];
    markers: CircumventionCandidate[];
}

function emptyFile(): FileScan {
    return {
        oldPath: null,
        newPath: null,
        added: [],
        removed: [],
        markers: [],
    };
}

/** True when the path names a test file in the house layouts. */
function isTestFile({ path }: { path: string }): boolean {
    return TEST_FILE_PATH.test(path) || path.endsWith("Tests.cs");
}

/** True when the path is a gate-owned configuration file. */
function isGateConfig({ path }: { path: string }): boolean {
    const base = path.slice(path.lastIndexOf("/") + 1);
    return (
        GATE_CONFIG_FILES.has(base) ||
        ESLINT_CONFIG_FILE.test(base) ||
        path === GATE_VERIFY_WORKFLOW
    );
}

/** The repo-relative path from a `---`/`+++` diff header, or null for /dev/null. */
function diffPath({ line }: { line: string }): string | null {
    const raw = line.slice(4).trim();
    if (raw === "/dev/null") {
        return null;
    }
    return raw.replace(/^[ab]\//u, "");
}

/** Strip a trailing `//` line comment without a backtracking regex. */
function stripLineComment({ line }: { line: string }): string {
    const index = line.indexOf("//");
    return index === -1 ? line : line.slice(0, index);
}

/** Code text with strings and comments blanked for assertion counting. */
function assertionText({ line }: { line: string }): string {
    const masked = maskStringLiterals({ text: line }).replace(
        /\/\*.*?\*\//gu,
        "",
    );
    return stripLineComment({ line: masked });
}

/** Count assertion-like tokens across lines. */
function countAssertions({ lines }: { lines: readonly string[] }): number {
    let total = 0;
    for (const raw of lines) {
        const line = assertionText({ line: raw });
        for (const marker of ASSERTION_MARKERS) {
            total += line.split(marker).length - 1;
        }
    }
    return total;
}

/** Mask quoted string contents so marker names held as data do not match. */
function maskStringLiterals({ text }: { text: string }): string {
    return text.replace(STRING_LITERAL, '""');
}

/** True when per-line marker scanning applies to the file's extension. */
function isMarkerFile({ path }: { path: string }): boolean {
    return !NON_CODE_EXTENSIONS.some((extension) => path.endsWith(extension));
}

/** The marker classes one added line matches, in fixed kind order. */
function markersFor({
    text,
    isTest,
}: {
    text: string;
    isTest: boolean;
}): CircumventionKind[] {
    const kinds: CircumventionKind[] = [];
    if (DISABLED_RULE_PATTERNS.some((pattern) => pattern.test(text))) {
        kinds.push("disabled-rule");
    }
    if (isTest && SKIP_FOCUS_PATTERNS.some((pattern) => pattern.test(text))) {
        kinds.push("skip-or-focus");
    }
    if (WHY_NOTE_PATTERN.test(text)) {
        kinds.push("why-note");
    }
    if (ENVIRONMENT_MARKERS.some((marker) => text.includes(marker))) {
        kinds.push("environment-detection");
    }
    return kinds;
}

/** Record the per-line candidates for one added source line. */
function recordAddedLine({
    file,
    path,
    line,
    text,
}: {
    file: FileScan;
    path: string;
    line: number;
    text: string;
}): void {
    if (!isMarkerFile({ path })) {
        return;
    }
    const masked = maskStringLiterals({ text });
    for (const kind of markersFor({
        text: masked,
        isTest: isTestFile({ path }),
    })) {
        file.markers.push({ kind, file: path, line, detail: text.trim() });
    }
}

/** Push the whole-file candidates and per-line markers for one file. */
function finalizeFile({
    file,
    candidates,
}: {
    file: FileScan;
    candidates: CircumventionCandidate[];
}): void {
    const path = file.newPath ?? file.oldPath;
    if (path === null) {
        return;
    }
    const whole: CircumventionCandidate[] = [];
    const isTest = isTestFile({ path });
    if (file.newPath === null && isTest) {
        whole.push({
            kind: "deleted-test-file",
            file: path,
            line: 0,
            detail: "deleted test file",
        });
    }
    if (isTest) {
        const removed = countAssertions({ lines: file.removed });
        const added = countAssertions({ lines: file.added });
        if (removed > added) {
            whole.push({
                kind: "net-removed-assertions",
                file: path,
                line: 0,
                detail: `net -${removed - added} assertions (removed ${removed}, added ${added})`,
            });
        }
    }
    if (
        isGateConfig({ path }) &&
        (file.added.length > 0 || file.removed.length > 0)
    ) {
        whole.push({
            kind: "gate-config-changed",
            file: path,
            line: 0,
            detail: `${path} (+${file.added.length}/-${file.removed.length} lines)`,
        });
    }
    candidates.push(...whole, ...file.markers);
}

/** The new-file path a file scan's diff belongs to, when any header named it. */
function scanPath({ file }: { file: FileScan }): string | null {
    return file.newPath ?? file.oldPath;
}

/** The one-pass diff parser state. */
interface DiffParser {
    file: FileScan;
    inHunk: boolean;
    newLine: number;
    path: string | null;
    candidates: CircumventionCandidate[];
}

/**
 * Finish the current diff section and return the parser state for the next one.
 * The input parser state is left untouched.
 *
 * @param input The current parser state.
 * @param input.parser The parser state whose current file is finalised.
 * @returns The next parser state with a fresh file and hunk mode cleared.
 */
export function beginFile({ parser }: { parser: DiffParser }): DiffParser {
    const candidates = [...parser.candidates];
    finalizeFile({ file: parser.file, candidates });
    return { ...parser, file: emptyFile(), inHunk: false, candidates };
}

/** Enter a hunk for the current file, or leave hunk mode on a bad header. */
function beginHunk({
    parser,
    line,
}: {
    parser: DiffParser;
    line: string;
}): DiffParser {
    const match = HUNK_HEADER.exec(line);
    const path = scanPath({ file: parser.file });
    if (match === null || path === null) {
        return { ...parser, inHunk: false };
    }
    return {
        ...parser,
        path,
        newLine: Number(match[1]),
        inHunk: true,
    };
}

/**
 * Consume one hunk line when the parser is inside a hunk; returns null when
 * the line ends the hunk and must be read as a header or section line.
 */
function consumeHunkLine({
    parser,
    line,
}: {
    parser: DiffParser;
    line: string;
}): DiffParser | null {
    const text = line.slice(1);
    if (line.startsWith("+")) {
        parser.file.added.push(text);
        recordAddedLine({
            file: parser.file,
            path: parser.path!,
            line: parser.newLine,
            text,
        });
        return { ...parser, newLine: parser.newLine + 1 };
    }
    if (line.startsWith("-")) {
        parser.file.removed.push(text);
        return parser;
    }
    if (line.startsWith(" ")) {
        return { ...parser, newLine: parser.newLine + 1 };
    }
    if (line.startsWith("\\")) {
        return parser;
    }
    return null;
}

/** Dispatch one diff text line to the section, hunk or header state. */
function readDiffLine({
    parser,
    line,
}: {
    parser: DiffParser;
    line: string;
}): DiffParser {
    if (line.startsWith("diff --git ")) {
        return beginFile({ parser });
    }
    if (line.startsWith("@@ ")) {
        return beginHunk({ parser, line });
    }
    let current = parser;
    if (current.inHunk) {
        const consumed = consumeHunkLine({ parser: current, line });
        if (consumed !== null) {
            return consumed;
        }
        current = { ...current, inHunk: false };
    }
    if (line.startsWith("--- ")) {
        return {
            ...current,
            file: { ...current.file, oldPath: diffPath({ line }) },
        };
    }
    if (line.startsWith("+++ ")) {
        return {
            ...current,
            file: { ...current.file, newPath: diffPath({ line }) },
        };
    }
    return current;
}

/**
 * Analyse a unified diff (zero context) for mechanical circumvention
 * candidates, keeping diff order: per file, whole-file candidates then marker
 * lines in hunk order.
 *
 * @param input The captured diff text.
 * @param input.text The unified diff stdout.
 * @returns Candidates in diff order; empty when nothing matched.
 */
export function analyseDiff({
    text,
}: {
    text: string;
}): CircumventionCandidate[] {
    let parser: DiffParser = {
        file: emptyFile(),
        inHunk: false,
        newLine: 0,
        path: null,
        candidates: [],
    };
    for (const line of text.split(/\r?\n/u)) {
        parser = readDiffLine({ parser, line });
    }
    finalizeFile({ file: parser.file, candidates: parser.candidates });
    return parser.candidates;
}

/**
 * Scan the effort diff `base...head` for mechanical circumvention
 * candidates. Candidate evidence only; the reviewer confirms or explains
 * each one.
 *
 * @param input The checkout, range and command runner.
 * @param input.repoRoot The checkout to diff in.
 * @param input.base The resolved base commit SHA.
 * @param input.head The resolved head commit SHA.
 * @param input.runner The command runner.
 * @returns Candidates in diff order.
 * @throws When git diff fails.
 */
export async function scanCircumventions({
    repoRoot,
    base,
    head,
    runner,
}: {
    repoRoot: string;
    base: string;
    head: string;
    runner: BaseTreeRunner;
}): Promise<CircumventionCandidate[]> {
    const range = `${base}...${head}`;
    const result = await runGit({
        repoRoot,
        args: [
            "diff",
            "--unified=0",
            "--no-color",
            "--no-ext-diff",
            "--no-renames",
            range,
        ],
        runner,
        what: `diff ${range}`,
    });
    return analyseDiff({ text: result.stdout });
}
