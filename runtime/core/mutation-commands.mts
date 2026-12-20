// core/mutation-commands.mts — the audit's command wiring, pure given injected
// effects.
//
// The five `tools/mutation/` entry points are effect adapters: they resolve
// paths, bind fs/child_process and call into here. Everything a test can decide
// — argument handling, scope selection, config building, the changed-survivor
// verdict — lives in this module, so the audit's commands are covered by the
// gate's suite without a git checkout, a coverage run or a Stryker run.
//
// Audit-only: nothing here is imported by the gate, and no score enters
// `.defined.json`. The report parsing lives in `core/mutation-report.mts`, the
// changed-module selection in `core/mutation-changed.mts`.

import { changedModules, newSurvivors } from "./mutation-changed.mts";
import {
    codepointOrder,
    compareMutationReports,
    compareReport,
    compareSurvivors,
    parseDryRunNetMs,
    parseSurvivorsCsv,
    renderMutationBaseline,
    summariseMutation,
    type MutationReport,
} from "./mutation-report.mts";

const BASELINE = "tools/mutation/baseline-survivors.csv";
const LCOV = "coverage/lcov.info";
const LCOV_COPY = ".mutation-testing/lcov.info";
const CHANGED_CONFIG = ".mutation-testing/changed.config.json";
const CHANGED_REPORT = ".mutation-testing/changed.json";

/** Host path operations injected because a pure module cannot import node:path. */
export interface MutationPathOperations {
    /** Join one path segment onto a base on the host platform. */
    join(base: string, segment: string): string;
}

/** The audit scope, read from `tools/mutation/scope.json`. */
export interface MutationScope {
    /** The mutate selectors, `!`-prefixed for exclusions. */
    mutate: string[];
    /** Repo-relative test files the audit does not measure. */
    excludedTests: Record<string, string>;
}

/** The effects the coverage command needs. */
export interface CoverageIo {
    /** Repo root the declared command runs from and the report paths sit under. */
    root: string;
    /** Host path operations; the shell supplies node:path. */
    paths: MutationPathOperations;
    /** Read a file as UTF-8. */
    readFile: (path: string) => string;
    /** Create a directory, including parents. */
    mkdir: (path: string) => void;
    /** Copy one file. */
    copyFile: (from: string, to: string) => void;
    /** Run the declared shell command with inherited stdio. */
    runCommand: (command: string, cwd: string) => void;
    /** Write one error line. */
    error: (line: string) => void;
}

/** The effects the summary and compare commands need. */
export interface ReportIo {
    /** The command-line arguments after the script name. */
    argv: readonly string[];
    /** Host path operations; the shell supplies node:path. */
    paths: MutationPathOperations;
    /** Read a file as UTF-8. */
    readFile: (path: string) => string;
    /** True when a path exists. */
    exists: (path: string) => boolean;
    /** Create a directory, including parents. */
    mkdir: (path: string) => void;
    /** Write a file as UTF-8. */
    writeFile: (path: string, content: string) => void;
    /** Write one console line. */
    log: (line: string) => void;
    /** Write one error line. */
    error: (line: string) => void;
}

/** The effects the changed-module job needs. */
export interface ChangedIo {
    /** Repo root the artefacts and the Stryker binary sit under. */
    root: string;
    /** Host path operations; the shell supplies node:path. */
    paths: MutationPathOperations;
    /** The audit scope. */
    scope: MutationScope;
    /** The command-line arguments after the script name. */
    argv: readonly string[];
    /** Mutants the changed run may parallelise. */
    concurrency: number;
    /** Run git in the repo root and return its stdout. */
    git: (args: readonly string[]) => string;
    /** Read a file as UTF-8. */
    readFile: (path: string) => string;
    /** Write a file as UTF-8. */
    writeFile: (path: string, content: string) => void;
    /** True when a path exists. */
    exists: (path: string) => boolean;
    /** Run Stryker against a config and return its exit status. */
    runStryker: (configPath: string) => number;
    /** Write one console line. */
    log: (line: string) => void;
    /** Write one error line. */
    error: (line: string) => void;
}

/**
 * A base ref git may be handed: ref characters only, never a leading dash.
 * `--end-of-options` already stops a ref reading as an option; this rejects it
 * before git sees it at all.
 */
