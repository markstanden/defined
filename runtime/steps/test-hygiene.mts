// steps/test-hygiene.mts — every test-hygiene rule over tracked sources.
//
// Tools:    none — the rules live in runtime/core/test-review/ and travel with
//           the image, so this step needs no consumer dependency, config or
//           cache.
// Fix:      none; every rule reports, nothing repairs, so the step skips the
//           fix pass and judges once in the authoritative no-fix pass.
// Scope:    a scoped step — `.defined.json` `scope.include` narrows the files,
//           exactly as it narrows every other step that judges consumer
//           content. A `scan --files` selection narrows it the same way; the
//           rule set is the same on every surface. Discovery parity is
//           repo-level: it always compares the suite command with the whole git
//           inventory, so a scoped run still catches an orphan test file.
//
// A defect here is a test that silently does not run, does not assert, or
// cannot fail; a rule with a legitimate shape is silenced by a why-note beside
// it. The rule catalogue, the note grammar and their one-gate doctrine live in
// standards/testing/test-review.md, which `defined explain test-hygiene`
// serves.

import { join } from "node:path";

import { loadConfig, type DefinedConfig } from "../lib/config.mts";
import { nodeFs, type FileSystem } from "../lib/adapters/fs.mts";
import {
    isSolutionFile,
    isProjectFile,
    reviewDotnetDiscovery,
} from "../core/test-review/dotnet-discovery.mts";
import {
    isTestFilePath,
    reviewDiscovery,
    suiteScriptPaths,
    type SuiteCommand,
} from "../core/test-review/discovery.mts";
import {
    reviewTestSources,
    type TestHygieneFinding,
    type TestReviewSource,
} from "../core/test-review/rules.mts";
import {
    errored,
    failed,
    passed,
    skipped,
    type StepDiagnostic,
    type StepNotice,
    type StepResult,
} from "../core/step-result.mts";

/** The suffixes the rule engine can read, by stack. */
export const TEST_HYGIENE_EXTENSIONS = [
    ".ts",
    ".mts",
    ".cts",
    ".tsx",
    ".js",
    ".mjs",
    ".cjs",
    ".jsx",
    ".cs",
    ".yml",
    ".yaml",
] as const;

export interface TestHygieneRunContext {
    /** The step is read-only: it runs in the no-fix verification pass only. */
    mode: "fix" | "no-fix";
    /** Repo root the checkout was mounted at. */
    repoRoot: string;
}

/** Read one source by absolute path. */
type Reader = (path: string) => Promise<string>;

/** The tracked files the engine can read. */
export function filterTestHygieneFiles({
    files,
}: {
    files: string[];
}): string[] {
    return files.filter((file) =>
        (TEST_HYGIENE_EXTENSIONS as readonly string[]).some((extension) =>
            file.endsWith(extension),
        ),
    );
}

/** Read every named source, or the first failure. */
async function readSources({
    repoRoot,
    files,
    reader,
}: {
    repoRoot: string;
    files: readonly string[];
    reader: Reader;
}): Promise<TestReviewSource[] | string> {
    const sources: TestReviewSource[] = [];
    for (const file of files) {
        try {
            sources.push({
                path: file,
                content: await reader(join(repoRoot, file)),
            });
        } catch (err) {
            return `test-hygiene: could not read "${file}": ${
                err instanceof Error ? err.message : String(err)
            }`;
        }
    }
    return sources;
}

/**
 * The suite commands a repo declares: the coverage command that claims the
 * suite, else a `node.checks` entry named `test`/`tests`. .NET discovery is its
 * own comparison (core/test-review/dotnet-discovery.mts); an absent command is
 * left for the detector to report as unproven.
 */
