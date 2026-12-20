// adapters/fs.mts — the FileSystem port and its node:fs adapter.
//
// Thin wiring only: every named function reaches the "fs" capability, and the
// port interface is co-located here so consumers import it with `import type`
// without a type-only module.

import {
    cpSync,
    existsSync as fsExistsSync,
    lstatSync as fsLstatSync,
    mkdirSync as fsMkdirSync,
    mkdtempSync,
    readdirSync as fsReaddirSync,
    readFileSync,
    renameSync as fsRenameSync,
    rmSync,
    statSync as fsStatSync,
    unlinkSync as fsUnlinkSync,
    utimesSync as fsUtimesSync,
    writeFileSync,
    type Stats,
} from "node:fs";
import {
    mkdir as fsMkdir,
    mkdtemp,
    readdir,
    readFile,
    rename as fsRename,
    rm,
    stat as fsStat,
    writeFile,
} from "node:fs/promises";
import { join } from "node:path";

/** One directory entry returned by the filesystem port. */
export interface DirEntry {
    /** Entry name relative to the listed directory. */
    name: string;
    /** True when the entry is a directory. */
    isDirectory: boolean;
    /** True when the entry is a regular file. */
    isFile: boolean;
}

/** The filesystem capability the gate's steps and shared adapters depend on. */
export interface FileSystem {
    /** Read a UTF-8 text file. */
    readText(input: { path: string }): Promise<string>;
    /** Read a UTF-8 text file synchronously. */
    readTextSync(input: { path: string }): string;
    /** Read a file's bytes synchronously. */
    readBytesSync(input: { path: string }): Buffer;
    /** Write UTF-8 text to a file. */
    writeText(input: { path: string; text: string }): Promise<void>;
    /** Write UTF-8 text to a file synchronously. */
    writeTextSync(input: { path: string; text: string }): void;
    /** Create a UTF-8 text file exclusively; fails when the path exists. */
    createTextSync(input: { path: string; text: string }): void;
    /** Report whether a path exists. */
    existsSync(input: { path: string }): boolean;
    /** Report whether a path is an existing regular file. */
    isFileSync(input: { path: string }): boolean;
    /** Stat a path without following a final symlink. */
    lstatSync(input: { path: string }): Stats;
    /** Stat a path synchronously. */
    statSync(input: { path: string }): Stats;
    /** Stat a path, reporting its metadata. */
    stat(input: { path: string }): Promise<Stats>;
    /** Rename a path. */
    rename(input: { from: string; to: string }): Promise<void>;
    /** Rename a path synchronously. */
    renameSync(input: { from: string; to: string }): void;
    /** List a directory's entries. */
    list(input: { path: string }): Promise<DirEntry[]>;
    /** List a directory's entry names synchronously. */
    readdirSync(input: { path: string }): string[];
    /** Create a directory and any missing parents. */
    mkdir(input: { path: string }): Promise<void>;
    /** Create a directory and any missing parents synchronously. */
    mkdirSync(input: { path: string }): void;
    /** Create a temporary directory under `parent` with `prefix`. */
    makeTempDir(input: { parent: string; prefix: string }): Promise<string>;
    /** Create a temporary directory synchronously under `parent`. */
    makeTempDirSync(input: { parent: string; prefix: string }): string;
    /** Remove a file, tolerating a missing path. */
    removeFile(input: { path: string }): Promise<void>;
    /** Remove a file synchronously; rejects when the path is absent. */
    unlinkSync(input: { path: string }): void;
    /** Remove a directory tree, tolerating a missing path. */
    removeTree(input: { path: string }): Promise<void>;
    /** Remove a directory tree synchronously, tolerating a missing path. */
    removeTreeSync(input: { path: string }): void;
    /** Copy a single file non-recursively (a directory throws; use copyTreeSync). */
    copySync(input: { from: string; to: string }): void;
    /** Copy a directory tree, preserving symlinks verbatim. */
    copyTreeSync(input: { from: string; to: string }): void;
    /** Set a path's access and modification times synchronously. */
    utimesSync(input: { path: string; atime: Date; mtime: Date }): void;
}