const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._/~^@{}-]*$/;

/**
 * The test files the audit measures: tracked or untracked, minus the named
 * exclusions, in codepoint order. `git ls-files -co` includes
 * untracked-but-not-ignored tests, so a new test is measured before its first
 * commit.
 *
 * @param input The file lister and the named exclusions.
 * @param input.listFiles Newline-separated `git ls-files` output.
 * @param input.excluded Repo-relative test paths to skip.
 * @returns Repo-relative test paths in codepoint order.
 */
export function selectTestFiles({
    listFiles,
    excluded,
}: {
    listFiles: () => string;
    excluded: ReadonlySet<string>;
}): string[] {
    return listFiles()
        .split("\n")
        .map((file) => file.trim())
        .filter((file) => file.length > 0 && !excluded.has(file))
        .sort(codepointOrder);
}

/**
 * The whole-repo audit's Stryker options: scope, coverage, timeouts and
 * artefact paths.
 *
 * @param input The scope, the selected tests and the parallelism.
 * @param input.scope The mutate selectors from `scope.json`.
 * @param input.testFiles The test files the tap runner executes.
 * @param input.concurrency Mutants to run in parallel.
 * @returns The whole-repo audit's Stryker options.
 */
export function auditConfig({
    scope,
    testFiles,
    concurrency,
}: {
    scope: MutationScope;
    testFiles: readonly string[];
    concurrency: number;
}): Record<string, unknown> {
    return {
        testRunner: "tap",
        tap: { testFiles },
        mutate: scope.mutate,
        coverageAnalysis: "perTest",
        reporters: ["json", "clear-text"],
        // Resolved from MUTATION_CONCURRENCY by the config adapter; default 4.
        concurrency,
        // Audit-comparability pins: a mutant timeout is
        // timeoutFactor * dry-run net time + timeoutMS, so changing either makes
        // two runs incomparable. Pin them per campaign; 10,000 ms matches the
        // 2026-12-13 estate default.
        timeoutMS: 10000,
        timeoutFactor: 0.1,
        // The tap runner's dry run is sequential over every selected file; a wide
        // suite on a loaded host can exceed the 5-minute default.
        dryRunTimeoutMinutes: 20,
        thresholds: { high: 100, low: 0, break: null },
        incremental: false,
        incrementalFile: ".mutation-testing/incremental.json",
        jsonReporter: { fileName: ".mutation-testing/report.json" },
        // Stryker deletes tempDirName wholesale on success, so the sandbox is a
        // subdirectory; putting it at `.mutation-testing/` would take the reports
        // with it.
        tempDirName: ".mutation-testing/sandbox",
        ignorePatterns: [
            ".mutation-testing/**",
            "coverage/**",
            ".git/**",
            "**/node_modules/**",
        ],
    };
}

/**
 * The changed-run Stryker config. It mirrors the full audit's pins; change them
 * together so the two ledgers stay comparable.
 *
 * @param input The selected test files, modules and parallelism.
 * @param input.testFiles The test files the tap runner executes.
 * @param input.modules The modules to mutate.
 * @param input.concurrency Mutants to run in parallel.
 * @returns The Stryker options for one changed-module run.
 */
export function changedRunConfig({
    testFiles,
    modules,
    concurrency,
}: {
    testFiles: readonly string[];
    modules: readonly string[];
    concurrency: number;
}): Record<string, unknown> {
    return {
        testRunner: "tap",
        tap: { testFiles },
        mutate: modules,
        coverageAnalysis: "perTest",
        reporters: ["json"],
        concurrency,
        timeoutMS: 10000,
        timeoutFactor: 0.1,
        dryRunTimeoutMinutes: 20,
        thresholds: { high: 100, low: 0, break: null },
        incremental: false,
        incrementalFile: ".mutation-testing/changed-incremental.json",
        jsonReporter: { fileName: CHANGED_REPORT },
        tempDirName: ".mutation-testing/changed-sandbox",
        ignorePatterns: [
            ".mutation-testing/**",
            "coverage/**",
            ".git/**",
            "**/node_modules/**",
        ],
    };
}