function suiteCommands(config: DefinedConfig): {
    commands: SuiteCommand[];
    unproven: string | null;
} {
    const coverage = config.coverage?.node?.command;
    if (coverage !== undefined) {
        return {
            commands: [{ command: coverage, source: ".defined.json" }],
            unproven: null,
        };
    }
    const checks = (config.node?.packages ?? []).flatMap((pkg) =>
        pkg.checks
            .filter((check) => check.name === "test" || check.name === "tests")
            .map((check) => ({
                command: check.command,
                dir: pkg.dir,
                source: ".defined.json",
            })),
    );
    if (checks.length > 0) {
        return { commands: checks, unproven: null };
    }
    return { commands: [], unproven: null };
}

/** A reader that reads each path once for the content rules and discovery. */
function cachedReader(reader: Reader): Reader {
    const cache = new Map<string, string>();
    return async (path) => {
        const hit = cache.get(path);
        if (hit !== undefined) {
            return hit;
        }
        const content = await reader(path);
        cache.set(path, content);
        return content;
    };
}

/** Read every named path, or the first failure. */
async function readNamed({
    repoRoot,
    paths,
    reader,
}: {
    repoRoot: string;
    paths: readonly string[];
    reader: Reader;
}): Promise<Map<string, string> | string> {
    const contents = new Map<string, string>();
    for (const path of paths) {
        try {
            contents.set(path, await reader(join(repoRoot, path)));
        } catch (err) {
            return `test-hygiene: could not read "${path}": ${
                err instanceof Error ? err.message : String(err)
            }`;
        }
    }
    return contents;
}

/** Deterministic ordering by file, then line, then rule. */
function compareFindings(
    left: TestHygieneFinding,
    right: TestHygieneFinding,
): number {
    if (left.file !== right.file) {
        return left.file < right.file ? -1 : 1;
    }
    if (left.line !== right.line) {
        return left.line - right.line;
    }
    if (left.rule === right.rule) {
        return 0;
    }
    return left.rule < right.rule ? -1 : 1;
}

/** Everything read for one test-hygiene pass. */
interface HygieneInputs {
    /** The scoped content sources. */
    sources: TestReviewSource[];
    /** The suite scripts the discovery check reads. */
    scripts: Map<string, string>;
    /** Candidate test sources, for the file-level why-note. */
    fileContents: Map<string, string>;
    /** Project and solution files the .NET discovery check reads. */
    dotnetFiles: Map<string, string>;
}

/** Read the content sources, suite scripts, candidate test sources and .NET files. */
async function readHygieneInputs({
    repoRoot,
    files,
    suite,
    inventoryFiles,
    dotnetCommand,
    reader,
}: {
    repoRoot: string;
    files: readonly string[];
    suite: { commands: SuiteCommand[] };
    inventoryFiles: readonly string[];
    dotnetCommand: string | undefined;
    reader: Reader;
}): Promise<HygieneInputs | string> {
    const sources = await readSources({ repoRoot, files, reader });
    if (typeof sources === "string") {
        return sources;
    }
    const scripts = await readNamed({
        repoRoot,
        paths: suiteScriptPaths({
            commands: suite.commands,
            trackedFiles: inventoryFiles,
        }),
        reader,
    });
    if (typeof scripts === "string") {
        return scripts;
    }
    const candidateFiles =
        suite.commands.length === 0
            ? []
            : inventoryFiles.filter((file) => isTestFilePath(file));
    const fileContents = await readNamed({
        repoRoot,
        paths: candidateFiles,
        reader,
    });
    if (typeof fileContents === "string") {
        return fileContents;
    }
    const dotnetFiles = await readNamed({
        repoRoot,
        paths:
            dotnetCommand === undefined
                ? []
                : inventoryFiles.filter(
                      (file) => isProjectFile(file) || isSolutionFile(file),
                  ),
        reader,
    });
    if (typeof dotnetFiles === "string") {
        return dotnetFiles;
    }
    return { sources, scripts, fileContents, dotnetFiles };
}

/** The pass notice: files checked, or discovery clean, plus an unproven reason. */
function cleanNotice({
    files,
    unproven,
}: {
    files: readonly string[];
    unproven: string | null;
}): string {
    const clean =
        files.length === 0
            ? "test-hygiene: discovery clean"
            : `test-hygiene: ${files.length} file(s) clean`;
    return unproven === null
        ? clean
        : `${clean}; discovery unproven: ${unproven}`;
}

