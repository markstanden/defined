// adapters/process.mts — the ProcessHost port and its node adapter.
//
// Thin wiring only: stderr is the gate's human-readable instrumentation
// channel.

/** The process output capability the gate depends on. */
export interface ProcessHost {
    /** Write a newline-terminated line to stderr. */
    writeStderrLine(input: { line: string }): void;
}

/**
 * Write one newline-terminated line to stderr.
 *
 * @param input The line to write.
 * @param input.line Line text without a trailing newline.
 */
export function writeStderrLine({ line }: { line: string }): void {
    process.stderr.write(`${line}\n`);
}

/** The node-backed ProcessHost adapter. */
export const nodeProcess = { writeStderrLine } satisfies ProcessHost;