/**
 * Run the coverage command declared in `.defined.json` and copy its report into
 * the audit's artefact directory.
 *
 * @param io The configured root and the effects to use.
 * @returns Zero on success, two when the config declares no coverage command.
 */
export function runCoverage(io: CoverageIo): number {
    const config = JSON.parse(
        io.readFile(io.paths.join(io.root, ".defined.json")),
    ) as {
        coverage?: { node?: { command?: string } };
    };
    const command = config.coverage?.node?.command;
    if (command === undefined) {
        io.error("no coverage.node.command in .defined.json");
        return 2;
    }

    io.runCommand(command, io.root);
    io.mkdir(io.paths.join(io.root, ".mutation-testing"));
    io.copyFile(
        io.paths.join(io.root, LCOV),
        io.paths.join(io.root, LCOV_COPY),
    );
    return 0;
}

/**
 * Read the dry-run net time from the optional run log.
 *
 * @param io The report effects and run log checker.
 * @param logPath The optional log path.
 * @returns The dry-run net time in milliseconds, or null when no log exists.
 */
function dryRunNetMs(io: ReportIo, logPath: string | undefined): number | null {
    return logPath !== undefined && io.exists(logPath)
        ? parseDryRunNetMs(io.readFile(logPath))
        : null;
}

/**
 * Summarise one Stryker report against an lcov report and write the artefacts.
 *
 * @param io The arguments and the effects to use.
 * @returns Zero on success, two when a required argument is missing.
 */
export function runSummary(io: ReportIo): number {
    const [reportPath, lcovPath, outDir, logPath] = io.argv;
    if (
        reportPath === undefined ||
        lcovPath === undefined ||
        outDir === undefined
    ) {
        io.error(
            "usage: node mutation-summary.mts <stryker.json> <lcov.info> <out-dir> [run.log]",
        );
        return 2;
    }

    const report = JSON.parse(io.readFile(reportPath)) as MutationReport;
    const lcov = io.readFile(lcovPath);
    const summary = summariseMutation({
        report,
        lcov,
        dryRunNetMs: dryRunNetMs(io, logPath),
    });

    io.mkdir(outDir);
    io.writeFile(io.paths.join(outDir, "module-summary.md"), summary.markdown);
    io.writeFile(io.paths.join(outDir, "survivors.csv"), summary.ledger);

    for (const line of summary.console) {
        io.log(line);
    }
    return 0;
}

/**
 * Render the committed mutation baseline from one Stryker report, its fresh
 * lcov and optional run log.
 *
 * @param io The arguments and the effects to use.
 * @returns Zero on success, two when a required argument is missing.
 */
export function runBaseline(io: ReportIo): number {
    const [reportPath, lcovPath, outPath, logPath] = io.argv;
    if (
        reportPath === undefined ||
        lcovPath === undefined ||
        outPath === undefined
    ) {
        io.error(
            "usage: node mutation-baseline.mts <stryker.json> <lcov.info> <out.md> [run.log]",
        );
        return 2;
    }

    const report = JSON.parse(io.readFile(reportPath)) as MutationReport;
    const markdown = renderMutationBaseline({
        report,
        lcov: io.readFile(lcovPath),
        dryRunNetMs: dryRunNetMs(io, logPath),
    });

    io.writeFile(outPath, markdown);
    io.log(`wrote ${outPath}`);
    return 0;
}

/**
 * Diff two survivor ledgers and print the comparison.
 *
 * @param io The arguments and the effects to use.
 * @returns Zero on success, two when a required argument is missing.
 */
export function runCompare(io: ReportIo): number {
    const [beforePath, afterPath, outDir] = io.argv;
    if (beforePath === undefined || afterPath === undefined) {
        io.error(
            "usage: node mutation-compare.mts <before.json|before.csv> <after.json|after.csv> [out-dir]",
        );
        return 2;
    }

    const beforeText = io.readFile(beforePath);
    const afterText = io.readFile(afterPath);
    const beforeIsReport = beforePath.endsWith(".json");
    const afterIsReport = afterPath.endsWith(".json");
    if (beforeIsReport !== afterIsReport) {
        io.error(
            "compare takes two Stryker report.json files or two survivor CSV ledgers",
        );
        return 2;
    }
    const diff = beforeIsReport
        ? compareMutationReports(
              JSON.parse(beforeText) as MutationReport,
              JSON.parse(afterText) as MutationReport,
          )
        : compareSurvivors(
              parseSurvivorsCsv(beforeText),
              parseSurvivorsCsv(afterText),
          );
    const report = compareReport(diff);

    for (const line of report.console) {
        io.log(line);
    }
    if (outDir !== undefined) {
        io.mkdir(outDir);
        io.writeFile(io.paths.join(outDir, "compare.md"), report.markdown);
    }
    return 0;
}

