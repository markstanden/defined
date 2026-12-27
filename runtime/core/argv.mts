// core/argv.mts — command-line parsing for the gate's three result verbs plus
// `explain`.
//
// Pure: argv in, a parsed command out. No filesystem, no environment, no
// process — resolving the run context (the repo root, the named scan files)
// belongs to lib/ctx.mts, which is the adapter.
//
// The public contract is three result verbs (decision #23) plus a read-only
// guidance verb: `comply` (bootstrap + repair + verify), `verify` (read-only
// check), `scan` (read-only check without a bootstrap check: never adopts)
// and `explain <step-or-rule>` (offline house guidance, #74). Each result
// verb accepts an optional presentation flag: `--min` (default) keeps `status`
// and every diagnostic; `--full` adds the per-check results map, worth one
// contextual run and noise thereafter. `--timings` is an independent opt-in
// (issue #71): it adds monotonic phase/step durations on stderr and never
// changes the stdout contract. `scan` also accepts `--files <paths…>`: the
// named files (or the git-scope files beneath named directories) replace
// `scope.include` for every content check, and a path that does not exist on
// disk or resolves to nothing in the git inventory is a usage error.
// `explain` takes exactly one topic and no flags. Everything else — no verb,
// unknown verbs, the old public `setup`, and the retired `--fix` / `--no-fix` /
// `--silent` flags — is a concise usage error with a non-zero exit.

import type { Presentation } from "./report.mts";

export type Verb = "comply" | "verify" | "scan" | "explain" | "reflect" | "audit";

/** A result verb: the timed gate run, never the guidance or report verb. */
export type ResultVerb = Exclude<Verb, "explain" | "reflect" | "audit">;

/** Concise output is the default; `--full` opts into the results map. */
const DEFAULT_PRESENTATION: Presentation = "min";

export interface ParsedCommand {
    /** The parsed verb: comply, verify, scan, explain, reflect or audit. */
    verb: Verb;
    /** True when `--help` was requested (usage text, exit 2). */
    help: boolean;
    /** Presentation mode honoured by the report phase. */
    presentation: Presentation;
    /** True when `--timings` was requested (stderr phase/step durations). */
    timings: boolean;
    /** `explain` only: the step id or rule id to look up. */
    topic?: string;
    /** `scan` and `audit` only: exactly the files the pass is narrowed to. */
    files?: readonly string[];
    /** `reflect` only: the effort name the report is filed under. */
    effort?: string;
    /** `reflect` and `audit` only: the base ref the boundary is measured from. */
    base?: string;
    /** `audit` only: scan files changed since the merge base. */
    diff?: boolean;
}

/** Retired public surface: the one-line reason it went away. */
const RETIRED: Record<string, string> = {
    setup: "'setup' is no longer public — run 'comply' to bootstrap",
    "--fix": "'--fix' is gone — run 'comply' to repair",
    "--no-fix": "'--no-fix' is gone — run 'verify' to check",
    "--silent": "'--silent' is gone — run 'verify' to check",
};

/** Parse `explain <topic>`: exactly one non-flag topic, no presentation flags. */
function parseExplain({ argv }: { argv: string[] }): ParsedCommand {
    const topic = argv[1];
    if (topic === undefined || topic.startsWith("-")) {
        throw new Error("explain needs a topic — e.g. 'defined explain shell'");
    }
    if (argv.length > 2) {
        throw new Error(`unexpected argument: ${argv[2]}`);
    }
    return {
        verb: "explain",
        help: false,
        presentation: DEFAULT_PRESENTATION,
        timings: false,
        topic,
    };
}

/** The value after a reflect flag, rejecting a missing or flag-like value. */
function reflectFlagValue({
    argv,
    index,
    flag,
}: {
    argv: string[];
    index: number;
    flag: string;
}): string {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("-")) {
        throw new Error(`${flag} needs a value`);
    }
    return value;
}

