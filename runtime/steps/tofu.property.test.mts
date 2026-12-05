// Property laws for tfDirectories: every module is covered, no directory
// contains another, the order is ascending and independent of the input list.
// The named examples stay in tofu.test.mts.

import assert from "node:assert/strict";
import { dirname } from "node:path";
import { test } from "node:test";
import fc from "fast-check";

import { PROPERTY_SEED } from "../lib/property-seed.mts";
import { tfDirectories } from "./tofu.mts";

const moduleDir = fc
    .array(fc.constantFrom("a", "b", "c"), { maxLength: 3 })
    .map((segments) => segments.join("/"));
const tfFile = moduleDir.map((dir) =>
    dir === "" ? "main.tf" : `${dir}/main.tf`,
);
/** The documented tofu file domain: zero to twelve `main.tf` files, at the root or one of three nested directories. */
const tfFiles = fc.array(tfFile, { maxLength: 12 });

/** True when `entry` names `dir` or a strict ancestor of it. */
function isCoveredBy({ entry, dir }: { entry: string; dir: string }): boolean {
    return entry === dir || (dir !== "." && dir.startsWith(`${entry}/`));
}

/** Reduces a file list to its top-most module directories. */
type ReduceDirectories = (input: { files: string[] }) => string[];

/** Whether every module file's directory is named or covered by a result entry. */
function isEveryModuleCovered({
    reduce,
    files,
}: {
    reduce: ReduceDirectories;
    files: string[];
}): boolean {
    const dirs = reduce({ files });
    return files.every((file) =>
        dirs.some((entry) => isCoveredBy({ entry, dir: dirname(file) })),
    );
}

/** Whether the result is an antichain: no entry contains another. */
function hasNoNestedDirectories({
    reduce,
    files,
}: {
    reduce: ReduceDirectories;
    files: string[];
}): boolean {
    const dirs = reduce({ files });
    return dirs.every((outer) =>
        dirs.every(
            (inner) =>
                !isCoveredBy({ entry: outer, dir: inner }) || outer === inner,
        ),
    );
}

/** Whether the result is in strict ascending codepoint order. */
function isAscending({
    reduce,
    files,
}: {
    reduce: ReduceDirectories;
    files: string[];
}): boolean {
    const dirs = reduce({ files });
    return dirs.every((dir, index) => index === 0 || dirs[index - 1]! < dir);
}

/** Whether the result ignores the input order. */
function isOrderIndependent({
    reduce,
    files,
}: {
    reduce: ReduceDirectories;
    files: string[];
}): boolean {
    return (
        reduce({ files }).join("\n") ===
        reduce({ files: [...files].reverse() }).join("\n")
    );
}

/** Every discovered module directory is named in the result or sits below one that is. */
test("tfDirectories covers every module file's directory", () => {
    // Contract: the output is the minimal top-most set, so each discovered
    // module directory must be named, or sit below one that is.
    // Act & Assert
    fc.assert(
        fc.property(tfFiles, (files) => {
            // Act
            const covered = isEveryModuleCovered({
                reduce: tfDirectories,
                files,
            });

            // Assert
            return covered;
        }),
        { seed: PROPERTY_SEED },
    );
});

/** No result directory contains another result directory. */
test("tfDirectories returns no directory that contains another", () => {
    // Contract: modules are reduced to the top-most directory, so the result
    // is an antichain — no entry may contain a sibling entry.
    // Act & Assert
    fc.assert(
        fc.property(tfFiles, (files) => {
            // Act
            const antichain = hasNoNestedDirectories({
                reduce: tfDirectories,
                files,
            });

            // Assert
            return antichain;
        }),
        { seed: PROPERTY_SEED },
    );
});

/** The directory result is in strict ascending codepoint order, which also pins uniqueness. */
test("tfDirectories returns its directories in ascending codepoint order", () => {
    // Contract: "Codepoint order for paths: deterministic and locale-independent"
    // — strict ascending order also pins uniqueness.
    // Act & Assert
    fc.assert(
        fc.property(tfFiles, (files) => {
            // Act
            const ascending = isAscending({ reduce: tfDirectories, files });

            // Assert
            return ascending;
        }),
        { seed: PROPERTY_SEED },
    );
});

