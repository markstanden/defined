// adapters/process.mts — the ProcessHost port and its node adapter.
//
// Thin wiring only: stdout/stderr lines, working directory, argv, pid, exit
// code and signal registration are the process capability the orchestrator
// depends on.

/** The process capability the gate depends on. */
export interface ProcessHost {
    /** Write a newline-terminated line to stderr. */
    writeStderrLine(input: { line: string }): void;
    /** Write a newline-terminated line to stdout. */
    writeStdoutLine(input: { line: string }): void;
    /** The process working directory. */
    cwd(): string;
    /** The process argument vector, in order. */
    argv(): readonly string[];
    /** The process identifier. */
    pid(): number;
    /** Set the status the process will exit with. */
    setExitCode(input: { code: number }): void;
    /** Register a listener for one process signal. */
    onSignal(input: { signal: NodeJS.Signals; listener: () => void }): void;
    /** Remove a previously registered signal listener. */
    offSignal(input: { signal: NodeJS.Signals; listener: () => void }): void;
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

/**
 * Write one newline-terminated line to stdout.
 *
 * @param input The line to write.
 * @param input.line Line text without a trailing newline.
 */
export function writeStdoutLine({ line }: { line: string }): void {
    process.stdout.write(`${line}\n`);
}

/**
 * Read the process working directory.
 *
 * @returns The current working directory.
 */
export function cwd(): string {
    return process.cwd();
}

/**
 * Read the process argument vector.
 *
 * @returns A copy of the current process arguments.
 */
export function argv(): readonly string[] {
    return [...process.argv];
}

/**
 * Read the process identifier.
 *
 * @returns The current process id.
 */
export function pid(): number {
    return process.pid;
}

/**
 * Set the status the process will exit with.
 *
 * @param input The exit status to record.
 * @param input.code The shell exit code.
 */
export function setExitCode({ code }: { code: number }): void {
    process.exitCode = code;
}

/**
 * Register a listener for one process signal.
 *
 * @param input The signal and listener.
 * @param input.signal The signal to observe.
 * @param input.listener The callback to invoke.
 */
export function onSignal({
    signal,
    listener,
}: {
    signal: NodeJS.Signals;
    listener: () => void;
}): void {
    process.on(signal, listener);
}

/**
 * Remove a process signal listener.
 *
 * @param input The signal and listener.
 * @param input.signal The signal to stop observing.
 * @param input.listener The callback to remove.
 */
export function offSignal({
    signal,
    listener,
}: {
    signal: NodeJS.Signals;
    listener: () => void;
}): void {
    process.off(signal, listener);
}

/** The node-backed ProcessHost adapter. */
export const nodeProcess = {
    writeStderrLine,
    writeStdoutLine,
    cwd,
    argv,
    pid,
    setExitCode,
    onSignal,
    offSignal,
} satisfies ProcessHost;
