// Tests for steps/tofu.mts: per-directory fmt, tflint, init, validate.
// Runner injected; no host binaries needed.
// Run: node --test runtime/steps/tofu.test.mts

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { filterTofuFiles, runTofuStep, tfDirectories } from "./tofu.mts";
import { cleanupScratch } from "../lib/scratch.mts";
import {
    cleanupTempDirs,
    fakeRunner,
    makeTempDir,
    recordingRunner,
} from "../test-helpers.mts";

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
        ctx: { mode: "fix", repoRoot: REPO, scratch: { dir: "/scratch" } },
        trackedFiles: ["main.tf"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /tflint --fix applied/u);
    // fmt and tflint --fix repair the repo; tflint --init runs in the scratch
    // copy so plugin setup cannot dirty the checkout.
    assert.deepEqual(
        calls.map((c) => c.join(" ")),
        [
            "tofu fmt -write main.tf /repo",
            "tflint --init /scratch",
            "tflint --fix /repo",
        ],
    );
});

test("fix mode fails when tofu fmt -write fails", async () => {
    // Arrange
    const { runner } = fakeRunner(
        { "tofu fmt": { status: 1, stderr: "parse error" } },
        true,
    );

    // Act
    const result = await runTofuStep({
        ctx: { mode: "fix", repoRoot: REPO, scratch: { dir: "/scratch" } },
        trackedFiles: ["main.tf"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /fmt -write failed/u);
});

test("fix mode fails when tflint --init fails", async () => {
    // Arrange
    const { runner } = fakeRunner(
        { "tflint --init": { status: 1, stderr: "plugin error" } },
        true,
    );

    // Act
    const result = await runTofuStep({
        ctx: { mode: "fix", repoRoot: REPO, scratch: { dir: "/scratch" } },
        trackedFiles: ["main.tf"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /tflint --init failed/u);
});

test("fix mode fails when tflint --fix exits abnormally", async () => {
    // Arrange — 0 and 2 are the documented outcomes; 1 is an execution error.
    const { runner } = fakeRunner(
        { "tflint --fix": { status: 1, stderr: "plugin crash" } },
        true,
    );

    // Act
    const result = await runTofuStep({
        ctx: { mode: "fix", repoRoot: REPO, scratch: { dir: "/scratch" } },
        trackedFiles: ["main.tf"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /tflint --fix failed/u);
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

type Outcome = { status: number; stdout?: string; stderr?: string };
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

test("staticTier checks fmt only and never runs tflint, init or validate", async () => {
    // Arrange
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await runTofuStep({
        ctx: {
            mode: "no-fix",
            repoRoot: REPO,
            scratch: { dir: "/scratch" },
            staticTier: true,
        },
        trackedFiles: ["main.tf"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(
        calls.map((c) => c.join(" ")),
        ["tofu fmt -check main.tf /scratch"],
    );
});

test("no-fix with repoWritable runs fmt in the repo and module checks in scratch, leaving the lock unchanged", async (t) => {
    // Arrange — comply is write-capable: fmt checks the repo, while init still
    // writes its .terraform/lock state into the scratch copy. A real runner
    // would rewrite the lock in whatever cwd init runs in, so the fake does too.
    const repoRoot = await makeTempDir("quality-tofu-repo-writable-");
    await mkdir(join(repoRoot, "terraform"));
    await writeFile(
        join(repoRoot, "terraform/main.tf"),
        'resource "x" "y" {}\n',
    );
    const lockPath = join(repoRoot, "terraform/.terraform.lock.hcl");
    await writeFile(lockPath, "original lock\n");
    const scratch = { dir: null as string | null };
    t.after(() => cleanupScratch(scratch));
    const { runner: record, calls } = fakeRunner({}, true);
    const runner = (async (options: {
        cmd: string;
        args?: string[];
        cwd?: string;
    }) => {
        const result = await record(options);
        if (options.cmd === "tofu" && options.args?.[0] === "init") {
            await writeFile(
                join(options.cwd ?? "", ".terraform.lock.hcl"),
                "rewritten\n",
            );
        }
        return result;
    }) as typeof record;

    // Act
    const result = await runTofuStep({
        ctx: {
            mode: "no-fix",
            repoRoot,
            scratch,
            repoWritable: true,
        },
        trackedFiles: ["terraform/main.tf", "terraform/.terraform.lock.hcl"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    const fmt = calls.find((call) => call[0] === "tofu" && call[1] === "fmt");
    assert.equal(fmt?.at(-1), repoRoot);
    const moduleCalls = calls.filter(
        (call) =>
            call[0] === "tflint" || (call[0] === "tofu" && call[1] !== "fmt"),
    );
    assert.ok(moduleCalls.length > 0);
    assert.ok(
        moduleCalls.every(
            (call) => call.at(-1) === join(scratch.dir!, "terraform"),
        ),
    );
    assert.equal(await readFile(lockPath, "utf8"), "original lock\n");
});

test("fix mode runs tflint --init in scratch and tflint --fix in the repo", async (t) => {
    // Arrange
    const repoRoot = await makeTempDir("quality-tofu-fix-scratch-");
    await writeFile(join(repoRoot, "main.tf"), 'resource "x" "y" {}\n');
    const scratch = { dir: null as string | null };
    t.after(() => cleanupScratch(scratch));
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await runTofuStep({
        ctx: { mode: "fix", repoRoot, scratch },
        trackedFiles: ["main.tf"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.ok(scratch.dir !== null);
    assert.notEqual(scratch.dir, repoRoot);
    assert.equal(existsSync(join(scratch.dir, "main.tf")), true);
    const fmt = calls.find((call) => call[0] === "tofu" && call[1] === "fmt");
    assert.equal(fmt?.at(-1), repoRoot);
    const init = calls.find(
        (call) => call[0] === "tflint" && call[1] === "--init",
    );
    assert.equal(init?.at(-1), scratch.dir);
    const fix = calls.find(
        (call) => call[0] === "tflint" && call[1] === "--fix",
    );
    assert.equal(fix?.at(-1), repoRoot);
});

test("fix mode without a scratch box creates and cleans its own scratch copy", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-tofu-fix-own-scratch-");
    await writeFile(join(repoRoot, "main.tf"), 'resource "x" "y" {}\n');
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await runTofuStep({
        ctx: { mode: "fix", repoRoot },
        trackedFiles: ["main.tf"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    const init = calls.find(
        (call) => call[0] === "tflint" && call[1] === "--init",
    );
    const scratchDir = init?.at(-1) ?? "";
    assert.notEqual(scratchDir, repoRoot);
    assert.equal(existsSync(scratchDir), false);
});

test("no-fix without a scratch box runs fmt and module checks in one cleaned copy", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-tofu-nofix-own-scratch-");
    await writeFile(join(repoRoot, "main.tf"), 'resource "x" "y" {}\n');
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await runTofuStep({
        ctx: { mode: "no-fix", repoRoot },
        trackedFiles: ["main.tf"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    const fmt = calls.find((call) => call[0] === "tofu" && call[1] === "fmt");
    const init = calls.find(
        (call) => call[0] === "tflint" && call[1] === "--init",
    );
    const workingRoot = fmt?.at(-1) ?? "";
    assert.notEqual(workingRoot, repoRoot);
    assert.equal(init?.at(-1), workingRoot);
    assert.equal(existsSync(workingRoot), false);
});

test("repoWritable no-fix runs module checks for every module directory in scratch", async (t) => {
    // Arrange
    const repoRoot = await makeTempDir("quality-tofu-repo-multi-");
    await mkdir(join(repoRoot, "infrastructure"));
    await writeFile(join(repoRoot, "main.tf"), "# root\n");
    await writeFile(join(repoRoot, "infrastructure/main.tf"), "# nested\n");
    const scratch = { dir: null as string | null };
    t.after(() => cleanupScratch(scratch));
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await runTofuStep({
        ctx: {
            mode: "no-fix",
            repoRoot,
            scratch,
            repoWritable: true,
        },
        trackedFiles: ["main.tf", "infrastructure/main.tf"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    const fmt = calls.find((call) => call[0] === "tofu" && call[1] === "fmt");
    assert.equal(fmt?.at(-1), repoRoot);
    const moduleCwds = calls
        .filter(
            (call) =>
                call[0] === "tflint" ||
                (call[0] === "tofu" && call[1] !== "fmt"),
        )
        .map((call) => call.at(-1));
    assert.deepEqual(
        [...new Set(moduleCwds)],
        [scratch.dir, join(scratch.dir!, "infrastructure")],
    );
});

test("no-fix passes TF_PLUGIN_CACHE_DIR under the cache volume to tofu", async () => {
    // Arrange
    const cacheDir = await makeTempDir("quality-tofu-cache-");
    const { runner, calls } = recordingRunner();

    // Act
    const result = await runTofuStep({
        ctx: {
            mode: "no-fix",
            repoRoot: REPO,
            scratch: { dir: "/scratch" },
            cacheDir,
        },
        trackedFiles: ["main.tf"],
        runner,
    });

    // Assert
    const expected = join(cacheDir, "tofu-plugins");
    assert.equal(result.status, "pass");
    assert.equal(existsSync(expected), true);
    const tofuCalls = calls.filter((call) => call.cmd === "tofu");
    assert.ok(tofuCalls.length > 0);
    assert.deepEqual(
        new Set(tofuCalls.map((call) => call.env?.TF_PLUGIN_CACHE_DIR)),
        new Set([expected]),
    );
    assert.equal(calls.find((call) => call.cmd === "tflint")?.env, undefined);
});
