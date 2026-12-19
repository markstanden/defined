// core/test-review/dotnet-discovery.mts — .NET test-project discovery parity.
//
// The Node half of the rule (core/test-review/discovery.mts) proves that a
// declared suite command reaches every tracked test file. .NET has the same
// failure mode one level up: a tracked test project that `dotnet test` never
// runs looks covered and is not. The project file is the claim (.NET SDK,
// xUnit, NUnit or MSTest); the `coverage.dotnet.command` targets are the
// evidence.
//
// Only readable targets are judged: a project path, a solution that names
// projects, a directory, or no target when the repo root holds exactly one
// solution or project. An opaque command, a shell expansion, an unread
// solution or an ambiguous root is unproven, never clean.
//
// A deliberately excluded project records a note in the project file:
//
//   <!-- Why use dotnet-test-discovery-parity here: the integration suite runs
//        in its own pipeline job. -->

import { commandWords } from "./discovery.mts";
import { isVacuous, readNote, resolveRule } from "./suppression.mts";

/** The rule id this module emits. */
export const DOTNET_DISCOVERY_RULE = "dotnet-test-discovery-parity";

/** A tracked .NET project file. */
const PROJECT_RE = /\.csproj$/u;

/** A tracked .NET solution file, either spelling. */
const SOLUTION_RE = /\.(?:sln|slnx)$/u;

