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
function coversDir(entry: string, dir: string): boolean {
    return entry === dir || (dir !== "." && dir.startsWith(`${entry}/`));
}

test("tfDirectories covers every module file's directory", () => {
    // Contract: the output is the minimal top-most set, so each discovered
    // module directory must be named, or sit below one that is.
    // Act & Assert
    fc.assert(
        fc.property(tfFiles, (files) => {
            // Act
            const dirs = tfDirectories({ files });

            // Assert
            return files.every((file) => {
                const dir = dirname(file);
                return dirs.some((entry) => coversDir(entry, dir));
            });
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
            const dirs = tfDirectories({ files });

            // Assert
            return dirs.every((outer) =>
                dirs.every(
                    (inner) => !coversDir(outer, inner) || outer === inner,
                ),
            );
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
            const dirs = tfDirectories({ files });

            // Assert
            return dirs.every(
                (dir, index) => index === 0 || dirs[index - 1]! < dir,
            );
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
            const [forward, backward] = [
                tfDirectories({ files }),
                tfDirectories({ files: [...files].reverse() }),
            ];

            // Assert
            return forward.join("\n") === backward.join("\n");
        }),
        { seed: PROPERTY_SEED },
    );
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
