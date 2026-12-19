// Tests for core/test-review/dotnet-discovery.mts: .NET test-project discovery
// parity. Pure detector; project and solution contents are injected.
// Run: node --test runtime/core/test-review/dotnet-discovery.test.mts

import assert from "node:assert/strict";
import { test } from "node:test";

import {
    DOTNET_DISCOVERY_RULE,
    isProjectFile,
    isSolutionFile,
    isTestProject,
    reviewDotnetDiscovery,
} from "./dotnet-discovery.mts";

const TEST_PROJECT = [
    '<Project Sdk="Microsoft.NET.Sdk">',
    "  <ItemGroup>",
    '    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.0.0" />',
    "  </ItemGroup>",
    "</Project>",
    "",
].join("\n");

const APP_PROJECT = '<Project Sdk="Microsoft.NET.Sdk"></Project>\n';

test("a project target reaches its own test project", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj"],
        command: "dotnet test tests/Unit/Unit.csproj --no-build",
        fileContents: new Map([["tests/Unit/Unit.csproj", TEST_PROJECT]]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("a solution target reaches the projects it names", () => {
    // Arrange
    const solution = [
        "Microsoft Visual Studio Solution File, Format Version 12.00",
        'Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Unit", "tests\\Unit\\Unit.csproj", "{11111111-1111-1111-1111-111111111111}"',
        "EndProject",
    ].join("\n");

    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["App.sln", "tests/Unit/Unit.csproj"],
        command: "dotnet test App.sln",
        fileContents: new Map([
            ["App.sln", solution],
            ["tests/Unit/Unit.csproj", TEST_PROJECT],
        ]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("an slnx solution target reaches the projects it names", () => {
    // Arrange
    const solution = [
        "<Solution>",
        '  <Project Path="tests/Unit/Unit.csproj" />',
        "</Solution>",
    ].join("\n");

    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["App.slnx", "tests/Unit/Unit.csproj"],
        command: "dotnet test App.slnx",
        fileContents: new Map([
            ["App.slnx", solution],
            ["tests/Unit/Unit.csproj", TEST_PROJECT],
        ]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("a directory target at the repo root reaches root projects", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj"],
        command: "dotnet test .",
        fileContents: new Map([["tests/Unit/Unit.csproj", TEST_PROJECT]]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("a root directory target with a trailing slash reaches root projects", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj"],
        command: "dotnet test ./",
        fileContents: new Map([["tests/Unit/Unit.csproj", TEST_PROJECT]]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("a root directory target with a backslash slash reaches root projects", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj"],
        command: "dotnet test .\\",
        fileContents: new Map([["tests/Unit/Unit.csproj", TEST_PROJECT]]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("a directory target reaches the projects beneath it", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj", "tests/Api/Api.csproj"],
        command: "dotnet test tests",
        fileContents: new Map([
            ["tests/Unit/Unit.csproj", TEST_PROJECT],
            ["tests/Api/Api.csproj", APP_PROJECT],
        ]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("an unreached test project reports with the rule id and the remedy", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj", "tests/Api/Api.csproj"],
        command: "dotnet test tests/Api/Api.csproj",
        fileContents: new Map([
            ["tests/Unit/Unit.csproj", TEST_PROJECT],
            ["tests/Api/Api.csproj", APP_PROJECT],
        ]),
    });

    // Assert
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0]?.rule, DOTNET_DISCOVERY_RULE);
    assert.equal(result.findings[0]?.file, "tests/Unit/Unit.csproj");
    assert.match(result.findings[0]?.message ?? "", /not reached/u);
    assert.match(result.findings[0]?.message ?? "", /Why use/u);
    assert.doesNotMatch(
        result.findings[0]?.message ?? "",
        /coverage\.dotnet\.command "/u,
        "the finding must not repeat the whole command per project",
    );
});

test("a non-test project is ignored", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["src/App/App.csproj"],
        command: "dotnet test src/App/App.csproj",
        fileContents: new Map([["src/App/App.csproj", APP_PROJECT]]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("a project-file why-note suppresses a deliberate exclusion", () => {
    // Arrange
    const noted = [
        "<!-- Why use dotnet-test-discovery-parity here: the integration suite",
        "     runs in its own pipeline job. -->",
        TEST_PROJECT,
    ].join("\n");

    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: [
            "tests/Integration/Integration.csproj",
            "tests/Unit/Unit.csproj",
        ],
        command: "dotnet test tests/Unit/Unit.csproj",
        fileContents: new Map([
            ["tests/Integration/Integration.csproj", noted],
            ["tests/Unit/Unit.csproj", TEST_PROJECT],
        ]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("a vacuous why-note does not suppress", () => {
    // Arrange
    const noted = [
        "<!-- Why use dotnet-test-discovery-parity here: intentional -->",
        TEST_PROJECT,
    ].join("\n");

    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Integration/Integration.csproj"],
        command: "dotnet test tests/Unit/Unit.csproj",
        fileContents: new Map([
            ["tests/Integration/Integration.csproj", noted],
            ["tests/Unit/Unit.csproj", TEST_PROJECT],
        ]),
    });

    // Assert
    assert.equal(result.findings.length, 1);
});

test("a vacuous project-file why-note does not suppress an unreached project", () => {
    // Arrange
    const noted = [
        "<!-- Why use dotnet-test-discovery-parity here: intentional -->",
        TEST_PROJECT,
    ].join("\n");

    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: [
            "tests/Integration/Integration.csproj",
            "tests/Unit/Unit.csproj",
        ],
        command: "dotnet test tests/Unit/Unit.csproj",
        fileContents: new Map([
            ["tests/Integration/Integration.csproj", noted],
            ["tests/Unit/Unit.csproj", TEST_PROJECT],
        ]),
    });

    // Assert
    assert.deepEqual(
        result.findings.map((finding) => finding.file),
        ["tests/Integration/Integration.csproj"],
    );
});

test("a target-less command uses the sole root solution", () => {
    // Arrange
    const solution = [
        'Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Unit", "tests/Unit/Unit.csproj", "{11111111-1111-1111-1111-111111111111}"',
    ].join("\n");

    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["App.sln", "tests/Unit/Unit.csproj"],
        command: "dotnet test",
        fileContents: new Map([
            ["App.sln", solution],
            ["tests/Unit/Unit.csproj", TEST_PROJECT],
        ]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("a target-less command with several root solutions is unproven", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["One.sln", "Two.sln"],
        command: "dotnet test",
        fileContents: new Map([
            ["One.sln", ""],
            ["Two.sln", ""],
        ]),
    });

    // Assert
    assert.deepEqual(result.findings, []);
    assert.match(result.unproven ?? "", /several solutions/u);
});

test("a command that is not a readable dotnet test is unproven", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj"],
        command: "npm test",
        fileContents: new Map([["tests/Unit/Unit.csproj", TEST_PROJECT]]),
    });

    // Assert
    assert.deepEqual(result.findings, []);
    assert.match(result.unproven ?? "", /opaque/u);
});

test("a command carrying shell expansion is unproven", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj"],
        command: "dotnet test $(find . -name '*.csproj')",
        fileContents: new Map([["tests/Unit/Unit.csproj", TEST_PROJECT]]),
    });

    // Assert
    assert.deepEqual(result.findings, []);
    assert.match(result.unproven ?? "", /shell expansion/u);
});

test("an unread solution is unproven, never clean", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["App.sln", "tests/Unit/Unit.csproj"],
        command: "dotnet test App.sln",
        fileContents: new Map([["tests/Unit/Unit.csproj", TEST_PROJECT]]),
    });

    // Assert
    assert.deepEqual(result.findings, []);
    assert.match(result.unproven ?? "", /not read/u);
});

test("a target naming no tracked project reports at the config", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj"],
        command: "dotnet test tests/Missing/Missing.csproj",
        fileContents: new Map([["tests/Unit/Unit.csproj", TEST_PROJECT]]),
    });

    // Assert
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0]?.file, ".defined.json");
    assert.match(result.findings[0]?.message ?? "", /names no tracked/u);
});