/**
 * Read a UTF-8 text file.
 *
 * @param input The file to read.
 * @param input.path Path of the file.
 * @returns The file's text.
 */
export async function readText({ path }: { path: string }): Promise<string> {
    return readFile(path, "utf8");
}

/**
 * Read a UTF-8 text file synchronously.
 *
 * @param input The file to read.
 * @param input.path Path of the file.
 * @returns The file's text.
 */
export function readTextSync({ path }: { path: string }): string {
    return readFileSync(path, "utf8");
}

/**
 * Read a file's bytes synchronously.
 *
 * @param input The file to read.
 * @param input.path Path of the file.
 * @returns The file's bytes.
 */
export function readBytesSync({ path }: { path: string }): Buffer {
    return readFileSync(path);
}

/**
 * Write UTF-8 text to a file.
 *
 * @param input The file to write.
 * @param input.path Path of the file.
 * @param input.text Text to write.
 */
export async function writeText({
    path,
    text,
}: {
    path: string;
    text: string;
}): Promise<void> {
    await writeFile(path, text);
}

/**
 * Write UTF-8 text to a file synchronously.
 *
 * @param input The file to write.
 * @param input.path Path of the file.
 * @param input.text Text to write.
 */
export function writeTextSync({
    path,
    text,
}: {
    path: string;
    text: string;
}): void {
    writeFileSync(path, text);
}

/**
 * Create a UTF-8 text file exclusively; fails when the path exists.
 *
 * @param input The file to create.
 * @param input.path Path of the file.
 * @param input.text Text to write.
 */
export function createTextSync({
    path,
    text,
}: {
    path: string;
    text: string;
}): void {
    writeFileSync(path, text, { flag: "wx" });
}

/**
 * Report whether a path exists.
 *
 * @param input The path to test.
 * @param input.path Path to test.
 * @returns True when the path exists.
 */
export function existsSync({ path }: { path: string }): boolean {
    return fsExistsSync(path);
}

/**
 * Report whether a path is an existing regular file.
 *
 * @param input The path to test.
 * @param input.path Path to test.
 * @returns True when the path exists and is a regular file.
 */
export function isFileSync({ path }: { path: string }): boolean {
    return fsExistsSync(path) && fsStatSync(path).isFile();
}

/**
 * Stat a path without following a final symlink.
 *
 * @param input The path to stat.
 * @param input.path Path to stat.
 * @returns The path's link stats.
 */
export function lstatSync({ path }: { path: string }): Stats {
    return fsLstatSync(path);
}

/**
 * Stat a path synchronously.
 *
 * @param input The path to stat.
 * @param input.path Path to stat.
 * @returns The path's metadata.
 */
export function statSync({ path }: { path: string }): Stats {
    return fsStatSync(path);
}

/**
 * Stat a path, reporting its metadata.
 *
 * @param input The path to stat.
 * @param input.path Path to stat.
 * @returns The path's metadata.
 */
export async function stat({ path }: { path: string }): Promise<Stats> {
    return fsStat(path);
}

/**
 * Rename a path.
 *
 * @param input The source and destination paths.
 * @param input.from Source path.
 * @param input.to Destination path.
 */
export async function rename({
    from,
    to,
}: {
    from: string;
    to: string;
}): Promise<void> {
    await fsRename(from, to);
}

/**
 * Rename a path synchronously.
 *
 * @param input The source and destination paths.
 * @param input.from Source path.
 * @param input.to Destination path.
 */
export function renameSync({ from, to }: { from: string; to: string }): void {
    fsRenameSync(from, to);
}

/**
 * List a directory's entries.
 *
 * @param input The directory to list.
 * @param input.path Path of the directory.
 * @returns Each entry's name and file/directory kind.
 */
export async function list({ path }: { path: string }): Promise<DirEntry[]> {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.map((entry) => ({
        name: entry.name,
        isDirectory: entry.isDirectory(),
        isFile: entry.isFile(),
    }));
}

/**
 * List a directory's entry names synchronously.
 *
 * @param input The directory to list.
 * @param input.path Path of the directory.
 * @returns Each entry name.
 */
