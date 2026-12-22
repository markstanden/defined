// runtime/core/circumvention-scan.mts — mechanical circumvention candidates
// from an effort's diff, for the reflection report's Circumventions section.
//
// Pure diff analysis over an injected git runner: no spawn, no filesystem.
// These are candidates the reviewer/agent must triage, never verdicts; a diff
// cannot show retry-until-green or a check that never ran, so the report says
// so beside the list.
//
// Rename detection is git's default: a pure rename, or a rename with small
// edits, yields rename headers and no candidates. Ceiling: a test rewritten
// past git's 50% similarity threshold is still shown as delete + add and
// still reports.

import { runGit, type BaseTreeRunner } from "../core/base-tree-git.mts";
import {
    isMarkerSourceFile,
    scanSuppressionLine,
} from "../core/suppression-grammar.mts";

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

/** One per-line marker stamped with the hunk it came from. */
export interface HunkMarker extends CircumventionCandidate {
    /** 1-based hunk number within the parsed diff. */
    hunk: number;
}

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

const DEFINED_CONFIG = ".defined.json";

const GATE_CONFIG_FILES = new Set([
    DEFINED_CONFIG,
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

/** One file's diff evidence accumulated while parsing. */
export interface FileScan {
    /** Repo-relative path from the `---` header, or null for /dev/null. */
    oldPath: string | null;
    /** Repo-relative path from the `+++` header, or null for /dev/null. */
    newPath: string | null;
    /** Added line contents with the leading `+` stripped. */
    added: string[];
    /** Removed line contents with the leading `-` stripped. */
    removed: string[];
    /** Per-line candidates recorded from added source lines. */
    markers: HunkMarker[];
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

/** The final path segment of a repo-relative path. */
function fileName({ path }: { path: string }): string {
    return path.slice(path.lastIndexOf("/") + 1);
}

/** True when the path is a gate-owned configuration file. */
function isGateConfig({ path }: { path: string }): boolean {
    const base = fileName({ path });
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

/** The marker classes one added line matches, in fixed kind order. */
function markersFor({
    text,
    isTest,
}: {
    text: string;
    isTest: boolean;
}): CircumventionKind[] {
    const kinds: CircumventionKind[] = [];
    for (const match of scanSuppressionLine({
        text,
        line: 0,
        surface: "reflect",
    })) {
        if (match.kind === "skip-or-focus" && !isTest) {
            continue;
        }
        if (!kinds.includes(match.kind)) {
            kinds.push(match.kind);
        }
    }
    if (WHY_NOTE_PATTERN.test(text)) {
        kinds.push("why-note");
    }
    if (ENVIRONMENT_MARKERS.some((marker) => text.includes(marker))) {
        kinds.push("environment-detection");
    }
    return kinds;
}

/** The per-line candidates for one added source line. */
function addedLineCandidates({
    path,
    line,
    text,
    hunk,
}: {
    path: string;
    line: number;
    text: string;
    hunk: number;
}): HunkMarker[] {
    if (!isMarkerSourceFile({ file: path })) {
        return [];
    }
    const masked = maskStringLiterals({ text });
    return markersFor({
        text: masked,
        isTest: isTestFile({ path }),
    }).map((kind) => ({
        kind,
        file: path,
        line,
        detail: text.trim(),
        hunk,
    }));
}

/** Hunks whose why-note covers a set/restore pair of env markers. */
function suppressedEnvHunks({
    markers,
}: {
    markers: readonly HunkMarker[];
}): Set<number> {
    const byHunk = new Map<number, HunkMarker[]>();
    for (const marker of markers) {
        const group = byHunk.get(marker.hunk) ?? [];
        group.push(marker);
        byHunk.set(marker.hunk, group);
    }
    const suppressed = new Set<number>();
    for (const [hunk, group] of byHunk) {
        const hasWhyNote = group.some(({ kind }) => kind === "why-note");
        const envCount = group.filter(
            ({ kind }) => kind === "environment-detection",
        ).length;
        if (hasWhyNote && envCount >= 2) {
            suppressed.add(hunk);
        }
    }
    return suppressed;
}

/** Per-line candidates for one file, dropping covered env markers. */
function fileMarkers({ file }: { file: FileScan }): CircumventionCandidate[] {
    const suppressed = suppressedEnvHunks({ markers: file.markers });
    const kept: CircumventionCandidate[] = [];
    for (const marker of file.markers) {
        if (
            marker.kind === "environment-detection" &&
            suppressed.has(marker.hunk)
        ) {
            continue;
        }
        kept.push({
            kind: marker.kind,
            file: marker.file,
            line: marker.line,
            detail: marker.detail,
        });
    }
    return kept;
}

/** The candidate for a test file deleted or renamed out of the test suite. */
function deletedTestCandidate({
    file,
    oldIsTest,
    newIsTest,
    renamed,
}: {
    file: FileScan;
    oldIsTest: boolean;
    newIsTest: boolean;
    renamed: boolean;
}): CircumventionCandidate | null {
    if (!oldIsTest || newIsTest) {
        return null;
    }
    return {
        kind: "deleted-test-file",
        file: file.oldPath!,
        line: 0,
        detail: renamed
            ? `renamed test file to ${file.newPath}`
            : "deleted test file",
    };
}

/** The candidate when a test file loses more assertions than it gains. */
function netRemovedCandidate({
    file,
    path,
    judgedAsTest,
}: {
    file: FileScan;
    path: string;
    judgedAsTest: boolean;
}): CircumventionCandidate | null {
    if (!judgedAsTest) {
        return null;
    }
    const removed = countAssertions({ lines: file.removed });
    const added = countAssertions({ lines: file.added });
    if (removed <= added) {
        return null;
    }
    return {
        kind: "net-removed-assertions",
        file: path,
        line: 0,
        detail: `net -${removed - added} assertions (removed ${removed}, added ${added})`,
    };
}

/** The candidate when a gate config changes or is renamed. */
function gateConfigCandidate({
    file,
    path,
    renamed,
}: {
    file: FileScan;
    path: string;
    renamed: boolean;
}): CircumventionCandidate | null {
    const moved =
        renamed &&
        (isGateConfig({ path: file.oldPath! }) ||
            isGateConfig({ path: file.newPath! }));
    if (moved) {
        return {
            kind: "gate-config-changed",
            file: path,
            line: 0,
            detail: `${file.oldPath} -> ${file.newPath} (renamed)`,
        };
    }
    const changed =
        isGateConfig({ path }) &&
        (file.added.length > 0 || file.removed.length > 0);
    if (!changed) {
        return null;
    }
    return {
        kind: "gate-config-changed",
        file: path,
        line: 0,
        detail: `${path} (+${file.added.length}/-${file.removed.length} lines)`,
    };
}

/** The whole-file candidates and per-line markers for one file. */
function finalizeFile({ file }: { file: FileScan }): CircumventionCandidate[] {
    const path = file.newPath ?? file.oldPath;
    if (path === null) {
        return [];
    }
    const oldIsTest =
        file.oldPath !== null && isTestFile({ path: file.oldPath });
    const newIsTest =
        file.newPath !== null && isTestFile({ path: file.newPath });
    const renamed =
        file.oldPath !== null &&
        file.newPath !== null &&
        file.oldPath !== file.newPath;
    const judgedAsTest = newIsTest || (file.newPath === null && oldIsTest);
    const whole = [
        deletedTestCandidate({ file, oldIsTest, newIsTest, renamed }),
        netRemovedCandidate({ file, path, judgedAsTest }),
        gateConfigCandidate({ file, path, renamed }),
    ].filter(
        (candidate): candidate is CircumventionCandidate => candidate !== null,
    );
    return [...whole, ...fileMarkers({ file })];
}

/** The new-file path a file scan's diff belongs to, when any header named it. */
function scanPath({ file }: { file: FileScan }): string | null {
    return file.newPath ?? file.oldPath;
}

/** The one-pass diff parser state. */
export interface DiffParser {
    /** The current file's scan state. */
    file: FileScan;
    /** True while consuming lines of the current hunk. */
    inHunk: boolean;
    /** 1-based new-file line number of the next hunk line. */
    newLine: number;
    /** 1-based hunk number; markers are stamped with it. */
    hunk: number;
    /** Current hunk's file path, or null before a valid hunk header. */
    path: string | null;
    /** Candidates finalised from earlier files. */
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
    const finalized = finalizeFile({ file: parser.file });
    return {
        ...parser,
        file: emptyFile(),
        inHunk: false,
        candidates: [...parser.candidates, ...finalized],
    };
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
        hunk: parser.hunk + 1,
        inHunk: true,
    };
}

/**
 * Consume one hunk line when the parser is inside a hunk; returns null when
 * the line ends the hunk and must be read as a header or section line.
 *
 * @param input The current parser state and diff line.
 * @param input.parser The parser state to advance.
 * @param input.line The raw diff line inside a hunk.
 * @returns The next parser state, or null when the line ends the hunk.
 */
export function consumeHunkLine({
    parser,
    line,
}: {
    parser: DiffParser;
    line: string;
}): DiffParser | null {
    const text = line.slice(1);
    if (line.startsWith("+")) {
        const markers = addedLineCandidates({
            path: parser.path!,
            line: parser.newLine,
            text,
            hunk: parser.hunk,
        });
        return {
            ...parser,
            file: {
                ...parser.file,
                added: [...parser.file.added, text],
                markers: [...parser.file.markers, ...markers],
            },
            newLine: parser.newLine + 1,
        };
    }
    if (line.startsWith("-")) {
        return {
            ...parser,
            file: {
                ...parser.file,
                removed: [...parser.file.removed, text],
            },
        };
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
    if (line.startsWith("rename from ")) {
        return {
            ...current,
            file: {
                ...current.file,
                oldPath: line.slice("rename from ".length),
            },
        };
    }
    if (line.startsWith("rename to ")) {
        return {
            ...current,
            file: {
                ...current.file,
                newPath: line.slice("rename to ".length),
            },
        };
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

/** True when the value is a JSON object rather than an array or scalar. */
function isJsonObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Structural equality of two JSON arrays. */
function jsonArraysEqual(
    left: readonly unknown[],
    right: readonly unknown[],
): boolean {
    return (
        left.length === right.length &&
        left.every((element, index) =>
            jsonEqual({ left: element, right: right[index] }),
        )
    );
}

/** Structural equality of two JSON objects. */
function jsonObjectsEqual(
    left: Record<string, unknown>,
    right: Record<string, unknown>,
): boolean {
    const leftKeys = Object.keys(left);
    return (
        leftKeys.length === Object.keys(right).length &&
        leftKeys.every(
            (key) =>
                Object.prototype.hasOwnProperty.call(right, key) &&
                jsonEqual({ left: left[key], right: right[key] }),
        )
    );
}

/** Structural equality over parsed JSON values. */
function jsonEqual({
    left,
    right,
}: {
    left: unknown;
    right: unknown;
}): boolean {
    if (Array.isArray(left) && Array.isArray(right)) {
        return jsonArraysEqual(left, right);
    }
    if (isJsonObject(left) && isJsonObject(right)) {
        return jsonObjectsEqual(left, right);
    }
    return left === right;
}

/** True when `after` removes elements from `before` as a multiset subset. */
function arrayRemovesOnly({
    before,
    after,
}: {
    before: readonly unknown[];
    after: readonly unknown[];
}): boolean {
    const remaining = [...before];
    for (const element of after) {
        const index = remaining.findIndex((candidate) =>
            jsonEqual({ left: candidate, right: element }),
        );
        if (index === -1) {
            return false;
        }
        remaining.splice(index, 1);
    }
    return true;
}

/** Config keys whose whole removal can only tighten the gate. */
const TIGHTENING_REMOVAL_KEYS = new Set([
    "coverage.node.exclude",
    "coverage.dotnet.exclude",
    "eslint.disable",
    "dotnet.disable",
    "typecheck.disable",
    "legacyCodebase",
    "legacyCodebase.purpose",
]);

/** Config array paths whose element removal can only tighten the gate. */
const TIGHTENING_REMOVAL_ARRAYS = new Set([
    "coverage.node.exclude",
    "coverage.dotnet.exclude",
    "legacyCodebase.migrations",
]);

/** True for the `purity.effects.allow` adapter map itself. */
function isAdapterAllowMap({ path }: { path: readonly string[] }): boolean {
    return (
        path.length === 3 &&
        path[0] === "purity" &&
        path[1] === "effects" &&
        path[2] === "allow"
    );
}

/** True for one adapter's allowed-effect list under `purity.effects.allow`. */
function isAdapterAllowEntry({ path }: { path: readonly string[] }): boolean {
    return (
        path.length === 4 &&
        path[0] === "purity" &&
        path[1] === "effects" &&
        path[2] === "allow"
    );
}

/** Whether two JSON arrays differ only by a tightening removal at `path`. */
function isTighteningArrayRemoval({
    before,
    after,
    path,
}: {
    before: readonly unknown[];
    after: readonly unknown[];
    path: readonly string[];
}): boolean {
    const key = path.join(".");
    const tightening =
        TIGHTENING_REMOVAL_ARRAYS.has(key) || isAdapterAllowEntry({ path });
    return tightening && arrayRemovesOnly({ before, after });
}

/** Whether removing `key` at `path` can only tighten the config. */
function isSafeKeyRemoval({
    key,
    path,
}: {
    key: string;
    path: readonly string[];
}): boolean {
    return (
        TIGHTENING_REMOVAL_KEYS.has([...path, key].join(".")) ||
        isAdapterAllowMap({ path })
    );
}

/** Whether two objects differ only by equal values and tightening removals. */
function isTighteningObjectRemoval({
    before,
    after,
    path,
}: {
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    path: readonly string[];
}): boolean {
    const retained = Object.keys(after).every(
        (key) =>
            Object.prototype.hasOwnProperty.call(before, key) &&
            isTighteningRemovalAt({
                before: before[key],
                after: after[key],
                path: [...path, key],
            }),
    );
    if (!retained) {
        return false;
    }
    return Object.keys(before).every(
        (key) =>
            Object.prototype.hasOwnProperty.call(after, key) ||
            isSafeKeyRemoval({ key, path }),
    );
}

/** Whether `after` differs from `before` only by tightening removals at `path`. */
function isTighteningRemovalAt({
    before,
    after,
    path,
}: {
    before: unknown;
    after: unknown;
    path: readonly string[];
}): boolean {
    if (jsonEqual({ left: before, right: after })) {
        return true;
    }
    if (Array.isArray(before) && Array.isArray(after)) {
        return isTighteningArrayRemoval({ before, after, path });
    }
    if (isJsonObject(before) && isJsonObject(after)) {
        return isTighteningObjectRemoval({ before, after, path });
    }
    return false;
}

/**
 * Whether a `.defined.json` change only removes tightening entries (coverage
 * exclusions, legacy migrations, adapter allow-list entries, disable flags) or
 * equals the base. Removing any other key or array entry — a check, seed token,
 * workspace, minimum metric or pure-module selector — can weaken the gate and
 * is not tightening.
 *
 * @param input The parsed JSON values before and after the change.
 * @param input.before The value at the base commit.
 * @param input.after The value at the head commit.
 * @returns True when every difference is equal or a tightening removal.
 */
export function isTighteningConfigRemoval({
    before,
    after,
}: {
    before: unknown;
    after: unknown;
}): boolean {
    return isTighteningRemovalAt({ before, after, path: [] });
}

/**
 * Analyse a unified diff (zero context) for mechanical circumvention
 * candidates, keeping diff order: per file, whole-file candidates then marker
 * lines in hunk order. A hunk whose added lines carry a why-note and at least
 * two environment-detection markers drops those env markers.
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
        hunk: 0,
        path: null,
        candidates: [],
    };
    for (const line of text.split(/\r?\n/u)) {
        parser = readDiffLine({ parser, line });
    }
    return [...parser.candidates, ...finalizeFile({ file: parser.file })];
}

type ParsedJsonBlob =
    { readonly ok: true; readonly value: unknown } | { readonly ok: false };

/** Read and parse a commit's blob, refusing absent or unparseable content. */
async function readJsonBlob({
    repoRoot,
    commit,
    path,
    runner,
}: {
    repoRoot: string;
    commit: string;
    path: string;
    runner: BaseTreeRunner;
}): Promise<ParsedJsonBlob> {
    const result = await runner({
        cmd: "git",
        args: ["show", `${commit}:${path}`],
        cwd: repoRoot,
    });
    if (result.status !== 0) {
        return { ok: false };
    }
    try {
        return { ok: true, value: JSON.parse(result.stdout) };
    } catch {
        return { ok: false };
    }
}

/** Resolve the merge base commit the three-dot effort diff compares against. */
async function resolveMergeBase({
    repoRoot,
    base,
    head,
    runner,
}: {
    repoRoot: string;
    base: string;
    head: string;
    runner: BaseTreeRunner;
}): Promise<string> {
    const result = await runGit({
        repoRoot,
        args: ["merge-base", base, head],
        runner,
        what: `merge-base ${base} ${head}`,
    });
    const mergeBase = result.stdout.trim();
    if (mergeBase === "") {
        throw new Error(`git merge-base ${base} ${head} returned no commit`);
    }
    return mergeBase;
}

/** True when a `.defined.json` change only makes tightening removals. */
async function isTighteningDefinedConfig({
    repoRoot,
    base,
    head,
    path,
    runner,
}: {
    repoRoot: string;
    base: string;
    head: string;
    path: string;
    runner: BaseTreeRunner;
}): Promise<boolean> {
    const before = await readJsonBlob({ repoRoot, commit: base, path, runner });
    if (!before.ok) {
        return false;
    }
    const after = await readJsonBlob({ repoRoot, commit: head, path, runner });
    if (!after.ok) {
        return false;
    }
    return isTighteningConfigRemoval({
        before: before.value,
        after: after.value,
    });
}

/**
 * Scan the effort diff `base...head` for mechanical circumvention
 * candidates. Candidate evidence only; the reviewer confirms or explains
 * each one. Rename detection stays on (a test file or gate config renamed
 * out of its category still reports); a `.defined.json` change that only
 * removes tightening entries is suppressed.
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
        args: ["diff", "--unified=0", "--no-color", "--no-ext-diff", range],
        runner,
        what: `diff ${range}`,
    });
    const candidates = analyseDiff({ text: result.stdout });
    const verdicts = new Map<string, boolean>();
    let comparisonBase: string | undefined;
    const kept: CircumventionCandidate[] = [];
    for (const candidate of candidates) {
        if (
            candidate.kind === "gate-config-changed" &&
            fileName({ path: candidate.file }) === DEFINED_CONFIG
        ) {
            let tightening = verdicts.get(candidate.file);
            if (tightening === undefined) {
                comparisonBase ??= await resolveMergeBase({
                    repoRoot,
                    base,
                    head,
                    runner,
                });
                tightening = await isTighteningDefinedConfig({
                    repoRoot,
                    base: comparisonBase,
                    head,
                    path: candidate.file,
                    runner,
                });
                verdicts.set(candidate.file, tightening);
            }
            if (tightening) {
                continue;
            }
        }
        kept.push(candidate);
    }
    return kept;
}