test("project names are recognised by their suffix", () => {
    // Act & Assert
    assert.deepEqual(
        ["src/App/App.csproj", "src/App/App.fsproj", "App.csproj"].map(
            isProjectFile,
        ),
        [true, false, true],
    );
});

test("solution names are recognised by either suffix", () => {
    // Act & Assert
    assert.deepEqual(
        ["App.sln", "App.slnx", "App.sln.bak"].map(isSolutionFile),
        [true, true, false],
    );
});

test("the test-project markers are matched case-insensitively", () => {
    // Act & Assert
    assert.deepEqual(
        [
            "<Project><IsTestProject>TRUE</IsTestProject></Project>",
            '<Project><PackageReference Include="NUnit" /></Project>',
            TEST_PROJECT,
            APP_PROJECT,
        ].map(isTestProject),
        [true, true, true, false],
    );
});

test("a solution resolves project paths against its own directory", () => {
    // Arrange — a solution under build/ names a project one level up.
    const solution = [
        'Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Unit", "..\\tests\\Unit\\Unit.csproj", "{11111111-1111-1111-1111-111111111111}"',
    ].join("\n");

    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["build/App.sln", "tests/Unit/Unit.csproj"],
        command: "dotnet test build/App.sln",
        fileContents: new Map([
            ["build/App.sln", solution],
            ["tests/Unit/Unit.csproj", TEST_PROJECT],
        ]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("an absolute dotnet binary is still recognised", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj"],
        command: "/usr/bin/dotnet test tests/Unit/Unit.csproj",
        fileContents: new Map([["tests/Unit/Unit.csproj", TEST_PROJECT]]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("a solution naming no projects is unproven", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["App.sln", "tests/Unit/Unit.csproj"],
        command: "dotnet test App.sln",
        fileContents: new Map([
            ["App.sln", "Microsoft Visual Studio Solution File"],
            ["tests/Unit/Unit.csproj", TEST_PROJECT],
        ]),
    });

    // Assert
    assert.deepEqual(result.findings, []);
    assert.match(result.unproven ?? "", /names no tracked project/u);
});

test("a target that is neither file, solution nor directory is stale", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj"],
        command: "dotnet test tests/missing",
        fileContents: new Map([["tests/Unit/Unit.csproj", TEST_PROJECT]]),
    });

    // Assert
    assert.equal(result.findings.length, 1);
    assert.match(result.findings[0]?.message ?? "", /names no tracked/u);
});

