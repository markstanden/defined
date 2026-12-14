// mutation-report.mts — the pure half of the mutation audit's summary and
// compare commands. No filesystem, no Stryker: report data and text in, data
// out, so the CSV, lcov and log parsing can be tested without a mutation run.
//
// Audit-only: nothing here is imported by the gate, and no score enters
// `.defined.json`. A survivor is a work-list row, never a threshold.

/** One Stryker mutant, narrowed to the fields the audit reads. */
export interface Mutant {
    /** Stryker's mutator name, e.g. `ConditionalExpression`. */
    mutatorName: string;
    /** The replacement text the mutant applies. */
    replacement: string;
    /** `Killed`, `Survived`, `Timeout`, `NoCoverage` or a runtime status. */
    status: string;
    /** Test ids Stryker reports as reaching this mutant, when present. */
    coveredBy?: readonly string[];
    /** The mutant's source location. */
    location: { start: { line: number; column: number } };
}

/** One test Stryker reports inside a test file. */
export interface MutationTest {
    /** Stable test id referenced by `coveredBy`. */
    readonly id?: string;
    /** Test name for display. */
    readonly name?: string;
}

/** One test file in a Stryker JSON report. */
export interface MutationTestFile {
    /** Tests Stryker executed from this file. */
    readonly tests?: readonly MutationTest[];
}

/** A Stryker JSON report, narrowed to the files and mutants the audit reads. */
export interface MutationReport {
    /** One entry per mutated source file. */
    files: Record<string, { mutants: Mutant[] }>;
    /** Test files Stryker executed, keyed by repo-relative path. */
    testFiles?: Record<string, MutationTestFile>;
}

/** Timeout-mutant `coveredBy` fan-out statistics. */
export interface FanOut {
    /** Number of timeout mutants measured. */
    count: number;
    /** Median number of covering test files. */
    median: number;
    /** Nearest-rank 90th percentile of covering test files. */
    p90: number;
    /** Largest covering test-file count. */
    max: number;
}

/** One mutant that changed between a survivor and a timeout. */
export interface MutantConversion {
    /** Repo-relative source file. */
    file: string;
    /** 1-based source line. */
    line: number;
    /** 1-based source column. */
    column: number;
    /** Stryker mutator name. */
    mutator: string;
    /** The replacement text, unescaped. */
    replacement: string;
    /** Status before the change. */
    from: string;
    /** Status after the change. */
    to: string;
}

/** A report comparison: survivor churn plus timeout conversions. */
export interface ReportDiff extends SurvivorDiff {
    /** Survivor/timeout status conversions, not removals or additions. */
    conversions: MutantConversion[];
}

/** One module's share of the audit. */
export interface ModuleRow {
    /** Repo-relative source file. */
    file: string;
    /** Total mutants in the module. */
    mutants: number;
    /** Mutants a test killed. */
    killed: number;
    /** Mutants every test let through. */
    survived: number;
    /** Mutants that exhausted the timeout budget. */
    timeout: number;
    /** Mutants no selected test reached. */
    noCoverage: number;
    /** Distinct lines carrying a survivor. */
    survivorLines: number;
    /** Survivor lines marked hit in the coverage report. */
    coveredSurvivorLines: number;
    /** Stryker's percentage, timeouts counted as killed, two decimals. */
    score: string;
    /** The percentage over covered mutants only, two decimals. */
    coveredScore: string;
}

/** One audit's totals and the artefacts derived from them. */
export interface MutationSummary {
    /** Per-module rows, most survivors first. */
    rows: ModuleRow[];
    /** Whole-audit counts. */
    totals: {
        mutants: number;
        killed: number;
        survived: number;
        timeout: number;
        noCoverage: number;
    };
    /** Mutant counts by status. */
    mutantsByStatus: Record<string, number>;
    /** Survived-mutant counts by mutator name, descending. */
    survivorsByMutator: Record<string, number>;
    /** Test files that passed but cover no mutant. */
    notCoveringTests: string[];
    /** Timeout mutants' `coveredBy` fan-out, or null when none timed out. */
    timeoutFanOut: FanOut | null;
    /** The survivor/no-coverage ledger, header included, as CSV. */
    ledger: string;
    /** The module table as markdown. */
    markdown: string;
    /** The console report, one line per entry. */
    console: string[];
}