/** One step diagnostic per finding. */
function diagnostics(
    findings: readonly TestHygieneFinding[],
): StepDiagnostic[] {
    return findings.map((finding) => ({
        kind: "finding",
        file: finding.file,
        line: finding.line,
        column: 1,
        rule: finding.rule,
        message: finding.message,
    }));
}

/** The pass notice when findings failed it. */
function failureNotice({
    count,
    unproven,
}: {
    count: number;
    unproven: string | null;
}): string {
    return unproven === null
        ? `test-hygiene: ${count} finding(s)`
        : `test-hygiene: ${count} finding(s); discovery unproven: ${unproven}`;
}

/** The selection notice for test projects omitted by `dotnet.testProjects`. */
function dotnetSelectionNotices(
    omitted: readonly string[] | undefined,
): StepNotice[] {
    if (omitted === undefined || omitted.length === 0) {
        return [];
    }
    return [
        {
            kind: "selection",
            file: ".defined.json",
            message: `dotnet.testProjects: ${omitted.length} tracked test project(s) omitted from discovery parity`,
        },
    ];
}

/** The Node suite discovery finding set, skipping it when only .NET declares a suite. */
function suiteDiscovery({
    suite,
    dotnetCommand,
    inventoryFiles,
    inputs,
}: {
    suite: { commands: SuiteCommand[]; unproven: string | null };
    dotnetCommand: string | undefined;
    inventoryFiles: readonly string[];
    inputs: HygieneInputs;
}): { findings: TestHygieneFinding[]; unproven: string | null } {
    return suite.commands.length === 0 && dotnetCommand !== undefined
        ? { findings: [], unproven: null }
        : reviewDiscovery({
              trackedFiles: inventoryFiles,
              commands: suite.commands,
              scripts: inputs.scripts,
              fileContents: inputs.fileContents,
          });
}

/** The .NET discovery result, or undefined when there is no declared command. */
function dotnetDiscovery({
    dotnetCommand,
    dotnetTestProjects,
    inventoryFiles,
    inputs,
}: {
    dotnetCommand: string | undefined;
    dotnetTestProjects: readonly string[] | undefined;
    inventoryFiles: readonly string[];
    inputs: HygieneInputs;
}) {
    if (dotnetCommand === undefined) {
        return undefined;
    }
    return reviewDotnetDiscovery({
        trackedFiles: inventoryFiles,
        command: dotnetCommand,
        fileContents: inputs.dotnetFiles,
        ...(dotnetTestProjects === undefined
            ? {}
            : { testProjects: dotnetTestProjects }),
    });
}

/** The suite and .NET discovery findings, plus any unproven reason. */
function discoveryPass({
    suite,
    dotnetCommand,
    dotnetTestProjects,
    inventoryFiles,
    inputs,
}: {
    suite: { commands: SuiteCommand[]; unproven: string | null };
    dotnetCommand: string | undefined;
    dotnetTestProjects: readonly string[] | undefined;
    inventoryFiles: readonly string[];
    inputs: HygieneInputs;
}): {
    findings: TestHygieneFinding[];
    unproven: string | null;
    notices: StepNotice[];
} {
    const discovery = suiteDiscovery({
        suite,
        dotnetCommand,
        inventoryFiles,
        inputs,
    });
    const dotnet = dotnetDiscovery({
        dotnetCommand,
        dotnetTestProjects,
        inventoryFiles,
        inputs,
    });
    return {
        findings: [...discovery.findings, ...(dotnet?.findings ?? [])],
        unproven:
            suite.unproven ?? discovery.unproven ?? dotnet?.unproven ?? null,
        notices: dotnetSelectionNotices(dotnet?.omitted),
    };
}

