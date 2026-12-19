// core/coverage.mts — shared pure decisions for the coverage steps: normalise
// a report's source path to repo-relative, and format an exact ratio as a
// floored percentage.
//
// Pure: the host path operations `normaliseCoveragePath` needs are passed in
// by the shell, and `formatPercent` is exact integer arithmetic, so both
// ecosystems match and print the same values.

/** Host path operations injected because a pure module cannot import node:path. */
export interface CoveragePathOperations {
    /** True when the path is absolute on the host platform. */
    isAbsolute(path: string): boolean;
    /** The host-relative path from `from` to `to`. */
    relative(from: string, to: string): string;
}

/**
 * A report path as a repo-relative path. A reporter may write `file://`, an
 * absolute path, or a `./`-prefixed one; the source selectors and purity
 * adapter declarations are repo-relative, so every shape is normalised before
 * matching. `coverageRoot` is the package root the report's relative paths are
 * written against; the shell supplies the host path operations.
 */
export function normaliseCoveragePath({
    path: rawPath,
    root,
    coverageRoot = "",
    paths,
}: {
    path: string;
    root: string;
    /** Repo-relative package root the report's relative paths are against. */
    coverageRoot?: string;
    /** Host path operations; the shell supplies node:path. */
    paths: CoveragePathOperations;
}): string {
    const withoutScheme = rawPath.startsWith("file://")
        ? rawPath.slice("file://".length)
        : rawPath;
    if (paths.isAbsolute(withoutScheme)) {
        return paths.relative(root, withoutScheme);
    }
    const relativePath = withoutScheme.startsWith("./")
        ? withoutScheme.slice(2)
        : withoutScheme;
    if (
        coverageRoot === "" ||
        relativePath === coverageRoot ||
        relativePath.startsWith(`${coverageRoot}/`)
    ) {
        return relativePath;
    }
    return `${coverageRoot}/${relativePath}`;
}

/**
 * A percentage from an exact ratio, floored at four decimal places (never
 * rounded up) so a printed value can never read as meeting a minimum the exact
 * comparison failed. Round values keep one decimal ("70.0"); only awkward
 * ratios grow digits ("28.96"). Inputs are non-negative integers — counters,
 * or an exact scaled decimal such as a Cobertura rate expressed as
 * `value / 10^scale`.
 */
export function formatPercent({
    numerator,
    denominator,
}: {
    /** Counted value (an exact non-negative integer). */
    numerator: number | bigint;
    /** Total counted (an exact non-negative integer); 0 reads as "0.0". */
    denominator: number | bigint;
}): string {
    const found = BigInt(denominator);
    if (found === 0n) {
        return "0.0";
    }
    // Ten-thousandths of a percent by exact integer division:
    // (numerator / denominator) * 100 * 10^4.
    const tenThousandths = Number((BigInt(numerator) * 1_000_000n) / found);
    const fixed = (tenThousandths / 10_000).toFixed(4);
    let end = fixed.length;
    while (end > 0 && fixed[end - 1] === "0") {
        end -= 1;
    }
    const trimmed = fixed.slice(0, end);
    return trimmed.endsWith(".") ? `${trimmed}0` : trimmed;
}