/** One survivor ledger row, as the summary writes it. */
export interface Survivor {
    /** Repo-relative source file. */
    file: string;
    /** 1-based source line. */
    line: number;
    /** 1-based source column. */
    column: number;
    /** `Survived` or `NoCoverage`. */
    status: string;
    /** Stryker mutator name. */
    mutator: string;
    /** The replacement text, unescaped. */
    replacement: string;
}

/** What two survivor ledgers say about one audit against another. */
export interface SurvivorDiff {
    /** In the after ledger, absent from the before ledger. */
    added: Survivor[];
    /** In the before ledger, absent from the after ledger. */
    removed: Survivor[];
    /** Rows present in both, by file + mutator + replacement. */
    unchanged: number;
}

/** Codepoint order; never `localeCompare`, whose answer depends on the host. */
export function codepointOrder(left: string, right: string): number {
    if (left < right) {
        return -1;
    }
    return left > right ? 1 : 0;
}

/** A percentage rounded to two decimals; zero when the denominator is zero. */
function percent(numerator: number, denominator: number): number {
    return denominator === 0 ? 0 : (numerator / denominator) * 100;
}

/** A CSV field with quotes doubled and a newline rendered literally. */
function csvField(value: string): string {
    return value
        .replaceAll('"', '""')
        .replaceAll("\r\n", String.raw`\n`)
        .replaceAll("\n", String.raw`\n`);
}

/**
 * Line hits per source file, parsed from an lcov report.
 *
 * A repeated record for one file keeps the larger hit count, matching the
 * gate's own duplicate-record handling.
 *
 * @param lcov The report's bytes.
 * @returns One hit map per `SF:` record, keyed by the report's path.
 */
export function lineHitsFromLcov(
    lcov: string,
): Map<string, Map<number, number>> {
    const hits = new Map<string, Map<number, number>>();
    let current: Map<number, number> | null = null;
    for (const line of lcov.split("\n")) {
        const sf = /^SF:(.+)$/u.exec(line);
        if (sf !== null) {
            current = hits.get(sf[1]!) ?? new Map();
            hits.set(sf[1]!, current);
            continue;
        }
        if (line === "end_of_record") {
            current = null;
            continue;
        }
        const da = /^DA:(\d+),(\d+)/u.exec(line);
        if (da !== null && current !== null) {
            const number = Number(da[1]);
            current.set(
                number,
                Math.max(current.get(number) ?? 0, Number(da[2])),
            );
        }
    }
    return hits;
}

/** One module's row from its mutants and line hits. */
function moduleRow(
    file: string,
    mutants: readonly Mutant[],
    fileHits: ReadonlyMap<number, number>,
): ModuleRow {
    const count = (status: string) =>
        mutants.filter((mutant) => mutant.status === status).length;
    const killed = count("Killed");
    const timeout = count("Timeout");
    const survived = count("Survived");
    const total = mutants.length;
    const survivorLines = new Set(
        mutants
            .filter((mutant) => mutant.status === "Survived")
            .map((mutant) => mutant.location.start.line),
    );
    const coveredSurvivorLines = [...survivorLines].filter(
        (line) => (fileHits.get(line) ?? 0) > 0,
    ).length;
    return {
        file,
        mutants: total,
        killed,
        survived,
        timeout,
        noCoverage: count("NoCoverage"),
        survivorLines: survivorLines.size,
        coveredSurvivorLines,
        score: percent(killed + timeout, total).toFixed(2),
        coveredScore: percent(
            killed + timeout,
            killed + timeout + survived,
        ).toFixed(2),
    };
}