/** Pass or fail the step from the combined findings and notices. */
function hygieneResult({
    files,
    findings,
    unproven,
    notices,
}: {
    files: readonly string[];
    findings: readonly TestHygieneFinding[];
    unproven: string | null;
    notices: readonly StepNotice[];
}): StepResult {
    const noticeField = notices.length === 0 ? {} : { notices };
    if (findings.length === 0) {
        return passed({
            notice: cleanNotice({ files, unproven }),
            ...noticeField,
        });
    }
    const errors = diagnostics(findings);
    return failed({
        notice: failureNotice({ count: errors.length, unproven }),
        errors,
        ...noticeField,
    });
}

/** The skipped result when the repo declares nothing this step could read. */
function emptyPass({
    files,
    suite,
    dotnetCommand,
}: {
    files: readonly string[];
    suite: { commands: SuiteCommand[] };
    dotnetCommand: string | undefined;
}): StepResult | null {
    const nothing =
        files.length === 0 &&
        suite.commands.length === 0 &&
        dotnetCommand === undefined;
    return nothing
        ? skipped({ notice: "test-hygiene: no sources to read" })
        : null;
}

/**
 * Run the test-hygiene rules over the scoped sources, then the discovery check
 * over the whole tracked inventory.
 *
 * @param input the parameter object
 * @param input.ctx the run mode and repo root
 * @param input.trackedFiles the scoped files the content rules judge
 * @param input.inventoryFiles the whole git inventory discovery sees
 * @param input.fs filesystem port slice for the default source reader
 * @param input.reader source reader, injected so tests need no checkout
 * @param input.config the loaded config, injected so tests need no file
 * @returns skip when there is nothing to read, pass when clean, fail with one
 *   diagnostic per finding, or error when a source cannot be read. A pass whose
 *   discovery check could not be proven says so in its notice.
 */
export async function runTestHygieneStep(
    input: TestHygieneStepInput,
): Promise<StepResult> {
    return runTestHygieneStepWithPorts({
        ...input,
        fs: input.fs ?? nodeFs,
    });
}

interface TestHygieneStepInput {
    ctx: TestHygieneRunContext;
    trackedFiles: string[];
    inventoryFiles?: string[];
    /** Filesystem port slice for the default source reader. */
    fs?: Pick<FileSystem, "readText">;
    reader?: Reader;
    config?: DefinedConfig;
}

async function runTestHygieneStepWithPorts({
    ctx,
    trackedFiles,
    inventoryFiles = trackedFiles,
    fs,
    reader = (path) => fs.readText({ path }),
    config,
}: {
    ctx: TestHygieneRunContext;
    trackedFiles: string[];
    inventoryFiles?: string[];
    fs: Pick<FileSystem, "readText">;
    reader?: Reader;
    config?: DefinedConfig;
}): Promise<StepResult> {
    if (ctx.mode === "fix") {
        return skipped({
            notice: "test-hygiene: read-only; checked in the verification pass",
        });
    }
    const loadedConfig =
        config ?? (await loadConfig({ repoRoot: ctx.repoRoot }));
    const suite = suiteCommands(loadedConfig);
    const dotnetCommand = loadedConfig.coverage?.dotnet?.command;
    const dotnetTestProjects = loadedConfig.dotnet?.testProjects;
    const files = filterTestHygieneFiles({ files: trackedFiles });
    const empty = emptyPass({ files, suite, dotnetCommand });
    if (empty !== null) {
        return empty;
    }
    const inputs = await readHygieneInputs({
        repoRoot: ctx.repoRoot,
        files,
        suite,
        inventoryFiles,
        dotnetCommand,
        reader: cachedReader(reader),
    });
    if (typeof inputs === "string") {
        return errored({ message: inputs });
    }
    const discovered = discoveryPass({
        suite,
        dotnetCommand,
        dotnetTestProjects,
        inventoryFiles,
        inputs,
    });
    const findings = [
        ...reviewTestSources(inputs.sources),
        ...discovered.findings,
    ].sort(compareFindings);
    return hygieneResult({
        files,
        findings,
        unproven: discovered.unproven,
        notices: discovered.notices,
    });
}