/** The directory result is the same for any order of the discovered files. */
test("tfDirectories is independent of the file list order", () => {
    // Contract: the reduced set is a function of the discovered directories,
    // not of the order git happened to list the files in.
    // Act & Assert
    fc.assert(
        fc.property(tfFiles, (files) => {
            // Act
            const orderIndependent = isOrderIndependent({
                reduce: tfDirectories,
                files,
            });

            // Assert
            return orderIndependent;
        }),
        { seed: PROPERTY_SEED },
    );
});

test("tfFiles_reachesTheDocumentedEdges", () => {
    // Act
    const samples = fc.sample(tfFiles, {
        seed: PROPERTY_SEED,
        numRuns: 200,
    });

    // Assert
    assert.equal(
        samples.some((files) => files.length === 0),
        true,
        "the empty file list is reached",
    );
    assert.equal(
        samples.some((files) => files.includes("main.tf")),
        true,
        "a top-level module is reached",
    );
    assert.equal(
        samples.some((files) => files.some((file) => file.includes("/"))),
        true,
        "a nested module is reached",
    );
});

/** One row of the canary matrix. */
interface MutationCase {
    readonly because: string;
    readonly expected: boolean;
    readonly judge: () => boolean;
}

const TOFU_FILES = ["main.tf", "infrastructure/main.tf"];
const NESTED_FILES = [
    "infrastructure/main.tf",
    "infrastructure/modules/vnet/main.tf",
];
const ORDERED_FILES = ["a/main.tf", "b/main.tf"];

/** Mutants of the reducer: each violates one documented law. */
const droppedDirectory: ReduceDirectories = ({ files }) =>
    tfDirectories({ files }).filter((dir) => dir !== "infrastructure");
const nestedDirectory: ReduceDirectories = ({ files }) => [
    ...tfDirectories({ files }),
    "infrastructure/modules",
];
const reversedDirectories: ReduceDirectories = ({ files }) =>
    [...tfDirectories({ files })].reverse();
const firstFileOnly: ReduceDirectories = ({ files }) =>
    files.length === 0 ? [] : [dirname(files[0]!)];

const TOFU_MUTATIONS: MutationCase[] = [
    {
        because:
            "control: the real reducer covers, reduces, orders and ignores input order",
        expected: true,
        judge: () =>
            isEveryModuleCovered({
                reduce: tfDirectories,
                files: TOFU_FILES,
            }) &&
            hasNoNestedDirectories({
                reduce: tfDirectories,
                files: NESTED_FILES,
            }) &&
            isAscending({ reduce: tfDirectories, files: ORDERED_FILES }) &&
            isOrderIndependent({
                reduce: tfDirectories,
                files: ORDERED_FILES,
            }),
    },
    {
        because: "a reducer that drops a module directory must be caught",
        expected: false,
        judge: () =>
            isEveryModuleCovered({
                reduce: droppedDirectory,
                files: TOFU_FILES,
            }),
    },
    {
        because: "a reducer that keeps a nested directory must be caught",
        expected: false,
        judge: () =>
            hasNoNestedDirectories({
                reduce: nestedDirectory,
                files: NESTED_FILES,
            }),
    },
    {
        because: "a reducer that returns descending order must be caught",
        expected: false,
        judge: () =>
            isAscending({ reduce: reversedDirectories, files: ORDERED_FILES }),
    },
    {
        because: "a reducer that depends on input order must be caught",
        expected: false,
        judge: () =>
            isOrderIndependent({ reduce: firstFileOnly, files: ORDERED_FILES }),
    },
];

test("tfDirectories_WhenTheImplementationIsMutated_IsFalsified", () => {
    // Act
    const failed = TOFU_MUTATIONS.filter(
        ({ expected, judge }) => judge() !== expected,
    ).map(({ because }) => because);

    // Assert
    assert.deepEqual(failed, []);
});