test("a target-less command uses the sole root project", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["Unit.csproj"],
        command: "dotnet test",
        fileContents: new Map([["Unit.csproj", TEST_PROJECT]]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("a target-less command with several root projects is unproven", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["One.csproj", "Two.csproj"],
        command: "dotnet test",
        fileContents: new Map([
            ["One.csproj", APP_PROJECT],
            ["Two.csproj", APP_PROJECT],
        ]),
    });

    // Assert
    assert.deepEqual(result.findings, []);
    assert.match(result.unproven ?? "", /ambiguous/u);
});

test("a project whose content was not read is unproven", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj"],
        command: "dotnet test tests/Unit/Unit.csproj",
        fileContents: new Map(),
    });

    // Assert
    assert.deepEqual(result.findings, []);
    assert.match(result.unproven ?? "", /not read/u);
});

test("a target preceded by value-taking flags is read, not the flag value", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["App.sln", "tests/Unit/Unit.csproj"],
        command:
            "dotnet test -c Release --filter FullyQualifiedName~Unit App.sln",
        fileContents: new Map([
            [
                "App.sln",
                'Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Unit", "tests/Unit/Unit.csproj", "{11111111-1111-1111-1111-111111111111}"',
            ],
            ["tests/Unit/Unit.csproj", TEST_PROJECT],
        ]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("a target-less command with no root solution or project is unproven", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["lib/Core/Core.csproj"],
        command: "dotnet test",
        fileContents: new Map([["lib/Core/Core.csproj", APP_PROJECT]]),
    });

    // Assert
    assert.deepEqual(result.findings, []);
    assert.match(result.unproven ?? "", /no solution or project/u);
});

test("a testProjects allowlist judges only listed projects and reports the omitted ones", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj", "tests/Api/Api.csproj"],
        command: "dotnet test tests/Unit/Unit.csproj",
        fileContents: new Map([
            ["tests/Unit/Unit.csproj", TEST_PROJECT],
            ["tests/Api/Api.csproj", TEST_PROJECT],
        ]),
        testProjects: ["tests/Unit/Unit.csproj"],
    });

    // Assert
    assert.deepEqual(result, {
        findings: [],
        unproven: null,
        omitted: ["tests/Api/Api.csproj"],
    });
});

test("an allowlisted test project the declared suite does not reach still reports", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj", "tests/Api/Api.csproj"],
        command: "dotnet test tests/Unit/Unit.csproj",
        fileContents: new Map([
            ["tests/Unit/Unit.csproj", TEST_PROJECT],
            ["tests/Api/Api.csproj", TEST_PROJECT],
        ]),
        testProjects: ["tests/Unit/Unit.csproj", "tests/Api/Api.csproj"],
    });

    // Assert
    assert.deepEqual(
        result.findings.map((finding) => finding.file),
        ["tests/Api/Api.csproj"],
    );
    assert.equal(result.unproven, null);
    assert.equal(result.omitted, undefined);
});

