// Tests for steps/tofu.mts: per-directory fmt, tflint, init, validate.
// Runner injected; no host binaries needed.
// Run: node --test runtime/steps/tofu.test.mts

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { afterEach, test } from "node:test";
import fc from "fast-check";

import { PROPERTY_SEED } from "../lib/property-seed.mts";
import { filterTofuFiles, runTofuStep, tfDirectories } from "./tofu.mts";
import { cleanupTempDirs, fakeRunner, makeTempDir } from "../test-helpers.mts";

afterEach(cleanupTempDirs);

const REPO = "/repo";

test("filterTofuFiles finds .tf files", () => {
    // Act & Assert
    assert.deepEqual(
        filterTofuFiles({
            files: ["main.tf", "variables.tf", "a.sh", "b.yml"],
        }),
        ["main.tf", "variables.tf"],
    );
});

test("tfDirectories returns the root for root files", () => {
    // Act
    const dirs = tfDirectories({ files: ["main.tf", "b.tf"] });

    // Assert
    assert.deepEqual(dirs, ["."]);
});

test("tfDirectories returns a single nested module", () => {
    // Act
    const dirs = tfDirectories({
        files: ["infrastructure/main.tf", "infrastructure/variables.tf"],
    });

    // Assert
    assert.deepEqual(dirs, ["infrastructure"]);
});

test("tfDirectories drops a module covered by its parent", () => {
    // Act
    const dirs = tfDirectories({
        files: [
            "main.tf",
            "infrastructure/main.tf",
            "infrastructure/modules/vnet/main.tf",
        ],
    });

    // Assert — the root and the nested module are separate; the deeper module
    // under the nested one is dropped.
    assert.deepEqual(dirs, [".", "infrastructure"]);
});

test("tfDirectories keeps sibling modules sorted", () => {
    // Act
    const dirs = tfDirectories({ files: ["b/main.tf", "a/main.tf"] });

    // Assert
    assert.deepEqual(dirs, ["a", "b"]);
});

test("tfDirectories returns nothing without .tf files", () => {
    // Act
    const dirs = tfDirectories({ files: ["a.sh"] });

    // Assert
    assert.deepEqual(dirs, []);
});

const moduleDir = fc
    .array(fc.constantFrom("a", "b", "c"), { maxLength: 3 })
    .map((segments) => segments.join("/"));
const tfFile = moduleDir.map((dir) =>
    dir === "" ? "main.tf" : `${dir}/main.tf`,
);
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

test("runTofuStep skips when no .tf files tracked", async () => {
    // Arrange
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await runTofuStep({
        ctx: { mode: "no-fix", repoRoot: REPO },
        trackedFiles: ["a.sh", "b.yml"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.equal(calls.length, 0);
});

test("no-fix checks each module dir in the scratch, never the repo root", async () => {
    // Arrange
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await runTofuStep({
        ctx: { mode: "no-fix", repoRoot: REPO, scratch: { dir: "/scratch" } },
        trackedFiles: ["infrastructure/main.tf"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(
        calls.map((c) => c.join(" ")),
        [
            "tofu fmt -check infrastructure/main.tf /scratch",
            "tflint --init /scratch/infrastructure",
            "tflint /scratch/infrastructure",
            "tofu init -backend=false /scratch/infrastructure",
            "tofu validate /scratch/infrastructure",
        ],
    );
});

test("a root-only module runs in the working root", async () => {
    // Arrange
    const { runner, calls } = fakeRunner({}, true);

    // Act
    await runTofuStep({
        ctx: { mode: "no-fix", repoRoot: REPO, scratch: { dir: "/scratch" } },
        trackedFiles: ["main.tf"],
        runner,
    });

    // Assert
    const validate = calls.find((c) => c[0] === "tofu" && c[1] === "validate")!;
    assert.equal(validate.at(-1), "/scratch");
});

test("fix mode writes each tracked file and runs tflint --fix only (repair-only, #65)", async () => {
    // Arrange
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await runTofuStep({
        ctx: { mode: "fix", repoRoot: REPO },
        trackedFiles: ["main.tf"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    // Repair mutations only: fmt -write and tflint --fix (the fmt check and
    // tflint/init/validate run once in the no-fix pass).
    assert.deepEqual(
        calls.map((c) => c.join(" ")),
        [
            "tofu fmt -write main.tf /repo",
            "tflint --init /repo",
            "tflint --fix /repo",
        ],
    );
});

test("a validate failure names the failing directory", async () => {
    // Arrange
    const { runner } = fakeRunner(
        { "tofu validate": { status: 1, stdout: "boom" } },
        true,
    );

    // Act
    const result = await runTofuStep({
        ctx: { mode: "no-fix", repoRoot: REPO, scratch: { dir: "/scratch" } },
        trackedFiles: ["infrastructure/main.tf"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.ok((result.notice ?? "").includes("infrastructure"));
});

test("tofu.dirs restricts the module directories", async () => {
    // Arrange
    const dir = await makeTempDir("quality-tofu-");
    await writeFile(
        `${dir}/.defined.json`,
        JSON.stringify({ tofu: { dirs: ["modules/net"] } }),
    );
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await runTofuStep({
        ctx: { mode: "no-fix", repoRoot: dir, scratch: { dir } },
        trackedFiles: ["main.tf", "modules/net/main.tf"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    const inits = calls.filter((c) => c[0] === "tofu" && c[1] === "init");
    assert.equal(inits.length, 1);
    assert.equal(inits[0]!.at(-1), `${dir}/modules/net`);
});

type Outcome = { status?: number; stdout?: string; stderr?: string };
type FailureCase = {
    name: string;
    outcomes: Record<string, Outcome>;
    notice: string;
};

const failureCases: FailureCase[] = [
    {
        name: "fmt check failure",
        outcomes: { "tofu fmt": { status: 1, stderr: "fmt error" } },
        notice: "tofu: fmt",
    },
    {
        name: "tflint init failure",
        outcomes: { "tflint --init": { status: 1, stderr: "plugin error" } },
        notice: "tflint --init",
    },
    {
        name: "tflint issues",
        outcomes: {
            "tflint --init": { status: 0 },
            tflint: { status: 2, stdout: "2 issue(s) found" },
        },
        notice: "2 issue(s) found",
    },
    {
        name: "init failure",
        outcomes: { "tofu init": { status: 1, stderr: "init error" } },
        notice: "tofu: init",
    },
    {
        name: "validate failure",
        outcomes: {
            "tofu validate": { status: 1, stdout: "validation error" },
        },
        notice: "tofu: validate",
    },
];

for (const c of failureCases) {
    test(`${c.name} fails the step`, async () => {
        // Arrange
        const { runner } = fakeRunner(c.outcomes, true);

        // Act
        const result = await runTofuStep({
            ctx: {
                mode: "no-fix",
                repoRoot: REPO,
                scratch: { dir: "/scratch" },
            },
            trackedFiles: ["main.tf"],
            runner,
        });

        // Assert
        assert.equal(result.status, "fail");
        assert.ok((result.notice ?? "").includes(c.notice));
    });
}