/** A token carrying shell expansion the reader cannot resolve. */
const EXPANSION_RE = /[$`{}~]/u;

/** A package reference or SDK claim that makes a project a test project. */
const TEST_MARKERS = [
    "microsoft.net.test.sdk",
    "xunit",
    "nunit",
    "mstest.testframework",
    "mstest.testadapter",
    "microsoft.testing.platform",
];

/** The opt-in property the .NET SDK test template sets. */
const IS_TEST_PROJECT_RE = /<IsTestProject>\s*true\s*<\/IsTestProject>/iu;

/** One discovery finding. */
export interface DotnetDiscoveryFinding {
    /** The rule id. */
    readonly rule: typeof DOTNET_DISCOVERY_RULE;
    /** Repo-relative project file, solution or declaring config. */
    readonly file: string;
    /** 1-based line of the finding. */
    readonly line: number;
    /** What is unreached, or which target is unreadable. */
    readonly message: string;
}

/** What the pure detector reads. */
export interface DotnetDiscoveryInput {
    /** Every tracked path: the git inventory, never the scoped selection. */
    readonly trackedFiles: readonly string[];
    /** The declared .NET coverage command. */
    readonly command: string;
    /** Project and solution contents, keyed by repo-relative path. */
    readonly fileContents: ReadonlyMap<string, string>;
    /** Declared suite allowlist; omitted means every tracked test project. */
    readonly testProjects?: readonly string[];
}

/** What discovery proved, and why it could not when it could not. */
export interface DotnetDiscoveryReport {
    /** Findings, in inventory order then target order. */
    readonly findings: DotnetDiscoveryFinding[];
    /** Null when the inventory was compared; otherwise the reason it was not. */
    readonly unproven: string | null;
    /** Tracked test projects omitted by `dotnet.testProjects`, when any. */
    readonly omitted?: string[];
}

/** True when `file` is a tracked .NET project file by name. */
export function isProjectFile(file: string): boolean {
    return PROJECT_RE.test(file);
}

/** True when `file` is a tracked .NET solution by name. */
export function isSolutionFile(file: string): boolean {
    return SOLUTION_RE.test(file);
}

/** A path with Windows separators and a leading `./` normalised away. */
function normalisePath(path: string): string {
    return path.replace(/\\/gu, "/").replace(/^\.\//u, "");
}

/** The directory part of a repo-relative path (`""` for a root file). */
function parentOf(path: string): string {
    const index = path.lastIndexOf("/");
    return index === -1 ? "" : path.slice(0, index);
}

/** Join path segments, collapsing `.` and `..`, for a solution-relative path. */
function joinSegments(dir: string, path: string): string {
    const out: string[] = [];
    for (const part of [...dir.split("/"), ...path.split("/")]) {
        if (part === "" || part === ".") {
            continue;
        }
        if (part === "..") {
            out.pop();
            continue;
        }
        out.push(part);
    }
    return out.join("/");
}

/** Join a solution-relative path onto the solution's directory. */
function relativeToFile(solution: string, path: string): string {
    return joinSegments(parentOf(solution), normalisePath(path));
}

/** True when the project content declares a test SDK or framework. */
export function isTestProject(content: string): boolean {
    const lower = content.toLowerCase();
    return (
        IS_TEST_PROJECT_RE.test(content) ||
        TEST_MARKERS.some((marker) => lower.includes(marker))
    );
}

/** A why-note in a project file, or null. XML comment markers are stripped. */
function projectNote(content: string): string | null {
    for (const line of content.split("\n")) {
        const stripped = line
            .replace(/^\s*<!--/u, "")
            .replace(/-->\s*$/u, "")
            .trim();
        const note = readNote(stripped);
        if (note === null || resolveRule(note.rule) !== DOTNET_DISCOVERY_RULE) {
            continue;
        }
        return isVacuous(note.reason) ? null : note.reason;
    }
    return null;
}

/** The project paths a solution file names. */
function solutionProjects(solution: string, content: string): string[] {
    const paths: string[] = [];
    const sln = /^Project\([^)]*\)\s*=\s*"[^"]*",\s*"([^"]+)"/gmu;
    for (const match of content.matchAll(sln)) {
        paths.push(relativeToFile(solution, match[1] as string));
    }
    const slnx = /<Project\b[^>]*\bPath="([^"]+)"/gu;
    for (const match of content.matchAll(slnx)) {
        paths.push(relativeToFile(solution, match[1] as string));
    }
    return paths.filter(isProjectFile);
}

/** True when any tracked file sits under the directory target. */
function isDirectoryTarget(
    target: string,
    trackedFiles: readonly string[],
): boolean {
    return trackedFiles.some((file) =>
        file.startsWith(directoryPrefix(target)),
    );
}

/** The prefix a directory target adds to a repo-relative path. */
function directoryPrefix(target: string): string {
    return target === "." || target === "" ? "" : `${target}/`;
}

/** The projects a directory target reaches. */
function directoryProjects(
    target: string,
    trackedFiles: readonly string[],
): Set<string> {
    const prefix = directoryPrefix(target);
    return new Set(
        trackedFiles.filter(
            (file) => isProjectFile(file) && file.startsWith(prefix),
        ),
    );
}

/** The projects a solution target reaches, or the reason it cannot be read. */
function solutionTargetProjects({
    path,
    fileContents,
}: {
    path: string;
    fileContents: ReadonlyMap<string, string>;
}): Set<string> | string {
    const content = fileContents.get(path);
    if (content === undefined) {
        return `solution "${path}" was not read; .NET test discovery is unproven`;
    }
    const projects = solutionProjects(path, content);
    if (projects.length === 0) {
        return `solution "${path}" names no tracked project; .NET test discovery is unproven`;
    }
    return new Set(projects);
}

/** The tracked project files a target reaches, or the reason it cannot be read. */
function targetProjects({
    target,
    trackedFiles,
    fileContents,
}: {
    target: string;
    trackedFiles: readonly string[];
    fileContents: ReadonlyMap<string, string>;
}): Set<string> | string {
    const path = normalisePath(target);
    if (isProjectFile(path)) {
        return new Set(trackedFiles.includes(path) ? [path] : []);
    }
    if (isSolutionFile(path)) {
        return solutionTargetProjects({ path, fileContents });
    }
    if (isDirectoryTarget(path, trackedFiles)) {
        return directoryProjects(path, trackedFiles);
    }
    return new Set();
}

/** `dotnet test` options that consume the following word, so it is not a target. */
const VALUE_FLAGS = new Set([
    "-c",
    "--configuration",
    "-f",
    "--framework",
    "-r",
    "--runtime",
    "-o",
    "--output",
    "-l",
    "--logger",
    "-a",
    "--test-adapter-path",
    "--filter",
    "--collect",
    "--results-directory",
    "--settings",
    "--arch",
    "--os",
    "--diag",
    "--blame-hang-timeout",
    "--blame-hang-dump-type",
    "--maxcpucount",
    "--verbosity",
]);

/** The MTP options that name the test target instead of taking a positional path. */
const TARGET_FLAGS = new Set(["--project", "--solution"]);

const TARGET_EXPANSION_REASON =
    "coverage.dotnet.command target uses shell expansion; .NET test discovery is unproven";

/** The position of a readable `dotnet test` pair, or -1. */
function dotnetTestPosition(words: readonly string[]): number {
    return words.findIndex(
        (word, position) =>
            (word === "dotnet" || word.endsWith("/dotnet")) &&
            words[position + 1] === "test",
    );
}

/** The first target word after `start`, skipping flags and their values. */
function targetWord(
    words: readonly string[],
    start: number,
): { word?: string } | { unproven: string } {
    for (let position = start; position < words.length; position++) {
        const word = words[position] as string;
        if (word === "--") {
            return {};
        }
        if (word.startsWith("-")) {
            if (VALUE_FLAGS.has(word)) {
                position += 1;
            }
            continue;
        }
        if (EXPANSION_RE.test(word)) {
            return { unproven: TARGET_EXPANSION_REASON };
        }
        return { word };
    }
    return {};
}

function optionValue(
    flag: string,
    value: string | undefined,
): { target?: string; unproven: string | null } {
    if (value === undefined || value === "") {
        return {
            unproven: `coverage.dotnet.command ${flag} option needs a target; .NET test discovery is unproven`,
        };
    }
    if (EXPANSION_RE.test(value)) {
        return { unproven: TARGET_EXPANSION_REASON };
    }
    return { target: value, unproven: null };
}

/**
 * The target named by an explicit MTP `--project`/`--solution` option, in
 * either separate or `=`-attached form. The option wins over a positional
 * target; a `--` separator ends the option scan.
 */
function optionTarget(
    words: readonly string[],
    start: number,
): { target?: string; unproven: string | null } {
    for (let position = start; position < words.length; position++) {
        const word = words[position] as string;
        if (word === "--") {
            return { unproven: null };
        }
        if (TARGET_FLAGS.has(word)) {
            return optionValue(word, words[position + 1]);
        }
        const attached = /^--(project|solution)=(.*)$/u.exec(word);
        if (attached !== null) {
            return optionValue(`--${attached[1]}`, attached[2]);
        }
        if (VALUE_FLAGS.has(word)) {
            position += 1;
        }
    }
    return { unproven: null };
}

/** The target a `dotnet test` invocation names, or why there is none. */
function commandTarget(words: readonly string[]): {
    target?: string;
    unproven: string | null;
} {
    const index = dotnetTestPosition(words);
    if (index === -1) {
        return {
            unproven:
                "coverage.dotnet.command is opaque (no readable 'dotnet test'); .NET test discovery is unproven",
        };
    }
    const option = optionTarget(words, index + 2);
    if (option.unproven !== null) {
        return option;
    }
    if (option.target !== undefined) {
        return option;
    }
    const found = targetWord(words, index + 2);
    if ("unproven" in found) {
        return { unproven: found.unproven };
    }
    return found.word === undefined
        ? { unproven: null }
        : { target: found.word, unproven: null };
}

/** The root solution or project a target-less command would run, or a reason. */
function rootTargets(
    trackedFiles: readonly string[],
): { targets: Set<string> } | { unproven: string } {
    const solutions = trackedFiles.filter(
        (file) => parentOf(file) === "" && isSolutionFile(file),
    );
    if (solutions.length === 1) {
        return { targets: new Set([solutions[0] as string]) };
    }
    if (solutions.length > 1) {
        return {
            unproven:
                "coverage.dotnet.command names no target and the root holds several solutions; .NET test discovery is unproven",
        };
    }
    const projects = trackedFiles.filter(
        (file) => parentOf(file) === "" && isProjectFile(file),
    );
    if (projects.length === 1) {
        return { targets: new Set([projects[0] as string]) };
    }
    return {
        unproven:
            projects.length === 0
                ? "coverage.dotnet.command names no target and the root holds no solution or project; .NET test discovery is unproven"
                : "coverage.dotnet.command names no target and the root project is ambiguous; .NET test discovery is unproven",
    };
}

/** The tracked test projects the command reaches, or the reason it cannot. */
function reachedProjects({
    command,
    trackedFiles,
    fileContents,
}: {
    command: string;
    trackedFiles: readonly string[];
    fileContents: ReadonlyMap<string, string>;
}): { reached: Set<string>; unproven: string | null; stale: string | null } {
    const parsed = commandTarget(commandWords(command));
    if (parsed.unproven !== null) {
        return { reached: new Set(), unproven: parsed.unproven, stale: null };
    }
    if (parsed.target === undefined) {
        const root = rootTargets(trackedFiles);
        if ("unproven" in root) {
            return {
                reached: new Set(),
                unproven: root.unproven,
                stale: null,
            };
        }
        return expandSolutions({
            targets: root.targets,
            trackedFiles,
            fileContents,
        });
    }
    return expandSolutions({
        targets: new Set([parsed.target]),
        trackedFiles,
        fileContents,
    });
}

/** Resolve solution targets to their projects; project and directory as-is. */
function expandSolutions({
    targets,
    trackedFiles,
    fileContents,
}: {
    targets: Set<string>;
    trackedFiles: readonly string[];
    fileContents: ReadonlyMap<string, string>;
}): { reached: Set<string>; unproven: string | null; stale: string | null } {
    const reached = new Set<string>();
    for (const target of targets) {
        const resolved = targetProjects({ target, trackedFiles, fileContents });
        if (typeof resolved === "string") {
            return { reached, unproven: resolved, stale: null };
        }
        if (resolved.size === 0 && !isDirectoryTarget(target, trackedFiles)) {
            return { reached, unproven: null, stale: target };
        }
        for (const project of resolved) {
            reached.add(project);
        }
    }
    return { reached, unproven: null, stale: null };
}

/** Every tracked .NET test project, in inventory order. */
function trackedTestProjects({
    trackedFiles,
    fileContents,
}: {
    trackedFiles: readonly string[];
    fileContents: ReadonlyMap<string, string>;
}): string[] {
    return trackedFiles
        .filter(isProjectFile)
        .filter((file) => isTestProject(fileContents.get(file)!));
}

/** Allowlist entries that name no tracked test project. */
function allowlistFindings({
    testProjects,
    trackedTests,
}: {
    testProjects: readonly string[];
    trackedTests: readonly string[];
}): DotnetDiscoveryFinding[] {
    const tracked = new Set(trackedTests);
    return [...new Set(testProjects)]
        .filter((file) => !tracked.has(file))
        .map((file) => ({
            rule: DOTNET_DISCOVERY_RULE,
            file: ".defined.json",
            line: 1,
            message: `dotnet.testProjects entry "${file}" names no tracked test project`,
        }));
}

/** Unreached test projects that carry no why-note. */
function orphanFindings({
    projects,
    fileContents,
    reached,
}: {
    projects: readonly string[];
    fileContents: ReadonlyMap<string, string>;
    reached: ReadonlySet<string>;
}): DotnetDiscoveryFinding[] {
    return projects
        .filter((file) => !reached.has(file))
        .filter((file) => projectNote(fileContents.get(file)!) === null)
        .map((file) => ({
            rule: DOTNET_DISCOVERY_RULE,
            file,
            line: 1,
            message: `dotnet test project "${file}" is not reached by coverage.dotnet.command — run it in the declared suite, or record "Why use dotnet-test-discovery-parity here:" in the project file`,
        }));
}

/**
 * Compare the declared `dotnet test` targets with the tracked test projects.
 *
 * @param input The tracked files, the coverage command and the read contents.
 * @returns Findings for an unreached test project or a target naming nothing,
 *   plus the unproven reason when the command cannot be read.
 */
export function reviewDotnetDiscovery(
    input: DotnetDiscoveryInput,
): DotnetDiscoveryReport {
    const unread = input.trackedFiles.find(
        (file) => isProjectFile(file) && !input.fileContents.has(file),
    );
    if (unread !== undefined) {
        return {
            findings: [],
            unproven: `project "${unread}" was not read; .NET test discovery is unproven`,
        };
    }
    const resolved = reachedProjects(input);
    if (resolved.unproven !== null) {
        return { findings: [], unproven: resolved.unproven };
    }
    if ("stale" in resolved && resolved.stale !== null) {
        return {
            findings: [
                {
                    rule: DOTNET_DISCOVERY_RULE,
                    file: ".defined.json",
                    line: 1,
                    message: `coverage.dotnet.command target "${resolved.stale}" names no tracked .NET project, solution or directory`,
                },
            ],
            unproven: null,
        };
    }
    const trackedTests = trackedTestProjects({
        trackedFiles: input.trackedFiles,
        fileContents: input.fileContents,
    });
    const allowlist = input.testProjects;
    const allowed = allowlist === undefined ? undefined : new Set(allowlist);
    const judged =
        allowed === undefined
            ? trackedTests
            : trackedTests.filter((file) => allowed.has(file));
    const omitted =
        allowed === undefined
            ? []
            : trackedTests.filter((file) => !allowed.has(file));
    return {
        findings: [
            ...(allowlist === undefined
                ? []
                : allowlistFindings({
                      testProjects: allowlist,
                      trackedTests,
                  })),
            ...orphanFindings({
                projects: judged,
                fileContents: input.fileContents,
                reached: resolved.reached,
            }),
        ],
        unproven: null,
        ...(omitted.length === 0 ? {} : { omitted }),
    };
}
