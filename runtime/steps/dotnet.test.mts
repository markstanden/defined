// Tests for steps/dotnet.mts: .NET format, build, test via dotnet CLI.
// Runner injected; no host binaries needed.
// Run: node --test runtime/steps/dotnet.test.mts

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
    filterDotNetFiles,
    discoverWorkspace,
    runDotNetStep as runDotNetStepReal,
    testArgs,
} from "./dotnet.mts";

/** Run the step with no ambient DOTNET_TEST_RUNNER; passed env still wins. */
function runDotNetStep(input: Parameters<typeof runDotNetStepReal>[0]) {
    return runDotNetStepReal({ env: { read: () => undefined }, ...input });
}
import {
    baseCtx,
    cleanupTempDirs,
    fakeRunner,
    makeTempDir,
} from "../test-helpers.mts";
import { cleanupScratch } from "../lib/scratch.mts";

afterEach(cleanupTempDirs);

/** A real temp repo with a root csproj, so no-fix scratch copies succeed. */
async function makeDotnetRepo(): Promise<string> {
    const repoRoot = await makeTempDir("quality-dotnet-");
    await writeFile(
        join(repoRoot, "MyProj.csproj"),
        '<Project Sdk="Microsoft.NET.Sdk"/>',
    );
    return repoRoot;
}

/** Outcomes for a fake runner whose `dotnet` resolves the given SDK version. */
function resolvesSdk(version: string): Parameters<typeof fakeRunner>[0] {
    return { "dotnet --version": { status: 0, stdout: `${version}\n` } };
}

test("filterDotNetFiles finds csproj, sln, slnx files", () => {
    // Act & Assert
    assert.deepEqual(
        filterDotNetFiles({
            files: ["a.csproj", "sln.sln", "b.slnx", "c.sh", "d.yml"],
        }),
        ["a.csproj", "sln.sln", "b.slnx"],
    );
});

test("discoverWorkspace prefers explicit env, then single slnx/sln/csproj, else repo root", () => {
    // Act & Assert
    // explicit env
    assert.equal(
        discoverWorkspace({
            repoRoot: "/repo",
            workspaceEnv: "/repo/explicit.slnx",
            slnxFiles: [],
            slnFiles: [],
            csprojFiles: [],
        }),
        "/repo/explicit.slnx",
    );
    // Act & Assert
    // single slnx
    assert.equal(
        discoverWorkspace({
            repoRoot: "/repo",
            slnxFiles: ["proj.slnx"],
            slnFiles: [],
            csprojFiles: [],
        }),
        "/repo/proj.slnx",
    );
    // Act & Assert
    // single sln
    assert.equal(
        discoverWorkspace({
            repoRoot: "/repo",
            slnxFiles: [],
            slnFiles: ["proj.sln"],
            csprojFiles: [],
        }),
        "/repo/proj.sln",
    );
    // Act & Assert
    // single csproj (nested or root) — the CLI needs a path, not a directory
    assert.equal(
        discoverWorkspace({
            repoRoot: "/repo",
            slnxFiles: [],
            slnFiles: [],
            csprojFiles: ["src/MyApp/MyApp.csproj"],
        }),
        "/repo/src/MyApp/MyApp.csproj",
    );
    // Act & Assert
    // none -> repo root
    assert.equal(
        discoverWorkspace({
            repoRoot: "/repo",
            slnxFiles: [],
            slnFiles: [],
            csprojFiles: [],
        }),
        "/repo",
    );
});

test("discoverWorkspace throws on multiple solutions", () => {
    // Act & Assert
    assert.throws(
        () =>
            discoverWorkspace({
                repoRoot: "/repo",
                slnxFiles: ["a.slnx"],
                slnFiles: ["b.sln"],
                csprojFiles: [],
            }),
        /Multiple solution files/,
    );
});

test("discoverWorkspace names the depth rule and bounds the solution list", () => {
    // Arrange
    const slnFiles = Array.from(
        { length: 7 },
        (_, index) => `src/s${index}/App.sln`,
    );

    // Act & Assert
    assert.throws(
        () =>
            discoverWorkspace({
                repoRoot: "/repo",
                slnxFiles: [],
                slnFiles,
                csprojFiles: [],
            }),
        (err: unknown) => {
            assert.ok(err instanceof Error);
            assert.match(err.message, /in the repository/u);
            assert.match(err.message, /src\/s4\/App\.sln and 2 more/u);
            assert.ok(!err.message.includes("src/s5/App.sln"));
            return true;
        },
    );
});

test("discoverWorkspace bounds the multiple-project list", () => {
    // Arrange
    const csprojFiles = Array.from(
        { length: 6 },
        (_, index) => `src/p${index}/P.csproj`,
    );

    // Act & Assert
    assert.throws(
        () =>
            discoverWorkspace({
                repoRoot: "/repo",
                slnxFiles: [],
                slnFiles: [],
                csprojFiles,
            }),
        (err: unknown) => {
            assert.ok(err instanceof Error);
            assert.match(err.message, /src\/p4\/P\.csproj and 1 more/u);
            return true;
        },
    );
});

test("discoverWorkspace throws on multiple projects with no solution", () => {
    // Act & Assert
    assert.throws(
        () =>
            discoverWorkspace({
                repoRoot: "/repo",
                slnxFiles: [],
                slnFiles: [],
                csprojFiles: ["src/A/A.csproj", "tests/B/B.csproj"],
            }),
        /Multiple \.csproj files/,
    );
});

