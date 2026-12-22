// lib/proc.mts — asynchronous child-process execution for gate steps.
//
// Replaces the old spawnSync wrapper (issue #69): spawn + stream capture, so a
// long-running child never blocks the scheduler. Supports a per-command
// timeout, cooperative cancellation (AbortSignal) and bounded in-memory
// capture that keeps the head and tail of each stream — a failure summary at
// the end survives — and flags truncation explicitly.
//
// A child is spawned detached as its own process group and terminated as a
// group, so a timeout or cancellation takes any descendants with it. Missing
// binaries still throw loudly (naming the binary): per the no-optional-tier
// policy a tool the image should contain must exist, and its absence is a
// Containerfile problem, not a soft failure. Every other outcome — nonzero
// exit, signal, timeout, cancellation, truncation — is returned, never thrown.
//
// The spawn function is injectable so tests drive timeout, cancellation and
// capture deterministically, without real sleeps.

import { spawn, type ChildProcess } from "node:child_process";

import { createCapture } from "./capture.mts";
import { startError } from "./proc-errors.mts";

/** Per-stream in-memory capture cap in bytes; output beyond it is elided. */
export const DEFAULT_MAX_OUTPUT_BYTES = 1_048_576;

export interface CommandResult {
    /** Process exit code; null when signalled or never exited (a spawn error). */
    status: number | null;
    /** Everything the child wrote to stdout, bounded (see `truncated`). */
    stdout: string;
    /** Everything the child wrote to stderr, bounded (see `truncated`). */
    stderr: string;
    /** The signal that terminated the child, or null on a normal exit. */
    signal: NodeJS.Signals | null;
    /** True when the child was killed because its configured timeout elapsed. */
    timedOut: boolean;
    /** True when the child was killed because the caller aborted it. */
    cancelled: boolean;
    /** True when either stream exceeded the cap; its text keeps head + tail. */
    truncated: boolean;
}

// Why use adapter-surface here: pure helper building the git child environment for fixture spawns beside the process adapter
/**
 * A child environment for git fixtures: the supplied environment without the
 * lent scratch git context, so a fixture repository is not hijacked by a
 * read-only verify's `GIT_DIR`/`GIT_WORK_TREE`/`GIT_OPTIONAL_LOCKS`.
 *
 * @param input The environment to clean.
 * @param input.env The environment to clean (e.g. an env adapter snapshot).
 * @returns A copy with the three lent variables removed.
 */
export function fixtureGitEnv({
    env,
}: {
    env: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
    const cleaned = { ...env };
    delete cleaned.GIT_DIR;
    delete cleaned.GIT_WORK_TREE;
    delete cleaned.GIT_OPTIONAL_LOCKS;
    return cleaned;
}

/** The injectable spawn seam; production uses node:child_process's `spawn`. */
export type SpawnFn = typeof spawn;

export interface RunOptions {
    /** Executable to run; a bare name resolves on PATH. */
    cmd: string;
    /** Argument vector; never shell-interpolated. */
    args?: string[];
    /** Working directory; omitted inherits the parent's. */
    cwd?: string;
    /** Full child environment; omitted inherits the parent's. */
    env?: NodeJS.ProcessEnv;
    /** Hard timeout in ms; when it fires the whole process group is killed. */
    timeoutMs?: number;
    /** Cooperative cancellation; aborting kills the whole process group. */
    signal?: AbortSignal;
    /** Per-stream capture cap in bytes (default DEFAULT_MAX_OUTPUT_BYTES). */
    maxOutputBytes?: number;
}

/**
 * Kill a child and its descendants: signal the whole process group the
 * detached child leads, falling back to the child itself when the group signal
 * fails (no pid, or the group is already gone).
 */
function terminate(child: ChildProcess): void {
    if (typeof child.pid === "number" && signalGroup(child.pid)) {
        return;
    }
    child.kill("SIGKILL");
}

/** Send SIGKILL to a process group; false when it could not be signalled. */
function signalGroup(pid: number): boolean {
    try {
        process.kill(-pid, "SIGKILL");
        return true;
    } catch {
        return false;
    }
}

/** Resolve/reject hooks for one run, plus the knobs its child needs. */
interface Settle {
    child: ChildProcess;
    cmd: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    maxOutputBytes: number;
    resolve: (result: CommandResult) => void;
    reject: (err: Error) => void;
}

/**
 * Wire one spawned child to a promise: capture its streams, apply the timeout
 * and cancellation handlers, and resolve on close (or reject on a spawn error).
 */
function awaitChild({
    child,
    cmd,
    timeoutMs,
    signal,
    maxOutputBytes,
    resolve,
    reject,
}: Settle): void {
    const stdout = createCapture(maxOutputBytes);
    const stderr = createCapture(maxOutputBytes);
    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));

    let timedOut = false;
    let cancelled = false;
    let settled = false;

    const kill = (): void => terminate(child);
    const timer =
        timeoutMs === undefined
            ? undefined
            : setTimeout(() => {
                  timedOut = true;
                  kill();
              }, timeoutMs);
    const onAbort = (): void => {
        cancelled = true;
        kill();
    };
    const cleanup = (): void => {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
        signal?.removeEventListener("abort", onAbort);
    };

    if (signal?.aborted === true) {
        onAbort();
    } else {
        signal?.addEventListener("abort", onAbort, { once: true });
    }

    child.once("error", (err: Error) => {
        if (settled) {
            return;
        }
        settled = true;
        cleanup();
        reject(startError(cmd, err));
    });
    child.once("close", (status: number | null, sig: NodeJS.Signals | null) => {
        if (settled) {
            return;
        }
        settled = true;
        cleanup();
        resolve({
            status,
            signal: sig,
            stdout: stdout.text(),
            stderr: stderr.text(),
            timedOut,
            cancelled,
            truncated: stdout.truncated || stderr.truncated,
        });
    });
}

/**
 * Run a command without blocking the event loop and capture its output. The
 * child leads its own process group (so timeout/cancellation can take
 * descendants down); a missing binary rejects loudly.
 */
export function run(
    {
        cmd,
        args = [],
        cwd,
        env,
        timeoutMs,
        signal,
        maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
    }: RunOptions,
    spawnFn: SpawnFn = spawn,
): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
        let child: ChildProcess;
        try {
            child = spawnFn(cmd, args, {
                cwd,
                env,
                detached: true,
                stdio: ["ignore", "pipe", "pipe"],
            });
        } catch (err) {
            reject(startError(cmd, err));
            return;
        }
        awaitChild({
            child,
            cmd,
            timeoutMs,
            signal,
            maxOutputBytes,
            resolve,
            reject,
        });
    });
}
