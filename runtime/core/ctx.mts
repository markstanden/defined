// core/ctx.mts — pure scan-path resolution for run-context assembly.
//
// The shell derives the repo root and supplies path/filesystem operations; this
// module decides whether a `--files` argument is inside the repository and
// normalises it to a repo-relative POSIX path.

/** One resolved `scan --files` argument: a file or a directory to expand. */
export interface ScanPath {
    /** Repo-relative POSIX path; `"."` names the repository root. */
    path: string;
    /** True when the argument names a directory rather than a file. */
    directory: boolean;
}

/** Path and filesystem operations the scan-path resolution depends on. */
export interface ScanPathOperations {
    /** Resolve a file argument against the starting directory. */
    resolve(startDir: string, file: string): string;
    /** Make an absolute path relative to the repository root. */
    relative(repoRoot: string, absolute: string): string;
    /** Report whether a path is absolute. */
    isAbsolute(path: string): boolean;
    /** The platform path separator. */
    readonly sep: string;
    /** Report whether an absolute path exists. */
    exists(absolute: string): boolean;
    /** Report whether an existing path is a directory, without following a final symlink. */
    isDirectory(absolute: string): boolean;
}

/**
 * Resolve one `--files` path to a repo-relative path. A path that does not
 * exist on disk, or resolves outside the repository, is a typo guard, not a
 * scan.
 *
 * @param input The repository/start roots, file argument and operations.
 * @param input.repoRoot Absolute repository root.
 * @param input.startDir Directory the file argument is resolved against.
 * @param input.file The raw `--files` argument.
 * @param input.ops Path and filesystem operations.
 * @returns The repo-relative POSIX path and whether it is a directory.
 * @throws When the path is missing or outside the repository.
 */
export function resolveScanPath({
    repoRoot,
    startDir,
    file,
    ops,
}: {
    repoRoot: string;
    startDir: string;
    file: string;
    ops: ScanPathOperations;
}): ScanPath {
    const absolute = ops.resolve(startDir, file);
    if (!ops.exists(absolute)) {
        throw new Error(`--files: no such file: ${file}`);
    }
    const relativePath = ops
        .relative(repoRoot, absolute)
        .split(ops.sep)
        .join("/");
    if (relativePath.startsWith("..") || ops.isAbsolute(relativePath)) {
        throw new Error(`--files: no such file in the repository: ${file}`);
    }
    return {
        path: relativePath === "" ? "." : relativePath,
        directory: ops.isDirectory(absolute),
    };
}
