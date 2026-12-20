// tools/mutation/stryker-config.mts — pure helpers for the consumer-owned
// StrykerJS config: concurrency parsing and tap test-file selection.

export interface MutationScope {
    /** The mutate selectors, `!`-prefixed for exclusions. */
    mutate: string[];
    /** Repo-relative test files the audit does not measure. */
    excludedTests: Record<string, string>;
}

const DEFAULT_CONCURRENCY = 4;

function invalidConcurrency(raw: string): Error {
    return new Error(
        `MUTATION_CONCURRENCY must be a positive integer; got: ${raw}`,
    );
}

/**
 * Parse MUTATION_CONCURRENCY: unset or empty uses the portable default,
 * otherwise a positive safe integer.
 */
export function parseConcurrency(raw: string | undefined): number {
    if (raw === undefined || raw === "") {
        return DEFAULT_CONCURRENCY;
    }
    if (!/^[1-9]\d*$/u.test(raw)) {
        throw invalidConcurrency(raw);
    }
    const concurrency = Number(raw);
    if (!Number.isSafeInteger(concurrency)) {
        throw invalidConcurrency(raw);
    }
    return concurrency;
}

/** Codepoint order; never localeCompare, whose answer depends on the host. */
export function codepointOrder(left: string, right: string): number {
    if (left < right) {
        return -1;
    }
    return left > right ? 1 : 0;
}

/**
 * Select the tap test files: non-empty trimmed paths minus named exclusions,
 * in codepoint order.
 */
export function selectTestFiles({
    gitFiles,
    excludedTests,
}: {
    gitFiles: string;
    excludedTests: ReadonlySet<string>;
}): string[] {
    return gitFiles
        .split("\n")
        .map((file) => file.trim())
        .filter((file) => file.length > 0 && !excludedTests.has(file))
        .sort(codepointOrder);
}