/**
 * Resolve the base ref to a commit SHA, so every later git call takes a SHA
 * rather than the text the caller supplied.
 *
 * @param io The arguments and the git effect.
 * @returns The resolved SHA, or null after writing the reason.
 */
function resolveBase(io: ChangedIo): string | null {
    const base = io.argv[0];
    if (base === undefined) {
        io.error("usage: node tools/mutation/changed.mts <base-ref>");
        return null;
    }
    if (!SAFE_REF.test(base)) {
        io.error(`invalid base ref: ${base}`);
        return null;
    }
    try {
        return io
            .git([
                "rev-parse",
                "--verify",
                "--end-of-options",
                `${base}^{commit}`,
            ])
            .trim();
    } catch {
        io.error(`unknown base ref: ${base} — fetch it first`);
        return null;
    }
}

/**
 * Mutate the changed modules and fail on a survivor the base did not carry.
 *
 * @param io The repository, scope, arguments and effects to use.
 * @returns Zero when no new survivor appeared, one when one did, two on a
 * usage, ref, baseline or lcov failure, or Stryker's own status.
 */
export function runChanged(io: ChangedIo): number {
    const ref = resolveBase(io);
    if (ref === null) {
        return 2;
    }

    const changedFiles = io
        .git(["diff", "--name-only", "--diff-filter=ACMR", `${ref}...HEAD`])
        .trim()
        .split("\n")
        .filter((file) => file.length > 0);

    const modules = changedModules({
        changedFiles,
        mutate: io.scope.mutate,
    });
    if (modules.length === 0) {
        io.log("changedModules=0");
        return 0;
    }

    let baselineCsv: string;
    try {
        baselineCsv = io.git(["show", `${ref}:${BASELINE}`]);
    } catch {
        io.error(
            `no baseline at ${ref}:${BASELINE} — run the full audit on the base branch and commit the survivor ledger`,
        );
        return 2;
    }

    const lcovPath = io.paths.join(io.root, LCOV_COPY);
    if (!io.exists(lcovPath)) {
        io.error(
            "missing .mutation-testing/lcov.info — run `npm --prefix tools/mutation run mutation:coverage` first",
        );
        return 2;
    }

    const excludedTests = new Set(Object.keys(io.scope.excludedTests));
    const testFiles = selectTestFiles({
        listFiles: () =>
            io.git([
                "ls-files",
                "-co",
                "--exclude-standard",
                "*.test.mts",
                "*.test.ts",
            ]),
        excluded: excludedTests,
    });

    const configPath = io.paths.join(io.root, CHANGED_CONFIG);
    io.writeFile(
        configPath,
        `${JSON.stringify(
            changedRunConfig({
                testFiles,
                modules,
                concurrency: io.concurrency,
            }),
            null,
            4,
        )}\n`,
    );

    const status = io.runStryker(configPath);
    if (status !== 0) {
        io.error(`mutation run failed with status ${status}`);
        return status;
    }

    const report = JSON.parse(
        io.readFile(io.paths.join(io.root, CHANGED_REPORT)),
    ) as MutationReport;
    const summary = summariseMutation({
        report,
        lcov: io.readFile(lcovPath),
    });
    const added = newSurvivors({
        baseline: parseSurvivorsCsv(baselineCsv),
        current: parseSurvivorsCsv(summary.ledger),
        modules,
    });

    for (const survivor of added) {
        io.log(
            `new survivor: ${survivor.file}:${survivor.line} ${survivor.mutator} -> ${survivor.replacement}`,
        );
    }
    io.log(`changedModules=${modules.length} newSurvivors=${added.length}`);
    return added.length === 0 ? 0 : 1;
}
