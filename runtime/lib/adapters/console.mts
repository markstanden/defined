// adapters/console.mts — the ConsoleHost port and its node adapter.
//
// Thin wiring only: one message line to stdout or stderr, with the terminator
// supplied by console itself.

/** The console capability the gate depends on. */
export interface ConsoleHost {
    /** Write one line to stdout. */
    log(input: { line: string }): void;
    /** Write one line to stderr. */
    error(input: { line: string }): void;
}

/**
 * Write one line to stdout.
 *
 * @param input The line to write.
 * @param input.line Line text without a trailing newline.
 */
export function log({ line }: { line: string }): void {
    console.log(line);
}

/**
 * Write one line to stderr.
 *
 * @param input The line to write.
 * @param input.line Line text without a trailing newline.
 */
export function error({ line }: { line: string }): void {
    console.error(line);
}

/** The console-backed ConsoleHost adapter. */
export const nodeConsole = { log, error } satisfies ConsoleHost;