export function readdirSync({ path }: { path: string }): string[] {
    return fsReaddirSync(path);
}

/**
 * Create a directory and any missing parents.
 *
 * @param input The directory to create.
 * @param input.path Directory path.
 */
export async function mkdir({ path }: { path: string }): Promise<void> {
    await fsMkdir(path, { recursive: true });
}

/**
 * Create a directory and any missing parents synchronously.
 *
 * @param input The directory to create.
 * @param input.path Directory path.
 */
export function mkdirSync({ path }: { path: string }): void {
    fsMkdirSync(path, { recursive: true });
}

/**
 * Create a temporary directory under a parent directory.
 *
 * @param input The parent and name prefix.
 * @param input.parent Parent directory.
 * @param input.prefix Name prefix for the created directory.
 * @returns The created directory's path.
 */
export async function makeTempDir({
    parent,
    prefix,
}: {
    parent: string;
    prefix: string;
}): Promise<string> {
    return mkdtemp(join(parent, prefix));
}

/**
 * Create a temporary directory synchronously under a parent directory.
 *
 * @param input The parent and name prefix.
 * @param input.parent Parent directory.
 * @param input.prefix Name prefix for the created directory.
 * @returns The created directory's path.
 */
export function makeTempDirSync({
    parent,
    prefix,
}: {
    parent: string;
    prefix: string;
}): string {
    return mkdtempSync(join(parent, prefix));
}

/**
 * Remove a file, tolerating a missing path.
 *
 * @param input The file to remove.
 * @param input.path Path of the file.
 */
export async function removeFile({ path }: { path: string }): Promise<void> {
    await rm(path, { force: true });
}

/**
 * Remove a file synchronously; rejects when the path is absent.
 *
 * @param input The file to remove.
 * @param input.path Path of the file.
 */
export function unlinkSync({ path }: { path: string }): void {
    fsUnlinkSync(path);
}

/**
 * Remove a directory tree, tolerating a missing path.
 *
 * @param input The tree to remove.
 * @param input.path Root path of the tree.
 */
export async function removeTree({ path }: { path: string }): Promise<void> {
    await rm(path, { recursive: true, force: true });
}

/**
 * Remove a directory tree synchronously, tolerating a missing path.
 *
 * @param input The tree to remove.
 * @param input.path Root path of the tree.
 */
export function removeTreeSync({ path }: { path: string }): void {
    rmSync(path, { recursive: true, force: true });
}

/**
 * Copy a single file non-recursively; a directory throws and needs
 * `copyTreeSync`.
 *
 * @param input The source and destination paths.
 * @param input.from Source path.
 * @param input.to Destination path.
 */
export function copySync({ from, to }: { from: string; to: string }): void {
    cpSync(from, to);
}

/**
 * Copy a directory tree, preserving symlinks verbatim.
 *
 * @param input The source and destination paths.
 * @param input.from Source path.
 * @param input.to Destination path.
 */
export function copyTreeSync({ from, to }: { from: string; to: string }): void {
    cpSync(from, to, { recursive: true, verbatimSymlinks: true });
}

/**
 * Set a path's access and modification times synchronously.
 *
 * @param input The path and timestamps.
 * @param input.path Path to update.
 * @param input.atime New access time.
 * @param input.mtime New modification time.
 */
export function utimesSync({
    path,
    atime,
    mtime,
}: {
    path: string;
    atime: Date;
    mtime: Date;
}): void {
    fsUtimesSync(path, atime, mtime);
}

/** The node:fs-backed FileSystem adapter. */
export const nodeFs = {
    readText,
    readTextSync,
    readBytesSync,
    writeText,
    writeTextSync,
    createTextSync,
    existsSync,
    isFileSync,
    list,
    readdirSync,
    lstatSync,
    statSync,
    stat,
    rename,
    renameSync,
    mkdir,
    mkdirSync,
    makeTempDir,
    makeTempDirSync,
    removeFile,
    unlinkSync,
    removeTree,
    removeTreeSync,
    copySync,
    copyTreeSync,
    utimesSync,
} satisfies FileSystem;
