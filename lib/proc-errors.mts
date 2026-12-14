// lib/proc-errors.mts — the error a child that could not start produces.
//
// Pure message construction over the OS error, kept apart from lib/proc.mts's
// spawn wiring. A missing binary names the Containerfile remedy: the image
// promises its tools, so its absence is an image defect, not a soft failure.

/**
 * Build an error for a child that could not be started.
 *
 * @param cmd The executable that failed to start.
 * @param err The spawn error; its `code` selects the missing-binary remedy.
 * @returns The error to reject with.
 */
export function startError(cmd: string, err: unknown): Error {
    const code = (err as NodeJS.ErrnoException).code;
    const reason =
        code === "ENOENT"
            ? "not found in container — add it to runtime/Containerfile"
            : err instanceof Error
              ? err.message
              : String(err);
    return new Error(`cannot run '${cmd}': ${reason}`);
}