test("runDotNetStep skips cleanly when no .NET files tracked", async () => {
    // Arrange
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await runDotNetStep({
        ctx: baseCtx,
        trackedFiles: ["a.sh", "b.yml"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.equal(calls.length, 0);
});

// Why use assertion-in-loop here: every recorded call is one returned
// collection, all of which must end in the scratch directory.
test("no-fix mode runs restore, format --verify-no-changes at info severity, build, test in a scratch workspace", async () => {
    // Arrange
    const repoRoot = await makeDotnetRepo();
    const scratch = { dir: null as string | null };
    try {
        const { runner, calls } = fakeRunner({}, true);

        // Act
        const result = await runDotNetStep({
            ctx: { mode: "no-fix", repoRoot, scratch },
            trackedFiles: ["MyProj.csproj"],
            runner,
        });

        // Assert
        assert.equal(result.status, "pass");
        // Every command runs inside the scratch workspace, never the repo.
        const scratchDir = scratch.dir;
        assert.ok(scratchDir !== null);
        assert.notEqual(scratchDir, repoRoot);
        assert.ok(scratchDir.startsWith(tmpdir()));
        for (const call of calls) {
            assert.equal(call.at(-1), scratchDir);
        }
        const cmds = calls.map((c) => c[0]);
        assert.deepEqual(cmds, ["dotnet", "dotnet", "dotnet", "dotnet"]);
        assert.equal(calls[0]![1], "restore");
        assert.equal(calls[0]![2], join(scratchDir, "MyProj.csproj"));
        assert.equal(calls[1]![1], "format");
        assert.equal(calls[1]![2], "--verify-no-changes");
        assert.equal(calls[1]!.includes("--severity"), true);
        assert.equal(calls[1]![calls[1]!.indexOf("--severity") + 1], "info");
        assert.equal(calls[1]!.includes("--no-restore"), true);
        assert.equal(calls[2]![1], "build");
        assert.equal(calls[3]![1], "test");
    } finally {
        cleanupScratch(scratch);
    }
});

test("no-fix with repoWritable runs restore, format, build and test in the repo", async () => {
    // Arrange — comply is write-capable, so the build reuses the repo's obj.
    const repoRoot = await makeDotnetRepo();
    const scratch = { dir: null as string | null };
    const { runner, calls } = fakeRunner({}, true);
    try {
        // Act
        const result = await runDotNetStep({
            ctx: {
                mode: "no-fix",
                repoRoot,
                scratch,
                repoWritable: true,
            },
            trackedFiles: ["MyProj.csproj"],
            runner,
        });

        // Assert
        assert.equal(result.status, "pass");
        assert.deepEqual(
            calls.map((call) => call.at(-1)),
            [repoRoot, repoRoot, repoRoot, repoRoot],
        );
        assert.equal(scratch.dir, null);
    } finally {
        cleanupScratch(scratch);
    }
});

test("fix mode runs restore and format (write) only, mutating", async () => {
    // Arrange
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await runDotNetStep({
        ctx: { ...baseCtx, mode: "fix" },
        trackedFiles: ["src/MyProj.csproj"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    // Repair-only (#65): restore (prerequisite) and format (mutation). No
    // re-verify, build or test — those are verification, done once in the
    // authoritative no-fix pass.
    assert.equal(calls.length, 2);
    assert.equal(calls[0]![1], "restore");
    assert.equal(calls[1]![1], "format");
    assert.equal(calls[1]![2], join(baseCtx.repoRoot, "src/MyProj.csproj"));
    assert.equal(calls[1]!.includes("--severity"), true);
    assert.equal(calls[1]![calls[1]!.indexOf("--severity") + 1], "info");
    assert.equal(calls[1]!.includes("--no-restore"), true);
});

test("fix mode names the formatted file in the notice", async () => {
    // Arrange
    const repoRoot = await makeDotnetRepo();
    await mkdir(join(repoRoot, "tests"));
    const testFile = join(repoRoot, "tests/B.Tests.cs");
    await writeFile(testFile, "class B {}\n");
    const { runner: record } = fakeRunner({}, true);
    const runner = (async (options: {
        cmd: string;
        args?: string[];
        cwd?: string;
    }) => {
        const result = await record(options);
        if (options.cmd === "dotnet" && options.args?.[0] === "format") {
            await writeFile(testFile, "class B { int X; }\n");
        }
        return result;
    }) as typeof record;

    // Act
    const result = await runDotNetStep({
        ctx: { mode: "fix", repoRoot },
        trackedFiles: ["MyProj.csproj", "tests/B.Tests.cs"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(
        result.notice,
        "dotnet: restored and formatted (1 project(s)); formatted: tests/B.Tests.cs",
    );
});

test("fix mode clean format keeps the plain notice", async () => {
    // Arrange
    const repoRoot = await makeDotnetRepo();
    await writeFile(join(repoRoot, "A.cs"), "class A {}\n");
    const { runner } = fakeRunner({}, true);

    // Act
    const result = await runDotNetStep({
        ctx: { mode: "fix", repoRoot },
        trackedFiles: ["MyProj.csproj", "A.cs"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(
        result.notice,
        "dotnet: restored and formatted (1 project(s))",
    );
});

test("fix mode caps the formatted file list at five and counts the rest", async () => {
    // Arrange
    const repoRoot = await makeDotnetRepo();
    const files = ["A.cs", "B.cs", "C.cs", "D.cs", "E.cs", "F.cs"];
    for (const file of files) {
        await writeFile(join(repoRoot, file), "class X {}\n");
    }
    const { runner: record } = fakeRunner({}, true);
    const runner = (async (options: {
        cmd: string;
        args?: string[];
        cwd?: string;
    }) => {
        const result = await record(options);
        if (options.cmd === "dotnet" && options.args?.[0] === "format") {
            for (const file of files) {
                await writeFile(
                    join(repoRoot, file),
                    "class Rewritten { int Value; }\n",
                );
            }
        }
        return result;
    }) as typeof record;

    // Act
    const result = await runDotNetStep({
        ctx: { mode: "fix", repoRoot },
        trackedFiles: ["MyProj.csproj", ...files],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(
        result.notice,
        "dotnet: restored and formatted (1 project(s)); formatted: A.cs, B.cs, C.cs, D.cs, E.cs (+1 more)",
    );
});

test("restore failure fails the step before any build", async () => {
    // Arrange
    const repoRoot = await makeDotnetRepo();
    const scratch = { dir: null as string | null };
    try {
        const { runner, calls } = fakeRunner(
            { "dotnet restore": { status: 1, stderr: "restore error" } },
            true,
        );

        // Act
        const result = await runDotNetStep({
            ctx: { mode: "no-fix", repoRoot, scratch },
            trackedFiles: ["MyProj.csproj"],
            runner,
        });

        // Assert
        assert.equal(result.status, "fail");
        assert.ok((result.notice ?? "").includes("dotnet: restore"));
        assert.equal(calls.length, 1);
    } finally {
        cleanupScratch(scratch);
    }
});

test("format failure in fix mode fails the step", async () => {
    // Arrange
    const { runner } = fakeRunner(
        { "dotnet format": { status: 1, stderr: "format error" } },
        true,
    );

    // Act
    const result = await runDotNetStep({
        ctx: { ...baseCtx, mode: "fix" },
        trackedFiles: ["src/MyProj.csproj"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.ok((result.notice ?? "").includes("dotnet: format"));
});

test("build failure fails the step", async () => {
    // Arrange
    const repoRoot = await makeDotnetRepo();
    const scratch = { dir: null as string | null };
    try {
        const { runner } = fakeRunner(
            { "dotnet build": { status: 1, stderr: "build error" } },
            true,
        );

        // Act
        const result = await runDotNetStep({
            ctx: { mode: "no-fix", repoRoot, scratch },
            trackedFiles: ["MyProj.csproj"],
            runner,
        });

        // Assert
        assert.equal(result.status, "fail");
        assert.ok((result.notice ?? "").includes("dotnet: build"));
    } finally {
        cleanupScratch(scratch);
    }
});

test("test failure fails the step", async () => {
    // Arrange
    const repoRoot = await makeDotnetRepo();
    const scratch = { dir: null as string | null };
    try {
        const { runner } = fakeRunner(
            { "dotnet test": { status: 1, stdout: "Failed: 1" } },
            true,
        );

        // Act
        const result = await runDotNetStep({
            ctx: { mode: "no-fix", repoRoot, scratch },
            trackedFiles: ["MyProj.csproj"],
            runner,
        });

        // Assert
        assert.equal(result.status, "fail");
        assert.ok((result.notice ?? "").includes("dotnet: test"));
    } finally {
        cleanupScratch(scratch);
    }
});

test("runDotNetStep skips when dotnet is disabled by .defined.json", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-dotnet-off-");
    await writeFile(
        join(repoRoot, ".defined.json"),
        `${JSON.stringify({ dotnet: { disable: true } })}\n`,
    );
    const { runner, calls } = fakeRunner({});

    // Act
    const result = await runDotNetStep({
        ctx: { ...baseCtx, repoRoot },
        trackedFiles: ["MyProj.csproj"],
        runner,
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.equal(
        calls.length,
        0,
        "the switch wins even with .NET files tracked",
    );
});

/** A temp repo holding two projects and no solution: discovery alone throws. */
async function makeTwoProjectRepo(): Promise<string> {
    const repoRoot = await makeTempDir("quality-dotnet-");
    for (const [dir, name] of [
        ["a", "A"],
        ["b", "B"],
    ] as const) {
        await mkdir(join(repoRoot, dir), { recursive: true });
        await writeFile(
            join(repoRoot, dir, `${name}.csproj`),
            '<Project Sdk="Microsoft.NET.Sdk"/>',
        );
    }
    return repoRoot;
}

/** Write a .defined.json into a temp repo. */
async function writeConfig(
    repoRoot: string,
    config: Record<string, unknown>,
): Promise<void> {
    await writeFile(join(repoRoot, ".defined.json"), JSON.stringify(config));
}

test("declared workspaces replace discovery when the repo has several projects", async () => {
    // Arrange
    const repoRoot = await makeTwoProjectRepo();
    await writeConfig(repoRoot, {
        dotnet: { workspaces: ["a/A.csproj", "b/B.csproj"] },
    });
    const scratch = { dir: null as string | null };
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await runDotNetStep({
        ctx: { mode: "no-fix", repoRoot, scratch },
        trackedFiles: ["a/A.csproj", "b/B.csproj"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.ok((result.notice ?? "").includes("2 workspace(s)"));
    // Each workspace is restored, format-checked, built and tested, in the
    // declared order: (verb, project) pairs, ignoring flags and cwd.
    const phases = calls.map(([cmd, verb, ...rest]) => {
        const project = rest.find((arg) => arg.endsWith(".csproj"));
        return `${cmd} ${verb} ${project?.slice(scratch.dir!.length + 1) ?? ""}`.trim();
    });
    assert.deepEqual(phases, [
        "dotnet restore a/A.csproj",
        "dotnet restore b/B.csproj",
        "dotnet format a/A.csproj",
        "dotnet build a/A.csproj",
        "dotnet test a/A.csproj",
        "dotnet format b/B.csproj",
        "dotnet build b/B.csproj",
        "dotnet test b/B.csproj",
    ]);
    cleanupScratch(scratch);
});

test("a failing declared workspace names itself and stops the run", async () => {
    // Arrange
    const repoRoot = await makeTwoProjectRepo();
    await writeConfig(repoRoot, {
        dotnet: { workspaces: ["a/A.csproj", "b/B.csproj"] },
    });
    const scratch = { dir: null as string | null };
    const calls: string[][] = [];
    const runner = (async ({
        cmd,
        args,
        cwd,
    }: {
        cmd: string;
        args: string[];
        cwd?: string;
    }) => {
        calls.push([cmd, ...args, cwd ?? ""]);
        const buildB =
            args[0] === "build" && (args[1] ?? "").includes("B.csproj");
        return buildB
            ? { status: 1, stdout: "", stderr: "boom" }
            : { status: 0, stdout: "", stderr: "" };
    }) as typeof import("../../lib/proc.mts").run;

    // Act
    const result = await runDotNetStep({
        ctx: { mode: "no-fix", repoRoot, scratch },
        trackedFiles: ["a/A.csproj", "b/B.csproj"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /dotnet: build failed \[b\/B\.csproj\]/u);
    const testedA = calls.some(
        (call) => call[0] === "dotnet" && call[1] === "test",
    );
    assert.equal(testedA, true, "the first workspace completed its checks");
    cleanupScratch(scratch);
});

test("a failing format check names its workspace", async () => {
    // Arrange
    const repoRoot = await makeTwoProjectRepo();
    await writeConfig(repoRoot, {
        dotnet: { workspaces: ["a/A.csproj", "b/B.csproj"] },
    });
    const scratch = { dir: null as string | null };
    const calls: string[][] = [];
    const runner = (async ({
        cmd,
        args,
        cwd,
    }: {
        cmd: string;
        args: string[];
        cwd?: string;
    }) => {
        calls.push([cmd, ...args, cwd ?? ""]);
        const formatB =
            args[0] === "format" &&
            args.some((arg) => arg.includes("B.csproj"));
        return formatB
            ? {
                  status: 1,
                  stdout: "",
                  stderr: "diff",
                  signal: null,
                  timedOut: false,
                  cancelled: false,
                  truncated: false,
              }
            : {
                  status: 0,
                  stdout: "",
                  stderr: "",
                  signal: null,
                  timedOut: false,
                  cancelled: false,
                  truncated: false,
              };
    }) as typeof import("../../lib/proc.mts").run;

    // Act
    const result = await runDotNetStep({
        ctx: { mode: "no-fix", repoRoot, scratch },
        trackedFiles: ["a/A.csproj", "b/B.csproj"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(
        result.notice ?? "",
        /dotnet: format findings \[b\/B\.csproj\]: exit 1: diff/u,
    );
    const builtB = calls.some(
        (call) =>
            call[1] === "build" && call.some((arg) => arg.includes("B.csproj")),
    );
    assert.equal(builtB, false, "the run stops at the first failing workspace");
    cleanupScratch(scratch);
});

test("a declared workspace outside the git scope fails before restore", async () => {
    // Arrange
    const repoRoot = await makeDotnetRepo();
    await writeConfig(repoRoot, {
        dotnet: { workspaces: ["missing/C.csproj"] },
    });
    const scratch = { dir: null as string | null };
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await runDotNetStep({
        ctx: { mode: "no-fix", repoRoot, scratch },
        trackedFiles: ["MyProj.csproj"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(
        result.notice ?? "",
        /declared workspace not in the git scope: missing\/C\.csproj/u,
    );
    assert.deepEqual(calls, []);
    cleanupScratch(scratch);
});

test("declared workspaces restore and format each in fix mode", async () => {
    // Arrange
    const repoRoot = await makeTwoProjectRepo();
    await writeConfig(repoRoot, {
        dotnet: { workspaces: ["a/A.csproj", "b/B.csproj"] },
    });
    const { runner, calls } = fakeRunner({}, true);

    // Act
    const result = await runDotNetStep({
        ctx: { mode: "fix", repoRoot },
        trackedFiles: ["a/A.csproj", "b/B.csproj"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(
        calls.map(([cmd, verb]) => `${cmd} ${verb}`),
        ["dotnet restore", "dotnet format", "dotnet restore", "dotnet format"],
    );
});

const MTP_GLOBAL_JSON = JSON.stringify({
    test: { runner: "Microsoft.Testing.Platform" },
});

test("declared workspaces aggregate formatted files into one notice", async () => {
    // Arrange
    const repoRoot = await makeTwoProjectRepo();
    await writeFile(join(repoRoot, "a/A.cs"), "class A {}\n");
    await writeFile(join(repoRoot, "b/B.cs"), "class B {}\n");
    await writeConfig(repoRoot, {
        dotnet: { workspaces: ["a/A.csproj", "b/B.csproj"] },
    });
    const { runner: record } = fakeRunner({}, true);
    const runner = (async (options: {
        cmd: string;
        args?: string[];
        cwd?: string;
    }) => {
        const result = await record(options);
        if (options.cmd === "dotnet" && options.args?.[0] === "format") {
            await writeFile(join(repoRoot, "a/A.cs"), "class A { int X; }\n");
            await writeFile(join(repoRoot, "b/B.cs"), "class B { int Y; }\n");
        }
        return result;
    }) as typeof record;

    // Act
    const result = await runDotNetStep({
        ctx: { mode: "fix", repoRoot },
        trackedFiles: ["a/A.csproj", "b/B.csproj", "a/A.cs", "b/B.cs"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(
        result.notice,
        "dotnet: restored and formatted (2 workspace(s)); formatted: a/A.cs, b/B.cs",
    );
});

test("MTP global.json runs a solution workspace with --solution", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-dotnet-mtp-");
    await writeFile(join(repoRoot, "App.slnx"), "<Solution />");
    await writeFile(join(repoRoot, "global.json"), MTP_GLOBAL_JSON);
    const scratch = { dir: null as string | null };
    const { runner, calls } = fakeRunner({}, true);
    try {
        // Act
        const result = await runDotNetStep({
            ctx: { mode: "no-fix", repoRoot, scratch },
            trackedFiles: ["App.slnx", "global.json"],
            runner,
        });

        // Assert
        assert.equal(result.status, "pass");
        const scratchDir = scratch.dir;
        assert.ok(scratchDir !== null);
        assert.deepEqual(calls[3], [
            "dotnet",
            "test",
            "--solution",
            join(scratchDir, "App.slnx"),
            "--no-build",
            "--no-restore",
            scratchDir,
        ]);
    } finally {
        cleanupScratch(scratch);
    }
});

test("MTP global.json runs a project workspace with --project", async () => {
    // Arrange
    const repoRoot = await makeDotnetRepo();
    await writeFile(join(repoRoot, "global.json"), MTP_GLOBAL_JSON);
    const scratch = { dir: null as string | null };
    const { runner, calls } = fakeRunner({}, true);
    try {
        // Act
        const result = await runDotNetStep({
            ctx: { mode: "no-fix", repoRoot, scratch },
            trackedFiles: ["MyProj.csproj", "global.json"],
            runner,
        });

        // Assert
        assert.equal(result.status, "pass");
        const scratchDir = scratch.dir;
        assert.ok(scratchDir !== null);
        assert.deepEqual(calls[3], [
            "dotnet",
            "test",
            "--project",
            join(scratchDir, "MyProj.csproj"),
            "--no-build",
            "--no-restore",
            scratchDir,
        ]);
    } finally {
        cleanupScratch(scratch);
    }
});

test("MTP global.json uses --solution then --project for declared workspaces", async () => {
    // Arrange
    const repoRoot = await makeTempDir("quality-dotnet-mtp-");
    await mkdir(join(repoRoot, "a"), { recursive: true });
    await mkdir(join(repoRoot, "b"), { recursive: true });
    await writeFile(join(repoRoot, "a/A.slnx"), "<Solution />");
    await writeFile(
        join(repoRoot, "b/B.csproj"),
        '<Project Sdk="Microsoft.NET.Sdk"/>',
    );
    await writeFile(join(repoRoot, "global.json"), MTP_GLOBAL_JSON);
    await writeConfig(repoRoot, {
        dotnet: { workspaces: ["a/A.slnx", "b/B.csproj"] },
    });
    const scratch = { dir: null as string | null };
    const { runner, calls } = fakeRunner({}, true);
    try {
        // Act
        const result = await runDotNetStep({
            ctx: { mode: "no-fix", repoRoot, scratch },
            trackedFiles: [
                "a/A.slnx",
                "b/B.csproj",
                "global.json",
                ".defined.json",
            ],
            runner,
        });

        // Assert
        const scratchDir = scratch.dir;
        assert.ok(scratchDir !== null);
        assert.equal(result.status, "pass");
        const testTargets = calls
            .filter((call) => call[1] === "test")
            .map((call) => call.slice(2, 4));
        assert.deepEqual(testTargets, [
            ["--solution", join(scratchDir, "a/A.slnx")],
            ["--project", join(scratchDir, "b/B.csproj")],
        ]);
    } finally {
        cleanupScratch(scratch);
    }
});

test("DOTNET_TEST_RUNNER selects MTP without a global.json", async () => {
    // Arrange
    const repoRoot = await makeDotnetRepo();
    const scratch = { dir: null as string | null };
    const { runner, calls } = fakeRunner(resolvesSdk("11.0.101"), true);
    const env = {
        read: ({ name }: { name: string }) =>
            name === "DOTNET_TEST_RUNNER"
                ? "Microsoft.Testing.Platform"
                : undefined,
    };
    try {
        // Act
        const result = await runDotNetStep({
            ctx: { mode: "no-fix", repoRoot, scratch },
            trackedFiles: ["MyProj.csproj"],
            runner,
            env,
        });

        // Assert
        assert.equal(result.status, "pass");
        const scratchDir = scratch.dir;
        assert.ok(scratchDir !== null);
        assert.deepEqual(calls[4], [
            "dotnet",
            "test",
            "--project",
            join(scratchDir, "MyProj.csproj"),
            "--no-build",
            "--no-restore",
            scratchDir,
        ]);
    } finally {
        cleanupScratch(scratch);
    }
});

test("DOTNET_TEST_RUNNER VSTest overrides global.json MTP", async () => {
    // Arrange
    const repoRoot = await makeDotnetRepo();
    await writeFile(join(repoRoot, "global.json"), MTP_GLOBAL_JSON);
    const scratch = { dir: null as string | null };
    const { runner, calls } = fakeRunner(resolvesSdk("11.0.101"), true);
    const env = {
        read: ({ name }: { name: string }) =>
            name === "DOTNET_TEST_RUNNER" ? "VSTest" : undefined,
    };
    try {
        // Act
        const result = await runDotNetStep({
            ctx: { mode: "no-fix", repoRoot, scratch },
            trackedFiles: ["MyProj.csproj", "global.json"],
            runner,
            env,
        });

        // Assert
        assert.equal(result.status, "pass");
        const scratchDir = scratch.dir;
        assert.ok(scratchDir !== null);
        assert.deepEqual(calls[4], [
            "dotnet",
            "test",
            join(scratchDir, "MyProj.csproj"),
            "--no-build",
            "--no-restore",
            scratchDir,
        ]);
    } finally {
        cleanupScratch(scratch);
    }
});

// Why not use property here: each row is an unrecognised env override shape that must defer to global.json, not a law.
for (const row of [
    { label: "absent", value: undefined },
    { label: "empty", value: "" },
    { label: "space", value: " " },
    { label: "tab", value: "\t" },
    { label: "non-breaking space", value: "\u00a0" },
    { label: "unknown", value: "Other" },
]) {
    test(`unrecognised DOTNET_TEST_RUNNER (${row.label}) keeps the global.json MTP choice`, async () => {
        // Arrange
        const repoRoot = await makeDotnetRepo();
        await writeFile(join(repoRoot, "global.json"), MTP_GLOBAL_JSON);
        const scratch = { dir: null as string | null };
        const { runner, calls } = fakeRunner({}, true);
        const env = {
            read: ({ name }: { name: string }) =>
                name === "DOTNET_TEST_RUNNER" ? row.value : undefined,
        };
        try {
            // Act
            const result = await runDotNetStep({
                ctx: { mode: "no-fix", repoRoot, scratch },
                trackedFiles: ["MyProj.csproj", "global.json"],
                runner,
                env,
            });

            // Assert
            assert.equal(result.status, "pass");
            const scratchDir = scratch.dir;
            assert.ok(scratchDir !== null);
            assert.deepEqual(calls[3], [
                "dotnet",
                "test",
                "--project",
                join(scratchDir, "MyProj.csproj"),
                "--no-build",
                "--no-restore",
                scratchDir,
            ]);
        } finally {
            cleanupScratch(scratch);
        }
    });
}

// Why not use property here: each row is a case or whitespace variant the SDK normalises, not a value sweep.
for (const row of [
    { label: "lowercase vstest", value: "vstest" },
    { label: "uppercase VSTEST", value: "VSTEST" },
    { label: "padded VSTest", value: " VSTest " },
]) {
    test(`DOTNET_TEST_RUNNER ${row.label} overrides global.json MTP`, async () => {
        // Arrange
        const repoRoot = await makeDotnetRepo();
        await writeFile(join(repoRoot, "global.json"), MTP_GLOBAL_JSON);
        const scratch = { dir: null as string | null };
        const { runner, calls } = fakeRunner(resolvesSdk("11.0.101"), true);
        const env = {
            read: ({ name }: { name: string }) =>
                name === "DOTNET_TEST_RUNNER" ? row.value : undefined,
        };
        try {
            // Act
            const result = await runDotNetStep({
                ctx: { mode: "no-fix", repoRoot, scratch },
                trackedFiles: ["MyProj.csproj", "global.json"],
                runner,
                env,
            });

            // Assert
            assert.equal(result.status, "pass");
            const scratchDir = scratch.dir;
            assert.ok(scratchDir !== null);
            assert.deepEqual(calls[4], [
                "dotnet",
                "test",
                join(scratchDir, "MyProj.csproj"),
                "--no-build",
                "--no-restore",
                scratchDir,
            ]);
        } finally {
            cleanupScratch(scratch);
        }
    });
}

// Why not use property here: each row is a case or whitespace variant the SDK normalises, not a value sweep.
for (const row of [
    { label: "lowercase MTP", value: "microsoft.testing.platform" },
    { label: "uppercase MTP", value: "MICROSOFT.TESTING.PLATFORM" },
    { label: "padded MTP", value: " Microsoft.Testing.Platform " },
]) {
    test(`DOTNET_TEST_RUNNER ${row.label} overrides global.json VSTest`, async () => {
        // Arrange
        const repoRoot = await makeDotnetRepo();
        await writeFile(
            join(repoRoot, "global.json"),
            '{"test":{"runner":"VSTest"}}',
        );
        const scratch = { dir: null as string | null };
        const { runner, calls } = fakeRunner(resolvesSdk("11.0.101"), true);
        const env = {
            read: ({ name }: { name: string }) =>
                name === "DOTNET_TEST_RUNNER" ? row.value : undefined,
        };
        try {
            // Act
            const result = await runDotNetStep({
                ctx: { mode: "no-fix", repoRoot, scratch },
                trackedFiles: ["MyProj.csproj", "global.json"],
                runner,
                env,
            });

            // Assert
            assert.equal(result.status, "pass");
            const scratchDir = scratch.dir;
            assert.ok(scratchDir !== null);
            assert.deepEqual(calls[4], [
                "dotnet",
                "test",
                "--project",
                join(scratchDir, "MyProj.csproj"),
                "--no-build",
                "--no-restore",
                scratchDir,
            ]);
        } finally {
            cleanupScratch(scratch);
        }
    });
}

// Why not use property here: each row is a distinct SDK below 11 the working root can resolve to, not a value sweep.
for (const row of [
    {
        label: "an SDK 10 pin",
        globalJson: '{"sdk":{"version":"10.0.404"}}',
        resolved: "10.0.404",
    },
    {
        label: "an SDK 8 pin",
        globalJson: '{"sdk":{"version":"8.0.319"}}',
        resolved: "8.0.319",
    },
]) {
    test(`DOTNET_TEST_RUNNER is ignored when the working root resolves ${row.label}`, async () => {
        // Arrange
        const repoRoot = await makeDotnetRepo();
        await writeFile(join(repoRoot, "global.json"), row.globalJson);
        const scratch = { dir: null as string | null };
        const { runner, calls } = fakeRunner(resolvesSdk(row.resolved), true);
        const env = {
            read: ({ name }: { name: string }) =>
                name === "DOTNET_TEST_RUNNER"
                    ? "Microsoft.Testing.Platform"
                    : undefined,
        };
        try {
            // Act
            const result = await runDotNetStep({
                ctx: { mode: "no-fix", repoRoot, scratch },
                trackedFiles: ["MyProj.csproj", "global.json"],
                runner,
                env,
            });

            // Assert
            assert.equal(result.status, "pass");
            const scratchDir = scratch.dir;
            assert.ok(scratchDir !== null);
            const testCall = calls.find((call) => call[1] === "test");
            assert.deepEqual(testCall, [
                "dotnet",
                "test",
                join(scratchDir, "MyProj.csproj"),
                "--no-build",
                "--no-restore",
                scratchDir,
            ]);
        } finally {
            cleanupScratch(scratch);
        }
    });
}

test("DOTNET_TEST_RUNNER VSTest is ignored when the working root resolves an SDK 10 pin and global.json selects MTP", async () => {
    // Arrange
    const repoRoot = await makeDotnetRepo();
    await writeFile(
        join(repoRoot, "global.json"),
        '{"sdk":{"version":"10.0.404"},"test":{"runner":"Microsoft.Testing.Platform"}}',
    );
    const scratch = { dir: null as string | null };
    const { runner, calls } = fakeRunner(resolvesSdk("10.0.404"), true);
    const env = {
        read: ({ name }: { name: string }) =>
            name === "DOTNET_TEST_RUNNER" ? "VSTest" : undefined,
    };
    try {
        // Act
        const result = await runDotNetStep({
            ctx: { mode: "no-fix", repoRoot, scratch },
            trackedFiles: ["MyProj.csproj", "global.json"],
            runner,
            env,
        });

        // Assert
        assert.equal(result.status, "pass");
        const scratchDir = scratch.dir;
        assert.ok(scratchDir !== null);
        const testCall = calls.find((call) => call[1] === "test");
        assert.deepEqual(testCall, [
            "dotnet",
            "test",
            "--project",
            join(scratchDir, "MyProj.csproj"),
            "--no-build",
            "--no-restore",
            scratchDir,
        ]);
    } finally {
        cleanupScratch(scratch);
    }
});

// Why not use property here: each row is a distinct way the working root resolves to SDK 11 or later, not a value sweep.
for (const row of [
    {
        label: "an SDK 11 pin",
        globalJson: '{"sdk":{"version":"11.0.101"}}',
        resolved: "11.0.101",
    },
    {
        label: "a pre-release SDK 11 pin",
        globalJson: '{"sdk":{"version":"11.0.100-preview.1"}}',
        resolved: "11.0.100-preview.1",
    },
    {
        label: "a latestMajor rollForward over an SDK 10 pin",
        globalJson:
            '{"sdk":{"version":"10.0.100","rollForward":"latestMajor"}}',
        resolved: "11.0.101",
    },
    {
        label: "an SDK 12 pin",
        globalJson: '{"sdk":{"version":"12.0.100"}}',
        resolved: "12.0.100",
    },
    {
        label: "an SDK 11 pin with padded output",
        globalJson: '{"sdk":{"version":"11.0.101"}}',
        resolved: " 11.0.101 ",
    },
]) {
    test(`DOTNET_TEST_RUNNER applies when the working root resolves ${row.label}`, async () => {
        // Arrange
        const repoRoot = await makeDotnetRepo();
        await writeFile(join(repoRoot, "global.json"), row.globalJson);
        const scratch = { dir: null as string | null };
        const { runner, calls } = fakeRunner(resolvesSdk(row.resolved), true);
        const env = {
            read: ({ name }: { name: string }) =>
                name === "DOTNET_TEST_RUNNER"
                    ? "Microsoft.Testing.Platform"
                    : undefined,
        };
        try {
            // Act
            const result = await runDotNetStep({
                ctx: { mode: "no-fix", repoRoot, scratch },
                trackedFiles: ["MyProj.csproj", "global.json"],
                runner,
                env,
            });

            // Assert
            assert.equal(result.status, "pass");
            const scratchDir = scratch.dir;
            assert.ok(scratchDir !== null);
            const testCall = calls.find((call) => call[1] === "test");
            assert.deepEqual(testCall, [
                "dotnet",
                "test",
                "--project",
                join(scratchDir, "MyProj.csproj"),
                "--no-build",
                "--no-restore",
                scratchDir,
            ]);
        } finally {
            cleanupScratch(scratch);
        }
    });
}

// Why not use property here: each row is a distinct way dotnet --version fails to name an SDK, not a value sweep.
for (const row of [
    {
        label: "a non-zero exit with an SDK 10 version printed",
        outcome: { status: 145, stdout: "10.0.404\n" },
    },
    {
        label: "output with no version",
        outcome: { status: 0, stdout: "No SDK version was resolved.\n" },
    },
]) {
    test(`DOTNET_TEST_RUNNER applies as unpinned when dotnet --version gives ${row.label}`, async () => {
        // Arrange
        const repoRoot = await makeDotnetRepo();
        const scratch = { dir: null as string | null };
        const { runner, calls } = fakeRunner(
            { "dotnet --version": row.outcome },
            true,
        );
        const env = {
            read: ({ name }: { name: string }) =>
                name === "DOTNET_TEST_RUNNER"
                    ? "Microsoft.Testing.Platform"
                    : undefined,
        };
        try {
            // Act
            const result = await runDotNetStep({
                ctx: { mode: "no-fix", repoRoot, scratch },
                trackedFiles: ["MyProj.csproj"],
                runner,
                env,
            });

            // Assert
            assert.equal(result.status, "pass");
            const scratchDir = scratch.dir;
            assert.ok(scratchDir !== null);
            const testCall = calls.find((call) => call[1] === "test");
            assert.deepEqual(testCall, [
                "dotnet",
                "test",
                "--project",
                join(scratchDir, "MyProj.csproj"),
                "--no-build",
                "--no-restore",
                scratchDir,
            ]);
        } finally {
            cleanupScratch(scratch);
        }
    });
}

test("DOTNET_TEST_RUNNER is ignored when dotnet --version prints a warning above an SDK 10 version", async () => {
    // Arrange
    const repoRoot = await makeDotnetRepo();
    const scratch = { dir: null as string | null };
    const { runner, calls } = fakeRunner(
        {
            "dotnet --version": {
                status: 0,
                stdout: "warning: something\n10.0.404\n",
            },
        },
        true,
    );
    const env = {
        read: ({ name }: { name: string }) =>
            name === "DOTNET_TEST_RUNNER"
                ? "Microsoft.Testing.Platform"
                : undefined,
    };
    try {
        // Act
        const result = await runDotNetStep({
            ctx: { mode: "no-fix", repoRoot, scratch },
            trackedFiles: ["MyProj.csproj"],
            runner,
            env,
        });

        // Assert
        assert.equal(result.status, "pass");
        const scratchDir = scratch.dir;
        assert.ok(scratchDir !== null);
        const testCall = calls.find((call) => call[1] === "test");
        assert.deepEqual(testCall, [
            "dotnet",
            "test",
            join(scratchDir, "MyProj.csproj"),
            "--no-build",
            "--no-restore",
            scratchDir,
        ]);
    } finally {
        cleanupScratch(scratch);
    }
});

test("DOTNET_TEST_RUNNER MTP rejects a directory TOOL_WORKSPACE naming the env", async () => {
    // Arrange
    const repoRoot = await makeDotnetRepo();
    const scratch = { dir: null as string | null };
    const { runner, calls } = fakeRunner(resolvesSdk("11.0.101"), true);
    const env = {
        read: ({ name }: { name: string }) =>
            name === "TOOL_WORKSPACE"
                ? "/repo/tools"
                : name === "DOTNET_TEST_RUNNER"
                  ? "Microsoft.Testing.Platform"
                  : undefined,
    };
    try {
        // Act
        const result = await runDotNetStep({
            ctx: { mode: "no-fix", repoRoot, scratch },
            trackedFiles: ["MyProj.csproj"],
            runner,
            env,
        });

        // Assert
        assert.equal(result.status, "fail");
        assert.equal(
            result.notice,
            "dotnet: TOOL_WORKSPACE names a directory and DOTNET_TEST_RUNNER selects Microsoft.Testing.Platform — name the .sln, .slnx or .csproj file, or declare dotnet.workspaces",
        );
        // The read-only version probe is the only dotnet call: nothing was
        // restored, built or tested.
        const scratchDir = scratch.dir;
        assert.ok(scratchDir !== null);
        assert.deepEqual(calls, [["dotnet", "--version", scratchDir]]);
    } finally {
        cleanupScratch(scratch);
    }
});

test("MTP global.json rejects a directory TOOL_WORKSPACE before any dotnet call", async () => {
    // Arrange
    const repoRoot = await makeDotnetRepo();
    await writeFile(join(repoRoot, "global.json"), MTP_GLOBAL_JSON);
    const scratch = { dir: null as string | null };
    const { runner, calls } = fakeRunner({}, true);
    const env = {
        read: ({ name }: { name: string }) =>
            name === "TOOL_WORKSPACE" ? "/repo/tools" : undefined,
    };
    try {
        // Act
        const result = await runDotNetStep({
            ctx: { mode: "no-fix", repoRoot, scratch },
            trackedFiles: ["MyProj.csproj", "global.json"],
            runner,
            env,
        });

        // Assert
        assert.equal(result.status, "fail");
        assert.equal(
            result.notice,
            "dotnet: TOOL_WORKSPACE names a directory and global.json selects Microsoft.Testing.Platform — name the .sln, .slnx or .csproj file, or declare dotnet.workspaces",
        );
        assert.deepEqual(calls, []);
    } finally {
        cleanupScratch(scratch);
    }
});

// Why not use property here: each row is a distinct global.json document shape with its own parse outcome, not a value sweep.
for (const row of [
    { label: "no test key", content: "{}" },
    { label: "no runner", content: '{"test":{}}' },
    { label: "null test", content: '{"test":null}' },
    { label: "unparseable JSON", content: "not json" },
    { label: "null document", content: "null" },
    { label: "non-object document", content: '"x"' },
    { label: "another runner", content: '{"test":{"runner":"VSTest"}}' },
]) {
    test(`global.json ${row.label} keeps the VSTest positional test call`, async () => {
        // Arrange
        const repoRoot = await makeDotnetRepo();
        await writeFile(join(repoRoot, "global.json"), row.content);
        const scratch = { dir: null as string | null };
        const { runner, calls } = fakeRunner({}, true);
        try {
            // Act
            const result = await runDotNetStep({
                ctx: { mode: "no-fix", repoRoot, scratch },
                trackedFiles: ["MyProj.csproj", "global.json"],
                runner,
            });

            // Assert
            const scratchDir = scratch.dir;
            assert.ok(scratchDir !== null);
            assert.equal(result.status, "pass");
            assert.deepEqual(calls[3], [
                "dotnet",
                "test",
                join(scratchDir, "MyProj.csproj"),
                "--no-build",
                "--no-restore",
                scratchDir,
            ]);
        } finally {
            cleanupScratch(scratch);
        }
    });
}

test("testArgs rejects a directory workspace under MTP", () => {
    // Act & Assert
    assert.throws(
        () => testArgs({ workspace: "/repo/tools", platform: "mtp" }),
        /MTP requires a \.sln, \.slnx or \.csproj workspace/u,
    );
});