test("a testProjects entry naming no tracked test project reports at the config", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj"],
        command: "dotnet test tests/Unit/Unit.csproj",
        fileContents: new Map([["tests/Unit/Unit.csproj", TEST_PROJECT]]),
        testProjects: ["tests/Unit/Unit.csproj", "tests/Ghost/Ghost.csproj"],
    });

    // Assert
    assert.deepEqual(
        result.findings.map((finding) => [finding.file, finding.message]),
        [
            [
                ".defined.json",
                'dotnet.testProjects entry "tests/Ghost/Ghost.csproj" names no tracked test project',
            ],
        ],
    );
    assert.equal(result.omitted, undefined);
});

test("a testProjects entry naming a non-test project reports at the config", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj", "src/App/App.csproj"],
        command: "dotnet test tests/Unit/Unit.csproj",
        fileContents: new Map([
            ["tests/Unit/Unit.csproj", TEST_PROJECT],
            ["src/App/App.csproj", APP_PROJECT],
        ]),
        testProjects: ["tests/Unit/Unit.csproj", "src/App/App.csproj"],
    });

    // Assert
    assert.deepEqual(
        result.findings.map((finding) => [finding.file, finding.message]),
        [
            [
                ".defined.json",
                'dotnet.testProjects entry "src/App/App.csproj" names no tracked test project',
            ],
        ],
    );
    assert.equal(result.omitted, undefined);
});

const SUBDIR_SOLUTION = [
    "<Solution>",
    '  <Project Path="../tests/Unit/Unit.csproj" />',
    "</Solution>",
].join("\n");

function subdirSolutionInput(command: string) {
    return {
        trackedFiles: ["build/App.slnx", "tests/Unit/Unit.csproj"],
        command,
        fileContents: new Map([
            ["build/App.slnx", SUBDIR_SOLUTION],
            ["tests/Unit/Unit.csproj", TEST_PROJECT],
        ]),
    };
}

test("a flag-first MTP command reaches the --solution target", () => {
    // Act
    const result = reviewDotnetDiscovery(
        subdirSolutionInput(
            "dotnet test --coverage --coverage-output-format cobertura --coverage-output /w/TestResults/coverage.cobertura.xml --solution build/App.slnx",
        ),
    );

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("an attached --solution= target reaches the solution projects", () => {
    // Act
    const result = reviewDotnetDiscovery(
        subdirSolutionInput("dotnet test --solution=build/App.slnx"),
    );

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("a --project target reaches its project", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj"],
        command: "dotnet test --project tests/Unit/Unit.csproj",
        fileContents: new Map([["tests/Unit/Unit.csproj", TEST_PROJECT]]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("a --solution option without a value is unproven", () => {
    // Act
    const result = reviewDotnetDiscovery(
        subdirSolutionInput("dotnet test --solution"),
    );

    // Assert
    assert.deepEqual(result.findings, []);
    assert.match(result.unproven ?? "", /--solution/u);
});

test("a --project option value with shell expansion is unproven", () => {
    // Act
    const result = reviewDotnetDiscovery({
        trackedFiles: ["tests/Unit/Unit.csproj"],
        command: 'dotnet test --project "$PROJ"',
        fileContents: new Map([["tests/Unit/Unit.csproj", TEST_PROJECT]]),
    });

    // Assert
    assert.deepEqual(result.findings, []);
    assert.match(result.unproven ?? "", /shell expansion/u);
});

test("an attached --solution= option with no value is unproven", () => {
    // Act
    const result = reviewDotnetDiscovery(
        subdirSolutionInput("dotnet test --solution="),
    );

    // Assert
    assert.deepEqual(result.findings, []);
    assert.match(result.unproven ?? "", /--solution/u);
});

test("a target option after the -- separator is not read as a target", () => {
    // Act
    const result = reviewDotnetDiscovery(
        subdirSolutionInput("dotnet test -- --solution build/App.slnx"),
    );

    // Assert
    assert.deepEqual(result.findings, []);
    assert.match(result.unproven ?? "", /root holds no solution or project/u);
});
