// Tests for setup.mts: bootstrap installs only the opted-in artefacts.
// Run: node --test runtime/setup.test.mts

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { fixtureGitEnv } from "../lib/proc.mts";
import { nodeEnv } from "./lib/adapters/env.mts";
import { BLOCK_START } from "./lib/agents-block.mts";
import { SEED_TOKENS } from "./core/config-parse.mts";
import { checkSetup, runSetup } from "./setup.mts";

// The gate's read-only verify lends GIT_DIR/GIT_WORK_TREE/GIT_OPTIONAL_LOCKS
// to scratch children; this fixture suite removes them from the test process so
// its git commands target their own temporary repositories.
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_OPTIONAL_LOCKS"]) {
    delete process.env[key];
}

async function makeTempRepo(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "quality-setup-"));
    spawnSync("git", ["init", "-q", root], {
        env: fixtureGitEnv({ env: nodeEnv.all() }),
    });
    return root;
}

/** Track a written file, so `git ls-files` reports it. */
function trackFile(repo: string, path: string): void {
    spawnSync("git", ["-C", repo, "add", path], {
        env: fixtureGitEnv({ env: nodeEnv.all() }),
    });
}

/** Declare the seed allowlist this run opts into. */
async function writeSeed(repo: string, seed: string[]): Promise<void> {
    await writeFile(
        join(repo, ".defined.json"),
        `${JSON.stringify({ version: "deadbeef", seed })}\n`,
    );
}