/** Parse `reflect --effort <name> [--base <ref>]`. */
function parseReflect({ argv }: { argv: string[] }): ParsedCommand {
    let effort: string | undefined;
    let base: string | undefined;
    for (let index = 1; index < argv.length; index += 1) {
        const arg = argv[index]!;
        if (arg === "--effort") {
            effort = reflectFlagValue({ argv, index, flag: "--effort" });
            index += 1;
            continue;
        }
        if (arg === "--base") {
            base = reflectFlagValue({ argv, index, flag: "--base" });
            index += 1;
            continue;
        }
        throw new Error(`unexpected argument: ${arg}`);
    }
    if (effort === undefined) {
        throw new Error(
            "reflect needs --effort <name> — e.g. 'defined reflect --effort timings-identity'",
        );
    }
    return {
        verb: "reflect",
        help: false,
        presentation: DEFAULT_PRESENTATION,
        timings: false,
        effort,
        ...(base === undefined ? {} : { base }),
    };
}

function parseHelp({ argv }: { argv: string[] }): ParsedCommand {
    if (argv.length > 1) {
        throw new Error(`unexpected argument: ${argv[1]}`);
    }
    return {
        verb: "verify",
        help: true,
        presentation: DEFAULT_PRESENTATION,
        timings: false,
    };
}

/** The presentation argument's flag, its conflict checked against `chosen`. */
function presentationFlag({
    arg,
    chosen,
}: {
    arg: string;
    chosen?: "--min" | "--full";
}): Presentation | undefined {
    if (arg !== "--min" && arg !== "--full") {
        return undefined;
    }
    if (chosen !== undefined && chosen !== arg) {
        throw new Error(`conflicting presentation flags: ${chosen} and ${arg}`);
    }
    return arg === "--min" ? "min" : "full";
}

/**
 * Parse the output flags: `--min` or `--full` (at most one, absent means
 * `--min`), plus the independent `--timings` opt-in for stderr durations.
 */
function parseOutputFlags({ argv }: { argv: string[] }): {
    presentation: Presentation;
    timings: boolean;
} {
    let presentation: Presentation = DEFAULT_PRESENTATION;
    let chosen: "--min" | "--full" | undefined;
    let timings = false;
    for (const arg of argv) {
        const next = presentationFlag({ arg, chosen });
        if (next !== undefined) {
            chosen = arg as "--min" | "--full";
            presentation = next;
            continue;
        }
        if (arg === "--timings") {
            timings = true;
            continue;
        }
        throw new Error(`unexpected argument: ${arg}`);
    }
    return { presentation, timings };
}

/**
 * Split the scan-only `--files <paths…>` values from the remaining flags. The
 * values run until the next flag, so `--files a.test.ts b.cs --full` is one
 * list plus a presentation flag.
 */
function parseFileFlags({ argv }: { argv: string[] }): {
    files?: string[];
    flags: string[];
} {
    const files: string[] = [];
    const flags: string[] = [];
    let sawFiles = false;
    let collecting = false;
    for (const arg of argv) {
        if (arg === "--files") {
            sawFiles = true;
            collecting = true;
            continue;
        }
        if (collecting && !arg.startsWith("-")) {
            files.push(arg);
            continue;
        }
        collecting = false;
        flags.push(arg);
    }
    if (files.length > 0) {
        return { files, flags };
    }
    if (sawFiles) {
        throw new Error("--files needs at least one path");
    }
    return { flags };
}

/** Split `--diff` and `--base <ref>` out of the audit's remaining flags. */
function parseAuditFlags({ flags }: { flags: string[] }): {
    diff: boolean;
    base?: string;
    rest: string[];
} {
    if (flags.includes("--timings")) {
        throw new Error("audit takes no --timings");
    }
    let diff = false;
    let base: string | undefined;
    const rest: string[] = [];
    for (let index = 0; index < flags.length; index += 1) {
        const arg = flags[index]!;
        if (arg === "--diff") {
            diff = true;
            continue;
        }
        if (arg === "--base") {
            base = reflectFlagValue({ argv: flags, index, flag: "--base" });
            index += 1;
            continue;
        }
        rest.push(arg);
    }
    return { diff, ...(base === undefined ? {} : { base }), rest };
}

