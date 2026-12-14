// Tests for steps/test-hygiene.mts: the always-on rule pass as a gate step.
// Run: node --test runtime/steps/test-hygiene.test.mts

import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { runTestHygieneStep } from "./test-hygiene.mts";
import type { DefinedConfig } from "../lib/config.mts";

/** The empty config keeps a test independent of the checkout's .defined.json. */
const EMPTY_CONFIG = { version: "" } as DefinedConfig;

/** Run the step with an explicit config, so the real repo config never leaks in. */
function runHygiene(
    args: Parameters<typeof runTestHygieneStep>[0],
): ReturnType<typeof runTestHygieneStep> {
    return runTestHygieneStep({ config: EMPTY_CONFIG, ...args });
}

/** A reader that serves the given sources by repo-relative path. */
function readerFor(sources: Record<string, string>) {
    return async (path: string): Promise<string> => {
        const key = path.replace(/^\/repo\//u, "");
        const content = sources[key];
        if (content === undefined) {
            throw new Error(`unexpected read: ${path}`);
        }
        return content;
    };
}

test("skips in fix mode", async () => {
    // Arrange
    const sources = { "a.test.ts": 'it.only("works", () => {});' };

    // Act
    const result = await runHygiene({
        ctx: { mode: "fix", repoRoot: "/repo" },
        trackedFiles: ["a.test.ts"],
        reader: readerFor(sources),
    });

    // Assert
    assert.equal(result.status, "skip");
});

test("skips when no tracked file is a source", async () => {
    // Act
    const result = await runHygiene({
        ctx: { mode: "no-fix", repoRoot: "/repo" },
        trackedFiles: ["README.md", "assets/logo.png"],
        reader: readerFor({}),
    });

    // Assert
    assert.equal(result.status, "skip");
});

test("passes when the sources are clean", async () => {
    // Arrange
    const sources = {
        "a.test.ts":
            'import { it } from "node:test";\nimport assert from "node:assert/strict";\n\nit("works", () => {\n    // Act & Assert\n    assert.equal(value(), 1);\n});\n',
    };

    // Act
    const result = await runHygiene({
        ctx: { mode: "no-fix", repoRoot: "/repo" },
        trackedFiles: ["a.test.ts"],
        reader: readerFor(sources),
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /1 file\(s\) clean/u);
});

test("fails with one diagnostic per finding", async () => {
    // Arrange
    const sources = {
        "a.test.ts":
            'import { it } from "node:test";\n\nit.only("works", () => {\n    // Act\n    setup();\n    // Assert\n});\n',
    };

    // Act
    const result = await runHygiene({
        ctx: { mode: "no-fix", repoRoot: "/repo" },
        trackedFiles: ["a.test.ts"],
        reader: readerFor(sources),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(
        result.errors?.map((error) => ({
            kind: error.kind,
            rule: error.rule,
            file: error.file,
            line: error.line,
        })),
        [
            {
                kind: "finding",
                rule: "focused-test",
                file: "a.test.ts",
                line: 3,
            },
            {
                kind: "finding",
                rule: "no-assertions",
                file: "a.test.ts",
                line: 3,
            },
        ],
    );
});

test("reports a test file no declared suite command reaches", async () => {
    // Arrange — the scoped content file is clean; the inventory holds an orphan.
    const config = {
        version: "",
        coverage: {
            node: { command: "node --test 'unit/*.test.ts'" },
        },
    } as DefinedConfig;
    const sources = {
        "README.md": "# Repo\n",
        "src/orphan.test.ts": 'import { test } from "node:test";\n',
        "unit/b.test.ts": 'import { test } from "node:test";\n',
    };

    // Act — the scoped run names no test file, so discovery must see inventory.
    const result = await runHygiene({
        ctx: { mode: "no-fix", repoRoot: "/repo" },
        trackedFiles: ["README.md"],
        inventoryFiles: ["README.md", "src/orphan.test.ts", "unit/b.test.ts"],
        reader: readerFor(sources),
        config,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(
        result.errors?.map((error) => ({
            rule: error.rule,
            file: error.file,
            line: error.line,
        })),
        [
            {
                rule: "test-discovery-parity",
                file: "src/orphan.test.ts",
                line: 1,
            },
        ],
    );
});

test("passes discovery when every test file is reached", async () => {
    // Arrange
    const config = {
        version: "",
        coverage: {
            node: { command: "node --test 'unit/**/*.test.ts'" },
        },
    } as DefinedConfig;
    const sources = {
        "unit/a.test.ts": 'import { test } from "node:test";\n',
    };

    // Act
    const result = await runHygiene({
        ctx: { mode: "no-fix", repoRoot: "/repo" },
        trackedFiles: [],
        inventoryFiles: ["unit/a.test.ts"],
        reader: readerFor(sources),
        config,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /discovery clean/u);
});

test("an opaque suite command passes with an unproven notice", async () => {
    // Arrange
    const config = {
        version: "",
        coverage: { node: { command: "npm test" } },
    } as DefinedConfig;
    const sources = {
        "a.test.ts":
            'import { it } from "node:test";\nimport assert from "node:assert/strict";\n\nit("works", () => {\n    // Act & Assert\n    assert.equal(value(), 1);\n});\n',
    };

    // Act
    const result = await runHygiene({
        ctx: { mode: "no-fix", repoRoot: "/repo" },
        trackedFiles: ["a.test.ts"],
        inventoryFiles: ["a.test.ts"],
        reader: readerFor(sources),
        config,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /discovery unproven/u);
    assert.match(result.notice ?? "", /opaque/u);
});

test("errors when a declared suite script cannot be read", async () => {
    // Arrange
    const config = {
        version: "",
        coverage: { node: { command: "quality/tests.sh" } },
    } as DefinedConfig;

    // Act — the reader has no script source for the named path.
    const result = await runHygiene({
        ctx: { mode: "no-fix", repoRoot: "/repo" },
        trackedFiles: [],
        inventoryFiles: ["quality/tests.sh"],
        reader: readerFor({}),
        config,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /could not read "quality\/tests\.sh"/u);
});

test("an unreadable orphan source is an execution error", async () => {
    // Arrange
    const config = {
        version: "",
        coverage: { node: { command: "node --test 'unit/*.test.ts'" } },
    } as DefinedConfig;

    // Act — the orphan is not in the reader, so discovery cannot read its note.
    const result = await runHygiene({
        ctx: { mode: "no-fix", repoRoot: "/repo" },
        trackedFiles: [],
        inventoryFiles: ["src/orphan.test.ts"],
        reader: readerFor({}),
        config,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(
        result.notice ?? "",
        /could not read "src\/orphan\.test\.ts"/u,
    );
});

test("reports a collection finding through the step", async () => {
    // Arrange
    const sources = {
        "requests/users.yml": [
            "info:",
            "  name: Get users",
            "  type: http",
            "http:",
            "  method: GET",
            "  url: {{baseUrl}}/users",
        ].join("\n"),
    };

    // Act
    const result = await runHygiene({
        ctx: { mode: "no-fix", repoRoot: "/repo" },
        trackedFiles: ["requests/users.yml"],
        reader: readerFor(sources),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(
        result.errors?.map((error) => [error.rule, error.file]),
        [["no-tests", "requests/users.yml"]],
    );
});

test("errors when a source cannot be read", async () => {
    // Arrange
    const reader = async (): Promise<string> => {
        throw new Error("permission denied");
    };

    // Act
    const result = await runHygiene({
        ctx: { mode: "no-fix", repoRoot: "/repo" },
        trackedFiles: ["a.test.ts"],
        reader,
    });

    // Assert
    assert.equal(result.status, "error");
    assert.match(result.notice ?? "", /could not read "a\.test\.ts"/u);
    assert.match(result.notice ?? "", /permission denied/u);
});

test("reads the scoped files, untracked ones included", async () => {
    // Arrange
    const sources = {
        "fresh.test.ts":
            'import { it } from "node:test";\n\nit("works", () => {\n    setup();\n});\n',
    };

    // Act
    const result = await runHygiene({
        ctx: { mode: "no-fix", repoRoot: "/repo" },
        trackedFiles: ["fresh.test.ts"],
        reader: readerFor(sources),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(
        result.errors?.map((error) => [error.rule, error.file]),
        [
            ["missing-structure", "fresh.test.ts"],
            ["no-assertions", "fresh.test.ts"],
        ],
    );
});

test("reports a lead with no file selection", async () => {
    // Arrange — the same source, run once over the tracked scope and once
    // with the file named; scope changes, the rule set does not.
    const sources = {
        "lead.test.ts":
            'import { it } from "node:test";\nimport assert from "node:assert/strict";\n\nit("waits", async () => {\n    await sleep(5);\n    assert.equal(value(), 1);\n});\n',
    };
    const run = (reviewFiles?: string[]) =>
        runHygiene({
            ctx: { mode: "no-fix", repoRoot: "/repo" },
            trackedFiles: ["lead.test.ts"],
            ...(reviewFiles === undefined ? {} : { reviewFiles }),
            reader: readerFor(sources),
        });

    // Act
    const [tracked, reviewed] = await Promise.all([
        run(),
        run(["lead.test.ts"]),
    ]);

    // Assert — both surfaces report the same findings.
    assert.equal(tracked.status, "fail");
    assert.equal(reviewed.status, "fail");
    const expected = ["missing-structure", "sleep"];
    assert.deepEqual(
        tracked.errors?.map((error) => error.rule),
        expected,
    );
    assert.deepEqual(
        reviewed.errors?.map((error) => error.rule),
        expected,
    );
});

test("reads a named file from disk", async () => {
    // Arrange
    const repoRoot = await mkdtemp(join(tmpdir(), "quality-hygiene-"));
    await mkdir(join(repoRoot, "tests"));
    await writeFile(
        join(repoRoot, "tests", "bad.test.ts"),
        'import { it } from "node:test";\nimport assert from "node:assert/strict";\n\nit.only("works", () => {\n    assert.equal(value(), 1);\n});\n',
    );
    try {
        // Act
        const result = await runHygiene({
            ctx: { mode: "no-fix", repoRoot },
            trackedFiles: ["tests/bad.test.ts"],
        });

        // Assert
        assert.equal(result.status, "fail");
        assert.deepEqual(
            result.errors?.map((error) => error.rule),
            ["focused-test", "missing-structure"],
        );
    } finally {
        await rm(repoRoot, { recursive: true, force: true });
    }
});

/** A minimal .NET test project the discovery checks recognise. */
const DOTNET_TEST_PROJECT = [
    '<Project Sdk="Microsoft.NET.Sdk">',
    "  <ItemGroup>",
    '    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.0.0" />',
    "  </ItemGroup>",
    "</Project>",
    "",
].join("\n");

test("passes .NET discovery when the declared target reaches the test project", async () => {
    // Arrange
    const config = {
        version: "",
        coverage: { dotnet: { command: "dotnet test tests/Unit/Unit.csproj" } },
    } as DefinedConfig;

    // Act
    const result = await runHygiene({
        ctx: { mode: "no-fix", repoRoot: "/repo" },
        trackedFiles: [],
        inventoryFiles: ["tests/Unit/Unit.csproj"],
        reader: readerFor({ "tests/Unit/Unit.csproj": DOTNET_TEST_PROJECT }),
        config,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /discovery clean/u);
});

test("reports a .NET test project the declared target does not reach", async () => {
    // Arrange
    const config = {
        version: "",
        coverage: { dotnet: { command: "dotnet test tests/Api/Api.csproj" } },
    } as DefinedConfig;
    const sources = {
        "tests/Unit/Unit.csproj": DOTNET_TEST_PROJECT,
        "tests/Api/Api.csproj": '<Project Sdk="Microsoft.NET.Sdk"></Project>\n',
    };

    // Act
    const result = await runHygiene({
        ctx: { mode: "no-fix", repoRoot: "/repo" },
        trackedFiles: [],
        inventoryFiles: ["tests/Unit/Unit.csproj", "tests/Api/Api.csproj"],
        reader: readerFor(sources),
        config,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(
        result.errors?.map((error) => ({
            rule: error.rule,
            file: error.file,
            line: error.line,
        })),
        [
            {
                rule: "dotnet-test-discovery-parity",
                file: "tests/Unit/Unit.csproj",
                line: 1,
            },
        ],
    );
});

test("passes .NET discovery with omitted projects disclosed as a selection notice", async () => {
    // Arrange
    const config = {
        version: "",
        dotnet: { testProjects: ["tests/Unit/Unit.csproj"] },
        coverage: {
            dotnet: { command: "dotnet test tests/Unit/Unit.csproj" },
        },
    } as DefinedConfig;
    const sources = {
        "tests/Unit/Unit.csproj": DOTNET_TEST_PROJECT,
        "tests/Api/Api.csproj": DOTNET_TEST_PROJECT,
    };

    // Act
    const result = await runHygiene({
        ctx: { mode: "no-fix", repoRoot: "/repo" },
        trackedFiles: [],
        inventoryFiles: ["tests/Unit/Unit.csproj", "tests/Api/Api.csproj"],
        reader: readerFor(sources),
        config,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.deepEqual(result.notices, [
        {
            kind: "selection",
            file: ".defined.json",
            message:
                "dotnet.testProjects: 1 tracked test project(s) omitted from discovery parity",
        },
    ]);
});

test("a failing .NET discovery still carries the selection notice", async () => {
    // Arrange
    const config = {
        version: "",
        dotnet: {
            testProjects: ["tests/Unit/Unit.csproj", "tests/Api/Api.csproj"],
        },
        coverage: {
            dotnet: { command: "dotnet test tests/Unit/Unit.csproj" },
        },
    } as DefinedConfig;
    const sources = {
        "tests/Unit/Unit.csproj": DOTNET_TEST_PROJECT,
        "tests/Api/Api.csproj": DOTNET_TEST_PROJECT,
        "tests/Extra/Extra.csproj": DOTNET_TEST_PROJECT,
    };

    // Act
    const result = await runHygiene({
        ctx: { mode: "no-fix", repoRoot: "/repo" },
        trackedFiles: [],
        inventoryFiles: [
            "tests/Unit/Unit.csproj",
            "tests/Api/Api.csproj",
            "tests/Extra/Extra.csproj",
        ],
        reader: readerFor(sources),
        config,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(
        result.errors?.map((error) => error.file),
        ["tests/Api/Api.csproj"],
    );
    assert.deepEqual(result.notices, [
        {
            kind: "selection",
            file: ".defined.json",
            message:
                "dotnet.testProjects: 1 tracked test project(s) omitted from discovery parity",
        },
    ]);
});

test("an opaque .NET command passes with an unproven notice", async () => {
    // Arrange
    const config = {
        version: "",
        coverage: { dotnet: { command: "make test" } },
    } as DefinedConfig;

    // Act
    const result = await runHygiene({
        ctx: { mode: "no-fix", repoRoot: "/repo" },
        trackedFiles: [],
        inventoryFiles: ["tests/Unit/Unit.csproj"],
        reader: readerFor({ "tests/Unit/Unit.csproj": DOTNET_TEST_PROJECT }),
        config,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /discovery unproven/u);
    assert.match(result.notice ?? "", /opaque/u);
});