// Why use assertion-in-loop here: one table of absent artefacts shares one
// behaviour, and the path is the assertion message.
test("runSetup installs nothing unless seed names it", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        // Act
        await runSetup({ startDir: repo });

        // Assert
        assert.ok(
            (await readFile(join(repo, ".defined.json"), "utf8")).length > 0,
        );
        for (const path of [
            ".editorconfig",
            ".gitattributes",
            "eslint.config.mjs",
            "Directory.Build.props",
            ".github/workflows/defined--verify.yml",
            "AGENTS.md",
        ]) {
            await assert.rejects(
                () => readFile(join(repo, path), "utf8"),
                { code: "ENOENT" },
                `${path} is installed only when seed names it`,
            );
        }
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("runSetup seeds Directory.Build.props only when opted in, whatever is tracked", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeFile(join(repo, "App.csproj"), "<Project/>");
        trackFile(repo, "App.csproj");

        // Act
        await runSetup({ startDir: repo });

        // Assert
        await assert.rejects(
            () => readFile(join(repo, "Directory.Build.props"), "utf8"),
            { code: "ENOENT" },
            "a tracked .NET project does not opt the props in",
        );
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("the seeded Directory.Build.props leaves the language version to the target framework", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeSeed(repo, ["dotnetProps"]);

        // Act
        await runSetup({ startDir: repo });

        // Assert — pinning latest makes SDK 11 format net10 code into syntax the
        // SDK 10 host cannot compile; the TFM default and repo-owned targets rule.
        const props = await readFile(
            join(repo, "Directory.Build.props"),
            "utf8",
        );
        assert.doesNotMatch(props, /<LangVersion>/u);
        assert.match(props, /<TargetFramework>net10\.0<\/TargetFramework>/u);
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("runSetup installs the artefact each seed token names", async () => {
    // Arrange
    const landed: boolean[] = [];
    for (const token of SEED_TOKENS) {
        const repo = await makeTempRepo();
        try {
            await writeSeed(repo, [token]);

            // Act
            await runSetup({ startDir: repo });

            // Assert
            landed.push(await hasArtefact(repo, token));
        } finally {
            await rm(repo, { recursive: true, force: true });
        }
    }
    assert.deepEqual(
        landed,
        SEED_TOKENS.map(() => true),
    );
});

test("runSetup seeds the tough-love tsconfig defaults", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeSeed(repo, ["tsconfig"]);

        // Act
        await runSetup({ startDir: repo });

        // Assert
        const { compilerOptions = {} } = JSON.parse(
            await readFile(join(repo, "tsconfig.json"), "utf8"),
        ) as { compilerOptions?: Record<string, unknown> };
        assert.equal(compilerOptions.strict, true, "strict");
        assert.equal(
            compilerOptions.noUncheckedIndexedAccess,
            true,
            "noUncheckedIndexedAccess",
        );
        assert.equal(
            compilerOptions.moduleResolution,
            "nodenext",
            "moduleResolution",
        );
        assert.deepEqual(compilerOptions.types, ["node"], "types");
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("the seeded tsconfig leaves exactOptionalPropertyTypes out of the default", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeSeed(repo, ["tsconfig"]);

        // Act
        await runSetup({ startDir: repo });

        // Assert
        const { compilerOptions = {} } = JSON.parse(
            await readFile(join(repo, "tsconfig.json"), "utf8"),
        ) as { compilerOptions?: Record<string, unknown> };
        assert.notEqual(
            compilerOptions.exactOptionalPropertyTypes,
            true,
            "the deferred tightening must not arrive without its own dated entry",
        );
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

/** True when the artefact the token installs is present with its content. */
async function hasArtefact(
    repo: string,
    token: (typeof SEED_TOKENS)[number],
): Promise<boolean> {
    const paths: Record<(typeof SEED_TOKENS)[number], string> = {
        editorconfig: ".editorconfig",
        gitattributes: ".gitattributes",
        eslintConfig: "eslint.config.mjs",
        dotnetProps: "Directory.Build.props",
        tsconfig: "tsconfig.json",
        agentsBlock: "AGENTS.md",
        workflow: ".github/workflows/defined--verify.yml",
    };
    try {
        const content = await readFile(join(repo, paths[token]), "utf8");
        return token === "agentsBlock" ? content.includes(BLOCK_START) : true;
    } catch {
        return false;
    }
}

test("runSetup replaces a differing opted-in file", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeFile(join(repo, ".editorconfig"), "indent_size = 2\n");
        await writeSeed(repo, ["editorconfig"]);

        // Act
        await runSetup({ startDir: repo, notifyFn: () => {} });

        // Assert
        assert.ok(
            (await readFile(join(repo, ".editorconfig"), "utf8")).includes(
                "root = true",
            ),
            "an opted-in file is brought back to the gate copy",
        );
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("runSetup names each restored file on the advisory sink", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeFile(join(repo, ".editorconfig"), "indent_size = 2\n");
        await mkdir(join(repo, ".github", "workflows"), { recursive: true });
        await writeFile(
            join(repo, ".github", "workflows", "defined--verify.yml"),
            "name: old\n",
        );
        await writeSeed(repo, ["editorconfig", "workflow"]);
        const lines: string[] = [];

        // Act
        await runSetup({
            startDir: repo,
            notifyFn: (line) => lines.push(line),
        });

        // Assert
        assert.deepEqual(lines, [
            "defined: restored gate-owned .editorconfig from standards/.editorconfig, .github/workflows/defined--verify.yml from standards/workflows/defined--verify.yml to the gate copy (review with git diff)",
        ]);
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("runSetup restores a hand-edited seeded eslint config", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeFile(
            join(repo, "eslint.config.mjs"),
            "export default [];\n",
        );
        await writeSeed(repo, ["eslintConfig"]);

        // Act
        await runSetup({ startDir: repo, notifyFn: () => {} });

        // Assert
        assert.equal(
            await readFile(join(repo, "eslint.config.mjs"), "utf8"),
            await readFile(
                join(
                    import.meta.dirname,
                    "..",
                    "standards",
                    "eslint.config.mjs",
                ),
                "utf8",
            ),
            "the installed file is the gate copy, byte for byte",
        );
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("the eslintConfig token installs the config and its rule modules, and drift is per file", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeSeed(repo, ["eslintConfig"]);

        // Act — setup installs the pair.
        await runSetup({ startDir: repo });

        // Assert
        const installed = await checkSetup({ startDir: repo });
        assert.deepEqual(
            installed.files
                .filter((file) => file.name.endsWith(".mjs"))
                .map((file) => [file.name, file.status]),
            [
                ["eslint.config.mjs", "present"],
                ["eslint-env.mjs", "present"],
                ["cognitive-complexity.mjs", "present"],
                ["no-boolean-flag.mjs", "present"],
                ["duplicate-shapes.mjs", "present"],
                ["regex-density.mjs", "present"],
                ["ast-walk.mjs", "present"],
            ],
            "one token owns every file",
        );

        // Act — edit only the rule module.
        await writeFile(join(repo, "cognitive-complexity.mjs"), "// edited\n");
        const drifted = await checkSetup({ startDir: repo });

        // Assert
        assert.deepEqual(
            drifted.files
                .filter((file) => file.name.endsWith(".mjs"))
                .map((file) => [file.name, file.status]),
            [
                ["eslint.config.mjs", "present"],
                ["eslint-env.mjs", "present"],
                ["cognitive-complexity.mjs", "drift"],
                ["no-boolean-flag.mjs", "present"],
                ["duplicate-shapes.mjs", "present"],
                ["regex-density.mjs", "present"],
                ["ast-walk.mjs", "present"],
            ],
            "each installed file is judged on its own content",
        );
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

// Why use assertion-in-loop here: the loop covers one import set, and the
// specifier is the assertion message.
test("the seeded config's relative imports resolve beside it", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeSeed(repo, ["eslintConfig"]);

        // Act
        await runSetup({ startDir: repo });

        // Assert — the config and every file it imports travel as one pair.
        const config = await readFile(join(repo, "eslint.config.mjs"), "utf8");
        const specifiers = [...config.matchAll(/from\s+"(\.\/[^"]+)"/gu)].map(
            (match) => match[1]!,
        );
        assert.ok(specifiers.length > 0, "the config imports a sibling");
        for (const specifier of specifiers) {
            assert.ok(
                existsSync(join(repo, specifier)),
                `${specifier} must install beside the config`,
            );
        }
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

// Why use assertion-in-loop here: one upgrade, one pair, and the file name is
// the assertion message.
test("a repo seeded before the rule module existed gains it on the next run", async () => {
    // Arrange — the pre-existing consumer: a stale config, no rule module.
    const repo = await makeTempRepo();
    try {
        await writeFile(
            join(repo, "eslint.config.mjs"),
            "export default [];\n",
        );
        await writeSeed(repo, ["eslintConfig"]);

        // Act
        await runSetup({ startDir: repo, notifyFn: () => {} });

        // Assert
        for (const name of [
            "eslint.config.mjs",
            "eslint-env.mjs",
            "cognitive-complexity.mjs",
            "no-boolean-flag.mjs",
            "duplicate-shapes.mjs",
            "regex-density.mjs",
            "ast-walk.mjs",
        ]) {
            assert.equal(
                await readFile(join(repo, name), "utf8"),
                await readFile(
                    join(import.meta.dirname, "..", "standards", name),
                    "utf8",
                ),
                `${name} is the gate copy`,
            );
        }
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("runSetup stays quiet when it only installs or leaves files alone", async () => {
    // Arrange — a first run installs the absent file and must stay quiet.
    const repo = await makeTempRepo();
    try {
        await writeSeed(repo, ["editorconfig"]);
        const lines: string[] = [];
        await runSetup({
            startDir: repo,
            notifyFn: (line) => lines.push(line),
        });

        // Act — the second run leaves the identical file unchanged.
        await runSetup({
            startDir: repo,
            notifyFn: (line) => lines.push(line),
        });

        // Assert
        assert.deepEqual(lines, []);
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("runSetup leaves an unopted file untouched", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeFile(join(repo, ".editorconfig"), "indent_size = 2\n");

        // Act
        await runSetup({ startDir: repo });

        // Assert
        assert.equal(
            await readFile(join(repo, ".editorconfig"), "utf8"),
            "indent_size = 2\n",
            "the repo owns every artefact it does not opt in",
        );
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("runSetup leaves a present workflow untouched when it is not opted in", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await mkdir(join(repo, ".github", "workflows"), { recursive: true });
        await writeFile(
            join(repo, ".github", "workflows", "defined--verify.yml"),
            "name: Stale\n",
        );

        // Act
        await runSetup({ startDir: repo });

        // Assert
        assert.equal(
            await readFile(
                join(repo, ".github/workflows/defined--verify.yml"),
                "utf8",
            ),
            "name: Stale\n",
        );
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("dotnet.disable alone does not gate seeding", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeFile(
            join(repo, ".defined.json"),
            `${JSON.stringify({
                version: "deadbeef",
                dotnet: { disable: true },
                seed: ["dotnetProps"],
            })}\n`,
        );

        // Act
        await runSetup({ startDir: repo });

        // Assert
        assert.ok(
            (
                await readFile(join(repo, "Directory.Build.props"), "utf8")
            ).includes("<Project>"),
            "step execution and file ownership are different concerns",
        );
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("checkSetup checks nothing when nothing is opted in", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        // Act
        const check = await checkSetup({ startDir: repo });

        // Assert
        assert.deepEqual(check.files, []);
        assert.equal(check.agents, undefined);
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("seed order does not change the check order", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeSeed(repo, ["workflow", "editorconfig"]);

        // Act
        const check = await checkSetup({ startDir: repo });

        // Assert
        assert.deepEqual(
            check.files.map((c) => c.name),
            [".editorconfig", ".github/workflows/defined--verify.yml"],
        );
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("runSetup seeds a pinned .defined.json when the repo has none", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        // Act
        await runSetup({ startDir: repo });

        // Assert
        const raw = await readFile(join(repo, ".defined.json"), "utf8");
        const config = JSON.parse(raw) as { version?: string };
        assert.match(
            config.version ?? "",
            /^[0-9a-f]{12}$/u,
            "version must be the 12-char pinhash of tool-versions.env",
        );
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("runSetup never overwrites an existing .defined.json", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        const mine = {
            version: "deadbeef",
            coverage: { node: { command: "npm t" } },
        };
        await writeFile(
            join(repo, ".defined.json"),
            `${JSON.stringify(mine)}\n`,
        );

        // Act
        await runSetup({ startDir: repo });

        // Assert
        const raw = await readFile(join(repo, ".defined.json"), "utf8");
        assert.deepEqual(JSON.parse(raw), mine);
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("runSetup preserves pre-existing AGENTS.md content outside the block", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        const mine = "# My Project\n\nOnly my conventions live here.\n";
        await writeFile(join(repo, "AGENTS.md"), mine);
        await writeSeed(repo, ["agentsBlock"]);

        // Act
        await runSetup({ startDir: repo });

        // Assert
        const agents = await readFile(join(repo, "AGENTS.md"), "utf8");
        assert.ok(
            agents.startsWith(mine.trimStart().slice(0, "# My Project".length)),
        );
        assert.ok(agents.includes(mine));
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("runSetup is idempotent: re-run leaves AGENTS.md byte-identical", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeSeed(repo, ["agentsBlock"]);
        await runSetup({ startDir: repo });
        const first = await readFile(join(repo, "AGENTS.md"), "utf8");

        // Act — the second bootstrap must change nothing.
        await runSetup({ startDir: repo });

        // Assert
        assert.equal(await readFile(join(repo, "AGENTS.md"), "utf8"), first);
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("runSetup brings a drifted managed workflow back to the gate copy", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        const target = join(
            repo,
            ".github",
            "workflows",
            "defined--verify.yml",
        );
        await mkdir(join(repo, ".github", "workflows"), { recursive: true });
        await writeFile(target, "name: Stale\n");
        await writeSeed(repo, ["workflow"]);

        // Act
        await runSetup({ startDir: repo, notifyFn: () => {} });

        // Assert
        assert.doesNotMatch(
            await readFile(target, "utf8"),
            /name: Stale/u,
            "a managed workflow is updated so the gate pin propagates",
        );
        const check = await checkSetup({ startDir: repo });
        assert.equal(
            check.files.find(
                (c) => c.name === ".github/workflows/defined--verify.yml",
            )?.status,
            "present",
        );
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("checkSetup reports absent artifacts and present after setup", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeSeed(repo, [...SEED_TOKENS]);

        // Act — an untouched repo has no artefacts.
        const before = await checkSetup({ startDir: repo });

        // Assert — one file per seeded token except the AGENTS block itself;
        // `eslintConfig` owns the config and its sibling modules.
        const fileStatuses = SEED_TOKENS.filter(
            (token) => token !== "agentsBlock",
        ).flatMap((token) =>
            token === "eslintConfig"
                ? [
                      "absent",
                      "absent",
                      "absent",
                      "absent",
                      "absent",
                      "absent",
                      "absent",
                  ]
                : ["absent"],
        );
        assert.deepEqual(
            before.files.map((c) => c.status),
            fileStatuses,
        );
        assert.equal(before.agents, "absent");

        // Act — setup installs them.
        await runSetup({ startDir: repo });
        const after = await checkSetup({ startDir: repo });

        // Assert
        assert.deepEqual(
            after.files.map((c) => c.status),
            fileStatuses.map(() => "present"),
        );
        assert.equal(after.agents, "present");
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("checkSetup reports drift when the managed workflow differs", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        const target = join(
            repo,
            ".github",
            "workflows",
            "defined--verify.yml",
        );
        await mkdir(join(repo, ".github", "workflows"), { recursive: true });
        await writeFile(target, "name: Mine\n");
        await writeSeed(repo, ["workflow"]);

        // Act
        const check = await checkSetup({ startDir: repo });

        // Assert
        assert.equal(
            check.files.find(
                (c) => c.name === ".github/workflows/defined--verify.yml",
            )?.status,
            "drift",
        );
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("checkSetup reports drift when the seeded eslint config differs", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeSeed(repo, ["eslintConfig"]);
        await runSetup({ startDir: repo });
        await writeFile(
            join(repo, "eslint.config.mjs"),
            "export default [];\n",
        );

        // Act
        const check = await checkSetup({ startDir: repo });

        // Assert
        assert.equal(
            check.files.find((c) => c.name === "eslint.config.mjs")?.status,
            "drift",
        );
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("runSetup removes the eslint example sidecar when the repo has no config", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeFile(join(repo, "eslint.config.defined.mjs"), "// stale\n");

        // Act
        await runSetup({ startDir: repo });

        // Assert
        await assert.rejects(
            () => readFile(join(repo, "eslint.config.defined.mjs"), "utf8"),
            { code: "ENOENT" },
            "a stale sidecar must not survive bootstrap (#62: deleted/renamed paths)",
        );
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("runSetup prunes the eslint sidecar exclusion from .git/info/exclude", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await mkdir(join(repo, ".git", "info"), { recursive: true });
        await writeFile(
            join(repo, ".git", "info", "exclude"),
            "# keep\nother\neslint.config.defined.mjs\n",
        );

        // Act
        await runSetup({ startDir: repo });

        // Assert
        const exclude = await readFile(
            join(repo, ".git", "info", "exclude"),
            "utf8",
        );
        assert.equal(
            exclude.split("\n").includes("eslint.config.defined.mjs"),
            false,
            "the stale example must not stay excluded",
        );
        assert.ok(exclude.includes("keep"), "unrelated exclusions preserved");
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("checkSetup_weakenedConfigAndUnoptedFile_reportsOnlyConfigDrift", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await writeFile(
            join(repo, ".defined.json"),
            `${JSON.stringify({ version: "deadbeef", eslint: { disable: true } })}\n`,
        );
        await runSetup({ startDir: repo });
        await writeFile(
            join(repo, ".editorconfig"),
            "root = true\nend_of_line = crlf\n",
        );

        // Act
        const check = await checkSetup({ startDir: repo });

        // Assert
        const configDrift = check.drift.filter(
            (notice) => notice.kind === "config",
        );
        assert.ok(configDrift.length > 0, "a config drift notice is reported");
        assert.ok(
            configDrift.some((notice) =>
                notice.message.includes("eslint.disable"),
            ),
            "the config drift notice names eslint.disable",
        );
        assert.equal(
            check.drift.some((notice) => notice.file === ".editorconfig"),
            false,
            "a differing unopted file yields no notice",
        );
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});

test("checkSetup_bootstrappedRepoWithoutOverrides_reportsNoDrift", async () => {
    // Arrange
    const repo = await makeTempRepo();
    try {
        await runSetup({ startDir: repo });

        // Act
        const check = await checkSetup({ startDir: repo });

        // Assert
        assert.deepEqual(check.drift, []);
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
});