/** Reject the audit's incompatible flag combinations. */
function validateAuditScope({
    diff,
    base,
    files,
}: {
    diff: boolean;
    base?: string;
    files?: readonly string[];
}): void {
    if (base !== undefined && !diff) {
        throw new Error("--base requires --diff");
    }
    if (diff && files !== undefined) {
        throw new Error("--diff and --files cannot be combined");
    }
}

/** Parse `audit [--diff [--base <ref>]] [--files <paths…>] [--min|--full]`. */
function parseAudit({ argv }: { argv: string[] }): ParsedCommand {
    const { files, flags } = parseFileFlags({ argv: argv.slice(1) });
    const { diff, base, rest } = parseAuditFlags({ flags });
    validateAuditScope({ diff, base, files });
    const { presentation } = parseOutputFlags({ argv: rest });
    return {
        verb: "audit",
        help: false,
        presentation,
        timings: false,
        ...(diff ? { diff: true } : {}),
        ...(base === undefined ? {} : { base }),
        ...(files === undefined ? {} : { files }),
    };
}

/** Parse a result verb's files and output flags. */
function parseResultVerb({ verb, argv }: { verb: ResultVerb; argv: string[] }): ParsedCommand {
    const { files, flags } = parseFileFlags({ argv });
    if (files !== undefined && verb !== "scan") {
        throw new Error("--files is a scan flag — verify has no file list");
    }
    const { presentation, timings } = parseOutputFlags({ argv: flags });
    return {
        verb,
        help: false,
        presentation,
        timings,
        ...(files === undefined ? {} : { files }),
    };
}

/** The verbs served by their own parser rather than the result-verb shape. */
const DEDICATED_PARSERS = new Map<string, (input: { argv: string[] }) => ParsedCommand>([
    ["explain", parseExplain],
    ["reflect", parseReflect],
    ["audit", parseAudit],
]);

/** The result verbs: the timed gate run, dispatched through parseResultVerb. */
const RESULT_VERBS: ReadonlySet<string> = new Set(["comply", "verify", "scan"]);

/** Return a parsed help command when argv is `<known-verb> -h|--help`. */
function subcommandHelp({ argv }: { argv: string[] }): ParsedCommand | undefined {
    if (argv.length !== 2 || (argv[1] !== "-h" && argv[1] !== "--help")) {
        return undefined;
    }
    const verb = argv[0] as string;
    if (!DEDICATED_PARSERS.has(verb) && !RESULT_VERBS.has(verb)) {
        return undefined;
    }
    return {
        verb: verb as Verb,
        help: true,
        presentation: DEFAULT_PRESENTATION,
        timings: false,
    };
}

/**
 * Parse the positional verb and its flags. Returns help for `-h`/`--help`;
 * throws a concise usage error for anything else so typos never silently
 * change behaviour.
 */
export function parseCommand({ argv }: { argv: string[] }): ParsedCommand {
    if (argv.length === 0) {
        throw new Error(
            "missing command — expected 'comply', 'verify', 'scan', 'explain', 'reflect' or 'audit'",
        );
    }
    if (argv[0] === "-h" || argv[0] === "--help") {
        return parseHelp({ argv });
    }
    const subHelp = subcommandHelp({ argv });
    if (subHelp !== undefined) {
        return subHelp;
    }
    const verb = argv[0] as string;
    const dedicated = DEDICATED_PARSERS.get(verb);
    if (dedicated !== undefined) {
        return dedicated({ argv });
    }
    if (!RESULT_VERBS.has(verb)) {
        if (RETIRED[verb] !== undefined) {
            throw new Error(RETIRED[verb]!);
        }
        throw new Error(
            `unknown command '${verb}' — expected 'comply', 'verify', 'scan', 'explain', 'reflect' or 'audit'`,
        );
    }
    return parseResultVerb({ verb: verb as ResultVerb, argv: argv.slice(1) });
}
