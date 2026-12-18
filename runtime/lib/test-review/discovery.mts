// lib/test-review/discovery.mts — the discovery-parity rule.
//
// A tracked test file that no declared suite command reaches looks covered and
// is not: the runner never executes it. The suite command (or the script it
// names) is the claim; the tracked inventory is the evidence. Only literal
// selectors are read. An opaque command, a shell expansion or an unread script
// makes discovery unproven, and an unproven pass is said out loud rather than
// claimed as clean.
//
// The legitimate exception is a deliberately separate suite, recorded with a
// file-level why-note in the test file's top comment block:
//
//   // Why use test-discovery-parity here: the integration suite runs in its
//   // own pipeline job.

import { globMatcher, isGlob } from "../../core/glob.mts";
import { isVacuous, readNote, resolveRule } from "./suppression.mts";

/** The rule id this module emits. */
export const DISCOVERY_RULE = "test-discovery-parity";

/** A tracked Node/TypeScript test file, by its conventional file name. */
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;

/** A selector that names a test path or a test directory. */
const TEST_SELECTOR_RE =
    /(?:^|\/)(?:__tests__|tests?)(?:\/|$)|\.(?:test|spec)\./u;

/** A token carrying shell expansion or brace syntax the matcher cannot read. */
const SHELL_EXPANSION_RE = /[$`{}~]/u;

/** A tracked file that a suite command could read as its script. */
const SCRIPT_FILE_RE = /\.(?:sh|bash|[cm]?[jt]s)$/u;

/** One shell word: single-quoted, double-quoted or bare. */
const TOKEN_RE = /'([^']*)'|"([^"]*)"|(\S+)/gu;

/** One command that claims to run the test suite. */
export interface SuiteCommand {
    /** The command text as declared. */
    readonly command: string;
    /** Package directory the command runs in; absent or `""` is the root. */
    readonly dir?: string;
    /** Where the command is declared, for a stale-selector diagnostic. */
    readonly source: string;
}

/** One discovery-parity finding. */
export interface DiscoveryFinding {
    /** The rule id; always `test-discovery-parity`. */
    readonly rule: typeof DISCOVERY_RULE;
    /** Repo-relative test file, or the declaring script/config. */
    readonly file: string;
    /** 1-based line of the finding. */
    readonly line: number;
    /** What is unreached, or which selector is stale. */
    readonly message: string;
}

/** The input the pure detector reads. */
export interface DiscoveryInput {
    /** Every tracked path: the git inventory, never the scoped selection. */
    readonly trackedFiles: readonly string[];
    /** The commands that claim the suite. */
    readonly commands: readonly SuiteCommand[];
    /** Script contents, keyed by the repo-relative path the command names. */
    readonly scripts?: ReadonlyMap<string, string>;
    /** Candidate test sources, keyed by repo-relative path (for why-notes). */
    readonly fileContents: ReadonlyMap<string, string>;
}

/** What discovery proved, and why it could not when it could not. */
export interface DiscoveryReport {
    /** Findings, in inventory then selector order. */
    readonly findings: DiscoveryFinding[];
    /** Null when the inventory was compared; otherwise the reason it was not. */
    readonly unproven: string | null;
}

/** One resolved suite selector and where it was declared. */
interface Selector {
    /** Rooted repo-relative selector. */
    readonly path: string;
    /** Declaring command or script path. */
    readonly source: string;
    /** 1-based line in the declaring source. */
    readonly line: number;
}

/** True when `file` is a tracked Node/TypeScript test file by name. */
export function isTestFilePath(file: string): boolean {
    return TEST_FILE_RE.test(file);
}

/** Every shell word in a command or script, quotes stripped. */
export function commandWords(text: string): string[] {
    const tokens: string[] = [];
    for (const match of text.matchAll(TOKEN_RE)) {
        const token = (match[1] ?? match[2] ?? match[3]) as string;
        if (token !== "") {
            tokens.push(token);
        }
    }
    return tokens;
}

/** A script's shell-comment lines removed, so a commented glob is not read. */
function withoutShellComments(script: string): string {
    return script.replace(/(^|\s)#.*$/gmu, "");
}

/** Drop one trailing slash from a package directory. */
function withoutTrailingSlash(value: string): string {
    return value.endsWith("/") ? value.slice(0, -1) : value;
}

/** Prefix a command-relative selector with its package directory. */
function rootedSelector(selector: string, dir: string | undefined): string {
    const clean = selector.replace(/^\.\//u, "");
    if (dir === undefined || dir === "" || dir === ".") {
        return clean;
    }
    const prefix = withoutTrailingSlash(dir);
    return clean.startsWith(`${prefix}/`) ? clean : `${prefix}/${clean}`;
}

/** True when a token names a test path, a test directory or a test glob. */
function isTestSelector(token: string): boolean {
    if (token.startsWith("-")) {
        return false;
    }
    const clean = token.replace(/^\.\//u, "");
    if (!isGlob(clean) && !isTestFilePath(clean)) {
        return false;
    }
    return TEST_SELECTOR_RE.test(clean);
}

/** The unproven reason a selector token carries, or null when it is readable. */
function selectorExpansion(token: string): string | null {
    return SHELL_EXPANSION_RE.test(token)
        ? `suite selector "${token}" uses shell expansion; test discovery is unproven`
        : null;
}

/**
 * The test selectors in one token list, or the reason they cannot be read.
 *
 * @param input The tokens, their root and the declaring source.
 * @param input.tokens Shell words to inspect.
 * @param input.dir Package directory the selectors are relative to.
 * @param input.source Declaring command or script.
 * @param input.line 1-based line the tokens start on.
 * @returns The selectors and a null unproven reason, or the unproven reason.
 */
function selectorsFromTokens({
    tokens,
    dir,
    source,
    line,
}: {
    tokens: readonly string[];
    dir: string | undefined;
    source: string;
    line: number;
}): { selectors: Selector[]; unproven: string | null } {
    const selectors: Selector[] = [];
    for (const token of tokens) {
        if (!isTestSelector(token)) {
            continue;
        }
        const unproven = selectorExpansion(token);
        if (unproven !== null) {
            return { selectors: [], unproven };
        }
        selectors.push({ path: rootedSelector(token, dir), source, line });
    }
    return { selectors, unproven: null };
}

/** The selectors one script body declares, or the reason they are unreadable. */
function selectorsFromScript({
    script,
    command,
    path,
}: {
    script: string;
    command: SuiteCommand;
    path: string;
}): Selector[] | string {
    const selectors: Selector[] = [];
    for (const [index, line] of withoutShellComments(script)
        .split("\n")
        .entries()) {
        const found = selectorsFromTokens({
            tokens: commandWords(line),
            dir: command.dir,
            source: path,
            line: index + 1,
        });
        if (found.unproven !== null) {
            return found.unproven;
        }
        selectors.push(...found.selectors);
    }
    return selectors;
}

/** The selectors one script token contributes, or why it contributes none. */
function scriptTokenSelectors({
    token,
    command,
    scripts,
}: {
    token: string;
    command: SuiteCommand;
    scripts: ReadonlyMap<string, string>;
}): Selector[] | string | null {
    const path = rootedSelector(token, command.dir);
    if (isTestSelector(token)) {
        return null;
    }
    const script = scripts.get(path);
    if (script === undefined) {
        return SCRIPT_FILE_RE.test(token) && !SHELL_EXPANSION_RE.test(token)
            ? `suite script "${path}" was not read; test discovery is unproven`
            : null;
    }
    return selectorsFromScript({ script, command, path });
}

/**
 * The selectors a tracked script named by a command declares, or the reason it
 * cannot be read.
 */
function scriptSelectors({
    command,
    scripts,
}: {
    command: SuiteCommand;
    scripts: ReadonlyMap<string, string>;
}): Selector[] | string {
    const selectors: Selector[] = [];
    for (const token of commandWords(command.command)) {
        const found = scriptTokenSelectors({ token, command, scripts });
        if (found === null) {
            continue;
        }
        if (typeof found === "string") {
            return found;
        }
        selectors.push(...found);
    }
    return selectors;
}

/** Every selector the suite commands declare, or the reason they are opaque. */
function extractSelectors({
    commands,
    scripts,
}: {
    commands: readonly SuiteCommand[];
    scripts: ReadonlyMap<string, string>;
}): Selector[] | string {
    const selectors: Selector[] = [];
    for (const command of commands) {
        const direct = selectorsFromTokens({
            tokens: commandWords(command.command),
            dir: command.dir,
            source: command.source,
            line: 1,
        });
        if (direct.unproven !== null) {
            return direct.unproven;
        }
        const fromScripts = scriptSelectors({ command, scripts });
        if (typeof fromScripts === "string") {
            return fromScripts;
        }
        const commandSelectors = [...direct.selectors, ...fromScripts];
        if (commandSelectors.length === 0) {
            return `suite command "${command.command}" is opaque; test discovery is unproven`;
        }
        selectors.push(...commandSelectors);
    }
    return selectors;
}

/**
 * The tracked scripts a suite command names, so the caller can read them.
 *
 * @param input The commands and the full tracked inventory.
 * @param input.commands The suite commands whose tokens are scanned.
 * @param input.trackedFiles Every tracked path.
 * @returns Repo-relative script paths that exist in the inventory.
 */
export function suiteScriptPaths({
    commands,
    trackedFiles,
}: {
    commands: readonly SuiteCommand[];
    trackedFiles: readonly string[];
}): string[] {
    const inventory = new Set(trackedFiles);
    const paths = new Set<string>();
    for (const command of commands) {
        for (const token of commandWords(command.command)) {
            if (
                isTestSelector(token) ||
                !SCRIPT_FILE_RE.test(token) ||
                SHELL_EXPANSION_RE.test(token)
            ) {
                continue;
            }
            const path = rootedSelector(token, command.dir);
            if (inventory.has(path)) {
                paths.add(path);
            }
        }
    }
    return [...paths];
}

/** The top comment block: every line before the first code line. */
function topCommentLines(content: string): string[] {
    const lines: string[] = [];
    for (const line of content.split("\n")) {
        const trimmed = line.trim();
        const comment =
            trimmed === "" ||
            trimmed.startsWith("//") ||
            trimmed.startsWith("/*") ||
            trimmed.startsWith("*");
        if (!comment) {
            break;
        }
        lines.push(line);
    }
    return lines;
}

/**
 * A file-level why-note in the top comment block, or null when none applies.
 * The block runs from the first line until the first code line; a vacuous
 * reason does not suppress.
 */
function fileLevelNote(content: string): string | null {
    for (const line of topCommentLines(content)) {
        const note = readNote(line);
        if (note === null || resolveRule(note.rule) !== DISCOVERY_RULE) {
            continue;
        }
        return isVacuous(note.reason) ? null : note.reason;
    }
    return null;
}

/** True when a selector reaches at least one tracked file. */
function selectorReaches({
    selector,
    trackedFiles,
}: {
    selector: string;
    trackedFiles: readonly string[];
}): boolean {
    const match = globMatcher(selector);
    return trackedFiles.some((file) => match(file));
}

/** An orphan test file: tracked, test-shaped, and reached by no selector. */
function orphanFindings({
    trackedFiles,
    selectors,
    fileContents,
}: {
    trackedFiles: readonly string[];
    selectors: readonly Selector[];
    fileContents: ReadonlyMap<string, string>;
}): DiscoveryFinding[] {
    const findings: DiscoveryFinding[] = [];
    for (const file of trackedFiles) {
        if (!isTestFilePath(file)) {
            continue;
        }
        const reached = selectors.some((selector) =>
            selectorReaches({ selector: selector.path, trackedFiles: [file] }),
        );
        if (reached || fileLevelNote(fileContents.get(file) ?? "") !== null) {
            continue;
        }
        findings.push({
            rule: DISCOVERY_RULE,
            file,
            line: 1,
            message: `test file "${file}" is not reached by any declared suite command`,
        });
    }
    return findings;
}

/** A selector that reaches no tracked file: a stale or mistyped glob. */
function staleFindings({
    trackedFiles,
    selectors,
}: {
    trackedFiles: readonly string[];
    selectors: readonly Selector[];
}): DiscoveryFinding[] {
    return selectors
        .filter(
            (selector) =>
                !selectorReaches({
                    selector: selector.path,
                    trackedFiles,
                }),
        )
        .map((selector) => ({
            rule: DISCOVERY_RULE,
            file: selector.source,
            line: selector.line,
            message: `suite selector "${selector.path}" reaches no tracked file (stale or mistyped)`,
        }));
}

/**
 * Compare the declared suite selectors with the tracked inventory.
 *
 * @param input The tracked files, suite commands, scripts and test sources.
 * @returns Findings for an orphan test file and for a stale selector, plus the
 *   unproven reason when the commands cannot be read.
 */
export function reviewDiscovery(input: DiscoveryInput): DiscoveryReport {
    if (input.commands.length === 0) {
        return {
            findings: [],
            unproven: "no declared suite command; test discovery is unproven",
        };
    }
    const extracted = extractSelectors({
        commands: input.commands,
        scripts: input.scripts ?? new Map(),
    });
    if (typeof extracted === "string") {
        return { findings: [], unproven: extracted };
    }
    return {
        findings: [
            ...orphanFindings({
                trackedFiles: input.trackedFiles,
                selectors: extracted,
                fileContents: input.fileContents,
            }),
            ...staleFindings({
                trackedFiles: input.trackedFiles,
                selectors: extracted,
            }),
        ],
        unproven: null,
    };
}
