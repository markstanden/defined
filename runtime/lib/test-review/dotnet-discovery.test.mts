// Tests for lib/test-review/dotnet-discovery.mts: .NET test-project discovery
// parity. Pure detector; project and solution contents are injected.
// Run: node --test runtime/lib/test-review/dotnet-discovery.test.mts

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

function report(
    input: Parameters<typeof reviewDotnetDiscovery>[0],
): ReturnType<typeof reviewDotnetDiscovery> {
    return reviewDotnetDiscovery(input);
}

test("a project target reaches its own test project", () => {
    // Act
    const result = report({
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
    const result = report({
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
    const result = report({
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

test("a directory target reaches the projects beneath it", () => {
    // Act
    const result = report({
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
    const result = report({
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
});

test("a non-test project is ignored", () => {
    // Act
    const result = report({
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
    const result = report({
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
    const result = report({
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

test("a target-less command uses the sole root solution", () => {
    // Arrange
    const solution = [
        'Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Unit", "tests/Unit/Unit.csproj", "{11111111-1111-1111-1111-111111111111}"',
    ].join("\n");

    // Act
    const result = report({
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
    const result = report({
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
    const result = report({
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
    const result = report({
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
    const result = report({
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
    const result = report({
        trackedFiles: ["tests/Unit/Unit.csproj"],
        command: "dotnet test tests/Missing/Missing.csproj",
        fileContents: new Map([["tests/Unit/Unit.csproj", TEST_PROJECT]]),
    });

    // Assert
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0]?.file, ".defined.json");
    assert.match(result.findings[0]?.message ?? "", /names no tracked/u);
});

test("project and solution names are recognised by their suffixes", () => {
    // Act & Assert
    assert.deepEqual(
        [
            "src/App/App.csproj",
            "src/App/App.fsproj",
            "App.sln",
            "App.slnx",
            "App.sln.bak",
        ].map((file) => [isProjectFile(file), isSolutionFile(file)]),
        [
            [true, false],
            [false, false],
            [false, true],
            [false, true],
            [false, false],
        ],
    );
});

test("the test-project markers are matched case-insensitively", () => {
    // Act & Assert
    assert.deepEqual(
        [
            "<Project><IsTestProject>true</IsTestProject></Project>",
            TEST_PROJECT,
            APP_PROJECT,
        ].map(isTestProject),
        [true, true, false],
    );
});

test("a solution resolves project paths against its own directory", () => {
    // Arrange — a solution under build/ names a project one level up.
    const solution = [
        'Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Unit", "..\\tests\\Unit\\Unit.csproj", "{11111111-1111-1111-1111-111111111111}"',
    ].join("\n");

    // Act
    const result = report({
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
    const result = report({
        trackedFiles: ["tests/Unit/Unit.csproj"],
        command: "/usr/bin/dotnet test tests/Unit/Unit.csproj",
        fileContents: new Map([["tests/Unit/Unit.csproj", TEST_PROJECT]]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("a solution naming no projects is unproven", () => {
    // Act
    const result = report({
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
    const result = report({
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
    const result = report({
        trackedFiles: ["Unit.csproj"],
        command: "dotnet test",
        fileContents: new Map([["Unit.csproj", TEST_PROJECT]]),
    });

    // Assert
    assert.deepEqual(result, { findings: [], unproven: null });
});

test("a target-less command with several root projects is unproven", () => {
    // Act
    const result = report({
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
    const result = report({
        trackedFiles: ["tests/Unit/Unit.csproj"],
        command: "dotnet test tests/Unit/Unit.csproj",
        fileContents: new Map(),
    });

    // Assert
    assert.deepEqual(result.findings, []);
    assert.match(result.unproven ?? "", /not read/u);
});
