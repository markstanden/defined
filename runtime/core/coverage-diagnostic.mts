// core/coverage-diagnostic.mts — recognise a Node `--test` coverage command
// whose reporter swallowed its test diagnostics, and bound failure output so
// the console names the failing test without flooding the report.

/** Flags a diagnostic rerun adds so Node prints failing-test output. */
const DIAGNOSTIC_FLAGS =
    "--test-reporter=spec --test-reporter-destination=stdout";

/** Marker Node's spec reporter prints before its failing-tests summary. */
const FAILING_TESTS_MARKER = "✖ failing tests:";

/** Lines of diagnostic output kept in a failure notice. */
const TAIL_LINES = 30;

/** Character bound of diagnostic output kept in a failure notice. */
const TAIL_CHARS = 4000;

const QUOTE_CHARS = new Set(['"', "'"]);
const SEGMENT_END_CHARS = new Set([";", "\n"]);
const JOIN_CHARS = new Set(["&", "|"]);

/** The quote state after consuming one command character. */
function quoteAfter({ quote, char }: { quote: string; char: string }): string {
    if (quote === "") {
        return QUOTE_CHARS.has(char) ? char : "";
    }
    return char === quote ? "" : quote;
}

/** The command's final top-level shell segment, ignoring quoted separators. */
function lastShellSegment({ command }: { command: string }): {
    start: number;
    text: string;
} {
    let start = 0;
    let quote = "";
    for (let index = 0; index < command.length; index += 1) {
        const char = command[index]!;
        const quoteState = quoteAfter({ quote, char });
        if (quoteState !== quote) {
            quote = quoteState;
            continue;
        }
        if (quote !== "") {
            continue;
        }
        if (SEGMENT_END_CHARS.has(char)) {
            start = index + 1;
            continue;
        }
        if (JOIN_CHARS.has(char) && command[index + 1] === char) {
            start = index + 2;
            index += 1;
        }
    }
    const raw = command.slice(start);
    const leading = raw.length - raw.trimStart().length;
    return { start: start + leading, text: raw.trim() };
}

/**
 * The command a diagnostic rerun should execute when the original command is
 * recognisably a Node `--test` invocation; null for every other command shape.
 *
 * @param root0 the parameter object
 * @param root0.command the consumer's coverage shell command
 * @returns the command with visible reporter flags inserted after --test, or
 *   null when it is not a recognisable Node --test invocation
 */
export function nodeTestDiagnosticCommand({
    command,
}: {
    command: string;
}): string | null {
    const trimmed = command.trim();
    const segment = lastShellSegment({ command: trimmed });
    if (segment.text === "") {
        return null;
    }
    const tokens = segment.text.split(/\s+/u);
    let index = 0;
    while (index < tokens.length && /^[A-Za-z_]\w*=/u.test(tokens[index]!)) {
        index += 1;
    }
    const program = tokens[index];
    if (
        program === undefined ||
        (program !== "node" && !program.endsWith("/node"))
    ) {
        return null;
    }
    const testFlag = /(?:^|\s)--test(?=\s|$)/u.exec(segment.text);
    if (testFlag === null) {
        return null;
    }
    const insertAt = segment.start + testFlag.index + testFlag[0].length;
    return `${trimmed.slice(0, insertAt)} ${DIAGNOSTIC_FLAGS}${trimmed.slice(insertAt)}`;
}

/** Bounded tail of output text: trimmed non-empty lines, last 30, at most 4000 characters. */
function boundedTail({ text }: { text: string }): string {
    const lines = text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "");
    if (lines.length === 0) {
        return "no output";
    }
    const tail = lines.slice(-TAIL_LINES).join("\n");
    if (tail.length <= TAIL_CHARS) {
        return tail;
    }
    return `...${tail.slice(-(TAIL_CHARS - 3))}`;
}

/**
 * Bounded tail of captured streams, keeping the failure summary at the end of
 * a test reporter's stream.
 *
 * @param root0 the parameter object
 * @param root0.stdout captured stdout
 * @param root0.stderr captured stderr
 * @returns the trimmed tail, or "no output" when both streams are empty
 */
export function diagnosticTail({
    stdout,
    stderr,
}: {
    stdout: string;
    stderr: string;
}): string {
    return boundedTail({ text: [stderr, stdout].join("\n") });
}

/**
 * Bounded failure output for the console: when Node's spec reporter printed a
 * failing-tests summary, keep only that block; otherwise keep the bounded tail.
 *
 * @param root0 the parameter object
 * @param root0.stdout captured stdout from the failed command
 * @param root0.stderr captured stderr from the failed command
 * @returns the trimmed failing block or bounded tail, or "no output" when both streams are empty
 */
export function failureOutputTail({
    stdout,
    stderr,
}: {
    stdout: string;
    stderr: string;
}): string {
    const text = [stderr, stdout].join("\n");
    const lines = text.split("\n");
    const marker = lines.findIndex(
        (line) => line.trim() === FAILING_TESTS_MARKER,
    );
    return marker === -1
        ? diagnosticTail({ stdout, stderr })
        : boundedTail({ text: lines.slice(marker).join("\n") });
}
