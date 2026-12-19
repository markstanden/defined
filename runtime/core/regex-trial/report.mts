// core/regex-trial/report.mts — the census output contract.
//
// The census itself is pure (census.mts); this module turns records into the
// stable, diffable lines the trial records. File reads, output, density scoring
// and its budget are injected, so the whole of it is pure and testable without
// touching disk and the shell glue in tools/ stays a one-liner.
//
// Public surface:
//   main(args, deps) — read each named path, write one line per site (or the
//   summary with `--summary`), and return the site count.
//   siteLine(site) — the tab-separated record for one site.
//   summaryLines({ paths, rows, densityMax }) — the `--summary` block, dense
//   rows included.

import {
    analyseRegexSites,
    type RegexDensityScorer,
    type RegexSite,
} from "./census.mts";
import { analyseDetectors, type DetectorFinding } from "./detectors.mts";

/** The effects and the density rule the runner needs, injected. */
export interface ReportDependencies {
    /** Read one repo-relative file as UTF-8 text. */
    readonly readFile: (path: string) => string;
    /** Write one output line. */
    readonly write: (line: string) => void;
    /** Score one static pattern's density; injected from the house rule. */
    readonly density: RegexDensityScorer;
    /** A literal scoring above this is dense. */
    readonly densityMax: number;
}

/** Census the named paths and write the report; returns the site count. */
export function main(
    args: readonly string[],
    deps: ReportDependencies,
): number {
    const summary = args.includes("--summary");
    const detectors = args.includes("--detectors");
    const paths = args.filter((argument) => !argument.startsWith("--"));
    const rows = paths.flatMap((path) =>
        analyseRegexSites({
            path,
            text: deps.readFile(path),
            density: deps.density,
        }),
    );
    let lines: string[];
    if (detectors) {
        lines = analyseDetectors(rows).map(findingLine);
    } else if (summary) {
        lines = summaryLines({
            paths,
            rows,
            densityMax: deps.densityMax,
        });
    } else {
        lines = rows.map(siteLine);
    }
    for (const line of lines) {
        deps.write(line);
    }
    return rows.length;
}

/** The tab-separated record for one candidate finding. */
export function findingLine(finding: DetectorFinding): string {
    return [
        finding.rule,
        `${finding.path}:${finding.line}`,
        finding.evidence,
    ].join("\t");
}

/** The tab-separated record for one site. */
export function siteLine(site: RegexSite): string {
    return [
        `${site.path}:${site.line}`,
        site.form,
        site.interpolated ? "interpolated" : "static",
        site.named ? "named" : "inline",
        site.captures,
        site.density,
        site.alternationWidth,
        oneLine(site.source),
    ].join("\t");
}

/** The `--summary` block: counts, then one row per dense literal. */
export function summaryLines({
    paths,
    rows,
    densityMax,
}: {
    readonly paths: readonly string[];
    readonly rows: readonly RegexSite[];
    readonly densityMax: number;
}): string[] {
    const constructors = (sites: readonly RegexSite[]) =>
        sites.filter((site) => site.form === "constructor").length;
    const interpolated = (sites: readonly RegexSite[]) =>
        sites.filter((site) => site.interpolated).length;
    const dense = rows.filter((site) => site.density > densityMax);
    const shipping = rows.filter((site) => !isTestPath(site.path));
    return [
        `files: ${paths.length}`,
        `sites: ${rows.length}`,
        `literals: ${rows.length - constructors(rows)}`,
        `constructors: ${constructors(rows)}`,
        `interpolated: ${interpolated(rows)}`,
        `named: ${rows.filter((site) => site.named).length}`,
        `shipping sites: ${shipping.length} (constructors: ${constructors(shipping)}, interpolated: ${interpolated(shipping)})`,
        `dense over ${densityMax}: ${dense.length} (inline: ${dense.filter((site) => !site.named).length})`,
        ...dense.map(
            (site) =>
                `${site.path}:${site.line}\t${site.named ? "named" : "inline"}\t${site.density}\t${oneLine(site.source)}`,
        ),
    ];
}

/** Collapse a multi-line constructor source so one site stays one line. */
function oneLine(text: string): string {
    return text.replaceAll("\n", String.raw`\n`).replaceAll("\r", "");
}

/** Whether a path names a test file (the suite's convention). */
function isTestPath(path: string): boolean {
    return /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path);
}