/** Median and nearest-rank p90/max for a list of fan-out counts. */
function fanOutOf(values: readonly number[]): FanOut | null {
    if (values.length === 0) {
        return null;
    }
    const sorted = [...values].sort((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);
    const median =
        sorted.length % 2 === 0
            ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
            : (sorted[middle] ?? 0);
    const p90Index = Math.max(0, Math.ceil(sorted.length * 0.9) - 1);
    return {
        count: sorted.length,
        median,
        p90: sorted[p90Index] ?? 0,
        max: sorted.at(-1) ?? 0,
    };
}

/** Every test id Stryker reports as covering at least one mutant. */
function coveredTestIds(report: MutationReport): Set<string> {
    const covered = new Set<string>();
    for (const data of Object.values(report.files)) {
        for (const mutant of data.mutants) {
            for (const id of mutant.coveredBy ?? []) {
                covered.add(id);
            }
        }
    }
    return covered;
}

/** Test files Stryker executed that cover no mutated file. */
function findNotCoveringTests(report: MutationReport): string[] {
    const covered = coveredTestIds(report);
    return Object.entries(report.testFiles ?? {})
        .filter(([, data]) => {
            const tests = data.tests ?? [];
            return (
                tests.length > 0 &&
                tests.every(
                    (test) => test.id === undefined || !covered.has(test.id),
                )
            );
        })
        .map(([file]) => file)
        .sort(codepointOrder);
}

/** The module table as markdown. */
function summaryMarkdown(
    rows: readonly ModuleRow[],
    dryRunNetMs: number | null,
    notCoveringTests: readonly string[],
    timeoutFanOut: FanOut | null,
): string {
    const sum = (key: keyof ModuleRow) =>
        rows.reduce((acc, row) => acc + Number(row[key]), 0);
    const total = sum("mutants");
    const killed = sum("killed");
    const survived = sum("survived");
    const timeout = sum("timeout");
    const noCoverage = sum("noCoverage");
    const totalScore = percent(killed + timeout, total);
    const coveredScore = percent(killed + timeout, killed + timeout + survived);
    const strictScore = percent(killed, total);

    const lines: string[] = [];
    if (dryRunNetMs !== null) {
        lines.push(
            `Dry-run net: ${dryRunNetMs.toFixed(0)} ms (the timeout comparison input).`,
            "",
        );
    }
    lines.push(
        "| Module | Mutants | Killed | Survived | Timeout | No cov | Score | Covered | Survivor lines | Covered survivor lines |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    );
    for (const row of rows) {
        lines.push(
            `| \`${row.file}\` | ${row.mutants} | ${row.killed} | ${row.survived} | ${row.timeout} | ${row.noCoverage} | ${row.score}% | ${row.coveredScore}% | ${row.survivorLines} | ${row.coveredSurvivorLines} |`,
        );
    }
    lines.push(
        `| **All** | **${total}** | **${killed}** | **${survived}** | **${timeout}** | **${noCoverage}** | **${totalScore.toFixed(2)}%** | **${coveredScore.toFixed(2)}%** | — | — |`,
        "",
        `Strict kills (timeouts excluded): **${strictScore.toFixed(2)}%** (killed/total).`,
    );
    if (timeoutFanOut !== null) {
        lines.push(
            `Timeout coveredBy fan-out: median **${timeoutFanOut.median}**, p90 **${timeoutFanOut.p90}**, max ${timeoutFanOut.max} (n=${timeoutFanOut.count}).`,
        );
    }
    if (notCoveringTests.length > 0) {
        const files = notCoveringTests
            .map((file) => `\`${file}\``)
            .join(", ");
        lines.push(
            `Tests covering no mutants (NotCovering): **${notCoveringTests.length}** — ${files}.`,
        );
    }
    return lines.join("\n") + "\n";
}

/** The console report: totals, statuses, top modules and mutator families. */
function summaryConsole({
    rows,
    totals,
    dryRunNetMs,
    mutantsByStatus,
    survivorsByMutator,
    notCoveringTests,
    timeoutFanOut,
}: {
    rows: readonly ModuleRow[];
    totals: MutationSummary["totals"];
    dryRunNetMs: number | null;
    mutantsByStatus: Readonly<Record<string, number>>;
    survivorsByMutator: Readonly<Record<string, number>>;
    notCoveringTests: readonly string[];
    timeoutFanOut: FanOut | null;
}): string[] {
    const mutators = Object.entries(survivorsByMutator).sort(
        (left, right) =>
            right[1] - left[1] || codepointOrder(left[0], right[0]),
    );
    const mutatorCounts = mutators
        .map(([name, count]) => `${name}:${count}`)
        .join(" ");
    const lines = [
        `total=${totals.mutants} killed=${totals.killed} survived=${totals.survived} timeout=${totals.timeout} noCoverage=${totals.noCoverage} strict=${percent(totals.killed, totals.mutants).toFixed(2)}%`,
    ];
    if (dryRunNetMs !== null) {
        lines.push(`dryRunNetMs=${dryRunNetMs.toFixed(0)}`);
    }
    if (timeoutFanOut !== null) {
        lines.push(
            `timeoutFanOut=median=${timeoutFanOut.median} p90=${timeoutFanOut.p90} max=${timeoutFanOut.max} n=${timeoutFanOut.count}`,
        );
    }
    if (notCoveringTests.length > 0) {
        lines.push(`notCoveringTests=${notCoveringTests.join(",")}`);
    }
    lines.push(
        `statuses: ${JSON.stringify(mutantsByStatus)}`,
        "top modules by survivors:",
        ...rows
            .slice(0, 12)
            .map(
                (row) =>
                    `  ${String(row.survived).padStart(4)} ${row.score.padStart(6)}% ${row.file}`,
            ),
        `survivors by mutator: ${mutatorCounts}`,
    );
    return lines;
}

/**
 * Count one mutant and append its ledger row when it survived or was not
 * covered.
 *
 * @param input The mutant, its file and the accumulators to update.
 * @param input.file The repo-relative source file.
 * @param input.mutant The mutant to record.
 * @param input.ledgerRows The ledger rows being built.
 * @param input.mutantsByStatus Status counts being built.
 * @param input.survivorsByMutator Survivor counts by mutator being built.
 */
function recordMutant({
    file,
    mutant,
    ledgerRows,
    mutantsByStatus,
    survivorsByMutator,
}: {
    file: string;
    mutant: Mutant;
    ledgerRows: string[];
    mutantsByStatus: Record<string, number>;
    survivorsByMutator: Record<string, number>;
}): void {
    mutantsByStatus[mutant.status] = (mutantsByStatus[mutant.status] ?? 0) + 1;
    if (mutant.status === "Survived") {
        survivorsByMutator[mutant.mutatorName] =
            (survivorsByMutator[mutant.mutatorName] ?? 0) + 1;
    }
    if (mutant.status === "Survived" || mutant.status === "NoCoverage") {
        ledgerRows.push(
            `${file},${mutant.location.start.line},${mutant.location.start.column},${mutant.status},${mutant.mutatorName},"${csvField(mutant.replacement)}"`,
        );
    }
}

/**
 * Build the audit summary from a Stryker report and a fresh lcov report.
 *
 * The lcov input is what makes the "covered survivor" column honest: a
 * survivor on an uncovered line is a selection gap, not an assertion gap.
 *
 * @param options The report data, the lcov text and the optional dry-run time.
 * @param options.report The parsed Stryker report.
 * @param options.lcov The fresh lcov report.
 * @param options.dryRunNetMs The dry run's net time, for timeout comparison.
 * @returns Rows, totals, the ledger and the rendered reports.
 */
export function summariseMutation({
    report,
    lcov,
    dryRunNetMs = null,
}: {
    report: MutationReport;
    lcov: string;
    dryRunNetMs?: number | null;
}): MutationSummary {
    const hits = lineHitsFromLcov(lcov);
    const rows: ModuleRow[] = [];
    const ledgerRows: string[] = [
        "file,line,column,status,mutator,replacement",
    ];
    const mutantsByStatus: Record<string, number> = {};
    const survivorsByMutator: Record<string, number> = {};
    const timeoutCoveredBy: number[] = [];

    for (const [file, data] of Object.entries(report.files)) {
        for (const mutant of data.mutants) {
            if (mutant.status === "Timeout") {
                timeoutCoveredBy.push(mutant.coveredBy?.length ?? 0);
            }
            recordMutant({
                file,
                mutant,
                ledgerRows,
                mutantsByStatus,
                survivorsByMutator,
            });
        }
        rows.push(moduleRow(file, data.mutants, hits.get(file) ?? new Map()));
    }

    rows.sort(
        (left, right) =>
            right.survived - left.survived ||
            codepointOrder(left.file, right.file),
    );
    const sum = (key: keyof ModuleRow) =>
        rows.reduce((acc, row) => acc + Number(row[key]), 0);
    const totals = {
        mutants: sum("mutants"),
        killed: sum("killed"),
        survived: sum("survived"),
        timeout: sum("timeout"),
        noCoverage: sum("noCoverage"),
    };

    const notCoveringTests = findNotCoveringTests(report);
    const timeoutFanOut = fanOutOf(timeoutCoveredBy);
    return {
        rows,
        totals,
        mutantsByStatus,
        survivorsByMutator,
        notCoveringTests,
        timeoutFanOut,
        ledger: ledgerRows.join("\n") + "\n",
        markdown: summaryMarkdown(
            rows,
            dryRunNetMs,
            notCoveringTests,
            timeoutFanOut,
        ),
        console: summaryConsole({
            rows,
            totals,
            dryRunNetMs,
            mutantsByStatus,
            survivorsByMutator,
            notCoveringTests,
            timeoutFanOut,
        }),
    };
}

/** One CSV record, RFC 4180 quoting (`""` escapes, quoted commas). */
function csvFields(line: string): string[] {
    const fields: string[] = [];
    let field = "";
    let quoted = false;
    let index = 0;
    while (index < line.length) {
        const char = line[index] as string;
        if (char === '"' && quoted && line[index + 1] === '"') {
            field += '"';
            index += 2;
            continue;
        }
        if (char === '"') {
            quoted = !quoted;
            index += 1;
            continue;
        }
        if (char === "," && !quoted) {
            fields.push(field);
            field = "";
            index += 1;
            continue;
        }
        field += char;
        index += 1;
    }
    fields.push(field);
    return fields;
}

/** The ledger identity: a moved line is the same mutant, a changed one is not. */
export function survivorKey(survivor: Survivor): string {
    return `${survivor.file}\u0000${survivor.mutator}\u0000${survivor.replacement}`;
}

/**
 * Parse a `survivors.csv` ledger. The header row is skipped; a malformed row
 * is skipped rather than failing the comparison, because the ledger is an
 * audit artefact, not a contract input.
 *
 * @param text The ledger's bytes.
 * @returns Every row with the six expected fields, in file order.
 */
export function parseSurvivorsCsv(text: string): Survivor[] {
    const rows: Survivor[] = [];
    for (const line of text.split(/\r?\n/u).slice(1)) {
        if (line.trim() === "") {
            continue;
        }
        const [file, lineNumber, column, status, mutator, replacement] =
            csvFields(line);
        if (
            file === undefined ||
            lineNumber === undefined ||
            column === undefined ||
            status === undefined ||
            mutator === undefined ||
            replacement === undefined
        ) {
            continue;
        }
        rows.push({
            file,
            line: Number(lineNumber),
            column: Number(column),
            status,
            mutator,
            replacement,
        });
    }
    return rows;
}

/** Survivors grouped by identity, in ledger order. */
function countByKey(survivors: readonly Survivor[]): Map<string, Survivor[]> {
    const groups = new Map<string, Survivor[]>();
    for (const survivor of survivors) {
        const key = survivorKey(survivor);
        const group = groups.get(key);
        if (group === undefined) {
            groups.set(key, [survivor]);
        } else {
            group.push(survivor);
        }
    }
    return groups;
}

/**
 * Diff two survivor ledgers by file + mutator + replacement. Line and column
 * are display only: a refactor that moves a surviving mutant has not fixed it.
 * The identity is counted, not set-matched, so two identical mutants are two
 * survivors and removing one still shows a removal.
 *
 * @param before The earlier ledger.
 * @param after The later ledger.
 * @returns The added, removed and unchanged counts.
 */
export function compareSurvivors(
    before: readonly Survivor[],
    after: readonly Survivor[],
): SurvivorDiff {
    const beforeCounts = countByKey(before);
    const afterCounts = countByKey(after);
    const added: Survivor[] = [];
    const removed: Survivor[] = [];
    let unchanged = 0;
    for (const [key, group] of afterCounts) {
        const prior = beforeCounts.get(key)?.length ?? 0;
        added.push(...group.slice(prior));
        unchanged += Math.min(prior, group.length);
    }
    for (const [key, group] of beforeCounts) {
        const later = afterCounts.get(key)?.length ?? 0;
        removed.push(...group.slice(later));
    }
    return { added, removed, unchanged };
}

/** The survivor ledger rows carried by one Stryker report. */
function reportSurvivors(report: MutationReport): Survivor[] {
    const rows: Survivor[] = [];
    for (const [file, data] of Object.entries(report.files)) {
        for (const mutant of data.mutants) {
            if (
                mutant.status === "Survived" ||
                mutant.status === "NoCoverage"
            ) {
                rows.push({
                    file,
                    line: mutant.location.start.line,
                    column: mutant.location.start.column,
                    status: mutant.status,
                    mutator: mutant.mutatorName,
                    replacement: mutant.replacement,
                });
            }
        }
    }
    return rows;
}

/** Timeout mutants grouped by their survivor identity. */
function timeoutsByKey(report: MutationReport): Map<string, Mutant[]> {
    const groups = new Map<string, Mutant[]>();
    for (const [file, data] of Object.entries(report.files)) {
        for (const mutant of data.mutants) {
            if (mutant.status !== "Timeout") {
                continue;
            }
            const key = survivorKey({
                file,
                line: mutant.location.start.line,
                column: mutant.location.start.column,
                status: mutant.status,
                mutator: mutant.mutatorName,
                replacement: mutant.replacement,
            });
            const group = groups.get(key);
            if (group === undefined) {
                groups.set(key, [mutant]);
            } else {
                group.push(mutant);
            }
        }
    }
    return groups;
}

/** Build one conversion row from a survivor identity and a timeout mutant. */
function conversionRow({
    file,
    line,
    column,
    survivor,
    from,
    to,
}: {
    file: string;
    line: number;
    column: number;
    survivor: Survivor;
    from: string;
    to: string;
}): MutantConversion {
    return {
        file,
        line,
        column,
        mutator: survivor.mutator,
        replacement: survivor.replacement,
        from,
        to,
    };
}

/**
 * Compare two Stryker JSON reports. A survivor that became a timeout (or a
 * timeout that finished as a survivor) is a conversion, not a removal or new
 * survivor, because the ledger format cannot express the timeout status.
 *
 * @param before The earlier Stryker report.
 * @param after The later Stryker report.
 * @returns The survivor churn plus status conversions.
 */
export function compareMutationReports(
    before: MutationReport,
    after: MutationReport,
): ReportDiff {
    const diff = compareSurvivors(
        reportSurvivors(before),
        reportSurvivors(after),
    );
    const afterTimeouts = timeoutsByKey(after);
    const beforeTimeouts = timeoutsByKey(before);
    const conversions: MutantConversion[] = [];
    const removed = diff.removed.filter((survivor) => {
        const queue = afterTimeouts.get(survivorKey(survivor));
        const timeout = queue?.shift();
        if (timeout === undefined) {
            return true;
        }
        conversions.push(
            conversionRow({
                file: survivor.file,
                line: timeout.location.start.line,
                column: timeout.location.start.column,
                survivor,
                from: survivor.status,
                to: timeout.status,
            }),
        );
        return false;
    });
    const added = diff.added.filter((survivor) => {
        const queue = beforeTimeouts.get(survivorKey(survivor));
        const timeout = queue?.shift();
        if (timeout === undefined) {
            return true;
        }
        conversions.push(
            conversionRow({
                file: survivor.file,
                line: survivor.line,
                column: survivor.column,
                survivor,
                from: timeout.status,
                to: survivor.status,
            }),
        );
        return false;
    });
    return { added, removed, unchanged: diff.unchanged, conversions };
}

/**
 * The dry run's net time in milliseconds, from a teed Stryker log.
 *
 * @param log The run log, ANSI codes included.
 * @returns The net milliseconds, or null when the line is absent.
 */
export function parseDryRunNetMs(log: string): number | null {
    const match = /net (\d+(?:\.\d+)?) ms/u.exec(log);
    return match === null ? null : Number(match[1]);
}

/** One module's churn between two ledgers. */
export interface CompareRow {
    /** Repo-relative source file. */
    file: string;
    /** Survivors in the after ledger, absent from the before ledger. */
    added: number;
    /** Survivors in the before ledger, absent from the after ledger. */
    removed: number;
    /** Survivor/timeout conversions in this module. */
    converted: number;
}

/** The compare report, grouped by module and ready to print. */
export interface CompareReport {
    /** Per-module churn, largest total churn first. */
    rows: CompareRow[];
    /** The whole-diff totals. */
    totals: {
        added: number;
        removed: number;
        unchanged: number;
        converted: number;
    };
    /** The comparison as markdown. */
    markdown: string;
    /** The comparison as console lines. */
    console: string[];
}

/**
 * Render a survivor diff as per-module churn. A moved survivor is unchanged;
 * a changed replacement is one removal and one addition.
 *
 * @param diff The compared ledgers.
 * @returns The grouped rows, totals and rendered reports.
 */
export function compareReport(
    diff: SurvivorDiff & { conversions?: readonly MutantConversion[] },
): CompareReport {
    const conversions = diff.conversions ?? [];
    const rows = new Map<string, CompareRow>();
    const row = (file: string): CompareRow => {
        const existing = rows.get(file);
        if (existing !== undefined) {
            return existing;
        }
        const created = { file, added: 0, removed: 0, converted: 0 };
        rows.set(file, created);
        return created;
    };
    for (const survivor of diff.added) {
        row(survivor.file).added += 1;
    }
    for (const survivor of diff.removed) {
        row(survivor.file).removed += 1;
    }
    for (const conversion of conversions) {
        row(conversion.file).converted += 1;
    }
    const ordered = [...rows.values()].sort(
        (left, right) =>
            right.added +
                right.removed +
                right.converted -
                (left.added + left.removed + left.converted) ||
            codepointOrder(left.file, right.file),
    );
    const conversionLines = conversions.map((entry) => {
        const replacement = entry.replacement.replaceAll("\n", "\\n");
        return `- \`${entry.file}:${entry.line}\` ${entry.from} → ${entry.to} \`${entry.mutator}\` → \`${replacement}\``;
    });
    const markdown =
        [
            "| Module | Added | Removed | Converted |",
            "| --- | ---: | ---: | ---: |",
            ...ordered.map(
                (entry) =>
                    `| \`${entry.file}\` | ${entry.added} | ${entry.removed} | ${entry.converted} |`,
            ),
            `| **All** | **${diff.added.length}** | **${diff.removed.length}** | **${conversions.length}** |`,
            "",
            `Unchanged survivors: **${diff.unchanged}**.`,
            ...(conversionLines.length > 0
                ? ["", "## Conversions", "", ...conversionLines]
                : []),
        ].join("\n") + "\n";
    return {
        rows: ordered,
        totals: {
            added: diff.added.length,
            removed: diff.removed.length,
            unchanged: diff.unchanged,
            converted: conversions.length,
        },
        markdown,
        console: [
            `added=${diff.added.length} removed=${diff.removed.length} unchanged=${diff.unchanged} converted=${conversions.length}`,
            ...ordered.map(
                (entry) =>
                    `  +${entry.added} -${entry.removed}${entry.converted > 0 ? ` ~${entry.converted}` : ""} ${entry.file}`,
            ),
        ],
    };
}
