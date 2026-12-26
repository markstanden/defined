// Tests for steps/dotnet-coverage.mts: Cobertura parser + minimum gate.
// Runner injected, so no host binaries are needed here.
// Run: node --test runtime/steps/dotnet-coverage.test.mts

import assert from "node:assert/strict";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";

import type { CommandResult } from "../../lib/proc.mts";
import {
    checkMinimums,
    parseCobertura,
    parseCoberturaFiles,
    parseCoberturaReports,
    parseRate,
    rebaseCoberturaFilenames,
    runDotNetCoverageStep,
    type CoberturaRate,
} from "./dotnet-coverage.mts";
import { cleanupScratch } from "../lib/scratch.mts";
import {
    applyBaseConfig,
    applyBaseFiles,
    resetBaseConfig,
    resetBaseFiles,
} from "../core/base-session.mts";
import {
    cleanupTempDirs,
    fakeRunner,
    makeTempDir,
    runCoverageScenario,
    setupCoverageRepo,
    TEST_SHA,
} from "../test-helpers.mts";

afterEach(cleanupTempDirs);
afterEach(resetBaseFiles);
afterEach(resetBaseConfig);

/**
 * A runner that simulates the consumer's coverage command: on `sh` it writes
 * the given Cobertura XML into `cwd` (the repo in fix mode, the scratch in
 * no-fix) and records every call.
 */
function reportWriterRunner({
    calls,
    xml,
    location,
}: {
    calls: string[][];
    xml: string;
    location: string;
}): typeof import("../../lib/proc.mts").run {
    return (async ({ cmd, args, cwd }) => {
        calls.push([cmd, ...(args ?? []), cwd ?? ""]);
        if (cmd === "sh") {
            const target = join(cwd!, location);
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, xml);
        }
        return {
            status: 0,
            stdout: "",
            stderr: "",
            signal: null,
            timedOut: false,
            cancelled: false,
            truncated: false,
        } satisfies CommandResult;
    }) as typeof import("../../lib/proc.mts").run;
}

/**
 * A Cobertura report with one class per file. `hits` is the per-line hit count,
 * so a zero is an uncovered line and a positive value a covered one.
 */
function classReport({
    lineRate,
    classes,
}: {
    lineRate: string;
    classes: { file: string; hits: number[] }[];
}): string {
    const classXml = classes
        .map(
            ({ file, hits }) =>
                `<class name="${file}" filename="${file}" line-rate="1" branch-rate="1"><lines>${hits
                    .map((hit, index) => `<line number="${index + 1}" hits="${hit}"/>`)
                    .join("")}</lines></class>`,
        )
        .join("");
    return `<coverage line-rate="${lineRate}" branch-rate="1"><packages><package name="P" line-rate="${lineRate}" branch-rate="1"><classes>${classXml}</classes></package></packages></coverage>`;
}

/** One class report with a `<sources>` root and an explicit class filename. */
function sourcedClassReport({
    source,
    filename,
    hits,
}: {
    source: string;
    filename: string;
    hits: number[];
}): string {
    const lines = hits.map((hit, index) => `<line number="${index + 1}" hits="${hit}"/>`).join("");
    return `<coverage line-rate="1" branch-rate="1"><sources><source>${source}</source></sources><packages><package name="P" line-rate="1" branch-rate="1"><classes><class name="A" filename="${filename}" line-rate="1" branch-rate="1"><lines>${lines}</lines></class></classes></package></packages></coverage>`;
}

const SAMPLE_XML = `<?xml version="1.0" encoding="utf-8"?><coverage line-rate="0.85" branch-rate="0.7" version="1.9" timestamp="1234" lines-covered="85" lines-valid="100" branches-covered="35" branches-valid="50">
  <sources><source>/src</source></sources>
  <packages>
    <package name="MyLib" line-rate="0.85" branch-rate="0.7" complexity="10">
      <classes>
        <class name="Foo" filename="Foo.cs" line-rate="0.85" branch-rate="0.7">
          <methods>
            <method name="Bar" signature="()" line-rate="1" branch-rate="1">
              <lines>
                <line number="1" hits="5"/>
              </lines>
            </method>
          </methods>
          <lines>
            <line number="1" hits="5"/>
          </lines>
        </class>
      </classes>
    </package>
  </packages>
</coverage>`;

// --- parseCobertura ---

/** A summary rate written exactly as a report does (`rate("0.85")`). */
const rate = (text: string): CoberturaRate => parseRate(text)!;

test("parseCobertura extracts line and branch rates exactly", () => {
    // Act
    const summary = parseCobertura({ content: SAMPLE_XML });

    // Assert
    assert.deepEqual(summary.lineRate, { value: 85n, scale: 2 });
    assert.deepEqual(summary.branchRate, { value: 7n, scale: 1 });
});

test("parseCobertura handles integer-style rates", () => {
    // Arrange
    const xml = '<coverage line-rate="1" branch-rate="0.5"></coverage>';

    // Act
    const summary = parseCobertura({ content: xml });

    // Assert
    assert.deepEqual(summary.lineRate, { value: 1n, scale: 0 });
    assert.deepEqual(summary.branchRate, { value: 5n, scale: 1 });
});

test("parseRate ignores a rate that is not a plain decimal", () => {
    // Act & Assert
    assert.equal(parseRate("8.5e-1"), undefined);
});

test("parseCobertura returns zero when rates absent", () => {
    // Arrange
    const xml = "<coverage></coverage>";

    // Act
    const summary = parseCobertura({ content: xml });

    // Assert
    assert.deepEqual(summary.lineRate, { value: 0n, scale: 0 });
    assert.equal(summary.branchRate, undefined);
});

test("parseCobertura returns zero for empty content", () => {
    // Act
    const summary = parseCobertura({ content: "" });

    // Assert
    assert.deepEqual(summary.lineRate, { value: 0n, scale: 0 });
    assert.equal(summary.branchRate, undefined);
});

test("parseCoberturaFiles merges classes by filename", () => {
    // Arrange — two classes in one file, plus a second file.
    const xml = `
        <coverage line-rate="0.75" branch-rate="1">
          <packages><package name="P" line-rate="0.75" branch-rate="1">
            <classes>
              <class name="A" filename="src/a.cs" line-rate="1" branch-rate="1">
                <lines>
                  <line number="1" hits="1"/>
                  <line number="2" hits="1"/>
                </lines>
              </class>
              <class name="A.Nested" filename="src/a.cs" line-rate="0.5" branch-rate="1">
                <lines>
                  <line number="3" hits="1"/>
                  <line number="4" hits="0"/>
                </lines>
              </class>
              <class name="B" filename="src/b.cs" line-rate="1" branch-rate="1">
                <lines><line number="1" hits="2"/></lines>
              </class>
            </classes>
          </package></packages>
        </coverage>`;

    // Act
    const files = parseCoberturaFiles({ content: xml });

    // Assert
    assert.deepEqual(files, [
        {
            path: "src/a.cs",
            linesFound: 4,
            linesHit: 3,
            branchesFound: 0,
            branchesHit: 0,
        },
        {
            path: "src/b.cs",
            linesFound: 1,
            linesHit: 1,
            branchesFound: 0,
            branchesHit: 0,
        },
    ]);
});

test("parseCoberturaFiles reads a line's condition coverage as branches", () => {
    // Arrange — one line carries a 1/2 condition; the other is branch-free.
    const xml = `
        <coverage line-rate="1" branch-rate="0.5">
          <packages><package name="P" line-rate="1" branch-rate="0.5">
            <classes>
              <class name="A" filename="src/a.cs" line-rate="1" branch-rate="0.5">
                <lines>
                  <line number="1" hits="1" branch="True" condition-coverage="50% (1/2)"/>
                  <line number="2" hits="1" branch="False"/>
                </lines>
              </class>
            </classes>
          </package></packages>
        </coverage>`;

    // Act
    const files = parseCoberturaFiles({ content: xml });

    // Assert
    assert.deepEqual(files, [
        {
            path: "src/a.cs",
            linesFound: 2,
            linesHit: 2,
            branchesFound: 2,
            branchesHit: 1,
        },
    ]);
});

test("parseCoberturaFiles returns no files for a summary-only report", () => {
    // Act
    const files = parseCoberturaFiles({
        content: '<coverage line-rate="0.9" branch-rate="0.8"></coverage>',
    });

    // Assert
    assert.deepEqual(files, []);
});

test("parseCoberturaFiles normalises a file URL and a relative path", () => {
    // Arrange — a `file://` name, a `./` name and a class with no filename.
    const xml = `
        <coverage line-rate="1" branch-rate="1">
          <packages><package name="P" line-rate="1" branch-rate="1">
            <classes>
              <class name="A" filename="file://src/a.cs" line-rate="1" branch-rate="1"><lines><line number="1" hits="1"/></lines></class>
              <class name="B" filename="./src/b.cs" line-rate="1" branch-rate="1"><lines><line number="1" hits="1"/></lines></class>
              <class name="Nameless" line-rate="1" branch-rate="1"><lines><line number="1" hits="1"/></lines></class>
              <class name="Empty" filename="src/c.cs" line-rate="0" branch-rate="0"></class>
            </classes>
          </package></packages>
        </coverage>`;

    // Act
    const files = parseCoberturaFiles({ content: xml });

    // Assert
    assert.deepEqual(
        files.map((file) => file.path),
        ["src/a.cs", "src/b.cs", "src/c.cs"],
    );
    assert.equal(files[2]?.linesFound, 0);
});

test("parseCoberturaFiles tolerates a line with no number or hits", () => {
    // Arrange — a bare line, a missing hits attribute and an unreadable condition.
    const xml = `
        <coverage line-rate="1" branch-rate="1">
          <packages><package name="P" line-rate="1" branch-rate="1">
            <classes>
              <class name="A" filename="src/a.cs" line-rate="1" branch-rate="1">
                <lines>
                  <line/>
                  <line number="2"/>
                  <line number="3" hits="1" condition-coverage="none"/>
                </lines>
              </class>
            </classes>
          </package></packages>
        </coverage>`;

    // Act
    const files = parseCoberturaFiles({ content: xml });

    // Assert
    assert.deepEqual(files, [
        {
            path: "src/a.cs",
            linesFound: 2,
            linesHit: 1,
            branchesFound: 0,
            branchesHit: 0,
        },
    ]);
});

// --- rebaseCoberturaFilenames ---

// Why not use property here: each row is a distinct Cobertura path shape with its own resolution branch.
for (const row of [
    {
        label: "root-relative coverlet path",
        source: "/",
        filename: "home/mark/repos/app/src/Core/Greeter.cs",
    },
    {
        label: "absolute path",
        source: "/",
        filename: "/home/mark/repos/app/src/Core/Greeter.cs",
    },
    {
        label: "file URL",
        source: "/",
        filename: "file:///home/mark/repos/app/src/Core/Greeter.cs",
    },
    {
        label: "absolute source root with a relative filename",
        source: "/home/mark/repos/app",
        filename: "src/Core/Greeter.cs",
    },
    {
        label: "relative source root",
        source: "src",
        filename: "Core/Greeter.cs",
    },
    {
        label: "empty source root",
        source: "",
        filename: "src/Core/Greeter.cs",
    },
]) {
    test(`rebaseCoberturaFilenames rebases a ${row.label}`, () => {
        // Arrange
        const xml = sourcedClassReport({
            source: row.source,
            filename: row.filename,
            hits: [1],
        });

        // Act
        const result = rebaseCoberturaFilenames({
            content: xml,
            workingRoot: "/home/mark/repos/app",
        });

        // Assert
        assert.match(result, /filename="src\/Core\/Greeter\.cs"/u);
    });
}

test("rebaseCoberturaFilenames leaves a report with no sources untouched", () => {
    // Arrange
    const xml =
        '<coverage line-rate="1" branch-rate="1"><packages><package name="P" line-rate="1" branch-rate="1"><classes><class name="A" filename="src/a.cs" line-rate="1" branch-rate="1"><lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>';

    // Act
    const result = rebaseCoberturaFilenames({
        content: xml,
        workingRoot: "/work/repo",
    });

    // Assert
    assert.equal(result, xml);
});

test("rebaseCoberturaFilenames leaves an empty sources block untouched", () => {
    // Arrange
    const xml = sourcedClassReport({
        source: "",
        filename: "src/a.cs",
        hits: [1],
    }).replace("<sources><source></source></sources>", "<sources></sources>");

    // Act
    const result = rebaseCoberturaFilenames({
        content: xml,
        workingRoot: "/work/repo",
    });

    // Assert
    assert.equal(result, xml);
});

test("rebaseCoberturaFilenames leaves a class without a filename untouched", () => {
    // Arrange
    const xml = sourcedClassReport({
        source: "/",
        filename: "ignored",
        hits: [1],
    }).replace(' filename="ignored"', "");

    // Act
    const result = rebaseCoberturaFilenames({
        content: xml,
        workingRoot: "/work/repo",
    });

    // Assert
    assert.equal(result, xml);
});

test("rebaseCoberturaFilenames leaves a path outside the working root as written", () => {
    // Arrange
    const xml = sourcedClassReport({
        source: "/",
        filename: "other/src/a.cs",
        hits: [1],
    });

    // Act
    const result = rebaseCoberturaFilenames({
        content: xml,
        workingRoot: "/work/repo",
    });

    // Assert
    assert.match(result, /filename="other\/src\/a\.cs"/u);
});

test("rebaseCoberturaFilenames preserves XML-escaped filenames", () => {
    // Arrange
    const xml = sourcedClassReport({
        source: "/",
        filename: "work/repo/src/A&amp;B&quot;C&apos;D&lt;E&gt;F.cs",
        hits: [1],
    });

    // Act
    const result = rebaseCoberturaFilenames({
        content: xml,
        workingRoot: "/work/repo",
    });

    // Assert
    assert.match(result, /filename="src\/A&amp;B&quot;C'D&lt;E&gt;F\.cs"/u);
});

test("a coverlet root-relative report passes the source population check", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                dotnet: {
                    command: "dotnet test",
                    minimums: { line: 100 },
                    source: ["src/**/*.cs"],
                },
            },
        },
        reportPath: "coverage.cobertura.xml",
        reportContent: sourcedClassReport({
            source: "/",
            filename: `${dir.slice(1)}/src/Core/Greeter.cs`,
            hits: [1],
        }),
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");

    // Act
    const { result } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["App.csproj", "src/Core/Greeter.cs"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert
    assert.equal(result.status, "pass");
});

test("reports with different source roots merge onto one repo-relative file", async () => {
    // Arrange — each report covers one of src/a.cs's two lines; only the
    // rebased merge reaches the 100% per-file floor.
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                dotnet: {
                    command: "dotnet test",
                    reports: ["reports/one.xml", "reports/two.xml"],
                    minimums: { line: 80 },
                    fileMinimums: { line: 100 },
                },
            },
        },
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");
    mkdirSync(join(dir, "reports"), { recursive: true });
    writeFileSync(
        join(dir, "reports/one.xml"),
        sourcedClassReport({
            source: "/",
            filename: `${dir.slice(1)}/src/a.cs`,
            hits: [1, 0],
        }),
    );
    writeFileSync(
        join(dir, "reports/two.xml"),
        sourcedClassReport({
            source: dir,
            filename: "src/a.cs",
            hits: [0, 1],
        }),
    );

    // Act
    const { result } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["App.csproj", "src/a.cs"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert
    assert.equal(result.status, "pass");
});

// --- checkMinimums ---

test("checkMinimums passes when above line minimum", () => {
    // Act
    const result = checkMinimums({
        summary: { lineRate: rate("0.9"), branchRate: rate("0.8") },
        minimums: { line: 80 },
    });

    // Assert
    assert.equal(result.pass, true);
    assert.equal(result.failures.length, 0);
});

test("checkMinimums fails when below line minimum", () => {
    // Act
    const result = checkMinimums({
        summary: { lineRate: rate("0.7"), branchRate: rate("0.8") },
        minimums: { line: 80 },
    });

    // Assert
    assert.equal(result.pass, false);
    assert.equal(result.failures.length, 1);
    assert.match(result.failures[0]!, /line:.*70\.0%.*80%/u);
});

test("checkMinimums passes when no line minimum is declared", () => {
    // Act
    const result = checkMinimums({
        summary: { lineRate: rate("0"), branchRate: undefined },
        minimums: {},
    });

    // Assert
    assert.equal(result.pass, true);
    assert.deepEqual(result.failures, []);
});

test("checkMinimums passes a declared branch minimum when met", () => {
    // Act
    const result = checkMinimums({
        summary: { lineRate: rate("0.9"), branchRate: rate("0.8") },
        minimums: { line: 80, branch: 70 },
    });

    // Assert
    assert.equal(result.pass, true);
    assert.deepEqual(result.failures, []);
});

test("a scale-zero rate is rendered exactly in a failure message", () => {
    // Act — `"0"` is 0%, below a 1% minimum.
    const result = checkMinimums({
        summary: { lineRate: rate("0"), branchRate: undefined },
        minimums: { line: 1 },
    });

    // Assert
    assert.deepEqual(result.failures, ["line: 0.0% (0) < 1% minimum"]);
});

test("checkMinimums checks branch when configured", () => {
    // Act
    const result = checkMinimums({
        summary: { lineRate: rate("0.9"), branchRate: rate("0.6") },
        minimums: { line: 80, branch: 70 },
    });

    // Assert
    assert.equal(result.pass, false);
    assert.equal(result.failures.length, 1);
    assert.match(result.failures[0]!, /branch:.*60\.0%.*70%/u);
});

test("checkMinimums fails on missing branch data when branch minimum configured", () => {
    // Act
    const result = checkMinimums({
        summary: { lineRate: rate("0.9"), branchRate: undefined },
        minimums: { line: 80, branch: 70 },
    });

    // Assert
    assert.equal(result.pass, false);
    assert.equal(result.failures.length, 1);
    assert.match(result.failures[0]!, /no branch-rate data/u);
});

test("checkMinimums fails on function minimum (no function data in Cobertura)", () => {
    // Act
    const result = checkMinimums({
        summary: { lineRate: rate("0.9"), branchRate: rate("0.8") },
        minimums: { line: 80, function: 70 },
    });

    // Assert
    assert.equal(result.pass, false);
    assert.equal(result.failures.length, 1);
    assert.match(result.failures[0]!, /no function coverage/u);
});

test("checkMinimums reports multiple failures", () => {
    // Act
    const result = checkMinimums({
        summary: { lineRate: rate("0.5"), branchRate: rate("0.5") },
        minimums: { line: 80, branch: 70 },
    });

    // Assert
    assert.equal(result.pass, false);
    assert.equal(result.failures.length, 2);
});

// Why use assertion-in-loop here: all 101 integer minimums are one behaviour
// (pass iff rate >= minimum/100), and the assertion message names the failing row.
test("checkMinimums passes at every exact integer minimum", () => {
    // Contract: a metric passes iff rate >= minimum/100. Each rate is the
    // exact decimal a report writes (29% -> "0.29"); as a float, 0.29 * 100 is
    // 28.999999999999996, so 29, 57 and 58 failed their own minimum. All 101
    // integer minimums are enumerated: the misround set is sparse, so a
    // sampled generator can miss it (as a 100-run property did).
    for (let minimum = 0; minimum <= 100; minimum += 1) {
        // Arrange
        const summary = {
            lineRate: rate((minimum / 100).toFixed(2)),
            branchRate: undefined,
        };

        // Act
        const result = checkMinimums({
            summary,
            minimums: { line: minimum },
        });

        // Assert
        assert.equal(result.pass, true, `${minimum}%`);
        assert.deepEqual(result.failures, [], `${minimum}%`);
    }
});

test("a failure message shows the exact rate and a floored percentage", () => {
    // Arrange — 0.899999 is 89.9999%, just below a 90% minimum.
    const summary = {
        lineRate: rate("0.899999"),
        branchRate: undefined,
    };

    // Act
    const result = checkMinimums({ summary, minimums: { line: 90 } });

    // Assert
    assert.deepEqual(result.failures, ["line: 89.9999% (0.899999) < 90% minimum"]);
});

// --- runDotNetCoverageStep ---

test("skips when no coverage.dotnet in config", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({ root: dir, config: { version: TEST_SHA } });

    // Act
    const { result, calls } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        trackedFiles: ["App.csproj"],
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.equal(calls.length, 0);
});

test("skips when no .defined.json exists", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-");

    // Act
    const { result, calls } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        trackedFiles: ["App.csproj"],
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.equal(calls.length, 0);
});

test("skips when dotnet is disabled by .defined.json", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({
        root: dir,
        config: { version: TEST_SHA, dotnet: { disable: true } },
    });

    // Act
    const { result, calls } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        trackedFiles: ["App.csproj"],
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.equal(calls.length, 0);
});

test("fails when the coverage command fails", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { dotnet: { command: "false" } },
        },
    });

    // Act
    const { result, notes } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["App.csproj"],
        runnerOutcomes: { sh: { status: 1, stderr: "boom" } },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(
        result.notice,
        `dotnet-coverage: coverage command failed: exit 1 (working root ${dir}) — failing command: false`,
    );
    assert.deepEqual(notes, ["defined: command output tail:", "boom"]);
});

test("names captured-empty output as possibly consumed by the reporter", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { dotnet: { command: "false" } },
        },
    });

    // Act
    const { result, notes } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["App.csproj"],
        runnerOutcomes: { sh: { status: 1 } },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(
        result.notice,
        `dotnet-coverage: coverage command failed: exit 1: no output (working root ${dir}) — failing command: false — no diagnostics captured; a coverage reporter may have consumed them`,
    );
    assert.deepEqual(notes, []);
});

test("fails when the command writes no cobertura report", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { dotnet: { command: "echo ok" } },
        },
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["App.csproj"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /no coverage report/u);
});

test("repair skips coverage generation entirely (verification-only, #65)", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { dotnet: { command: "dotnet test" } },
        },
    });

    // Act
    const { result, calls } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        mode: "fix",
        trackedFiles: ["App.csproj"],
    });

    // Assert
    assert.equal(result.status, "skip");
    assert.match(result.notice ?? "", /deferred to verification/u);
    assert.equal(calls.length, 0);
});

test("write-capable no-fix runs in the repo so the report survives (#65)", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { dotnet: { command: "dotnet test" } },
        },
        reportPath: "TestResults/coverage.cobertura.xml",
        reportContent: '<coverage line-rate="0.9" branch-rate="0.8"></coverage>',
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        mode: "no-fix",
        repoWritable: true,
        trackedFiles: ["App.csproj"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert
    // The report lives only in the repo; a discarded scratch would not find it.
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /90\.0%/u);
});

test("the pass notice names the line and branch rates", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { dotnet: { command: "dotnet test" } },
        },
        reportPath: "TestResults/coverage.cobertura.xml",
        reportContent: '<coverage line-rate="0.85" branch-rate="0.7"></coverage>',
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        mode: "no-fix",
        repoWritable: true,
        trackedFiles: ["App.csproj"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /^dotnet-coverage: 85\.0% line, 70\.0% branch/u);
});

test("the pass notice omits branch when Cobertura reports none", async () => {
    // Arrange — a report with no branch-rate attribute at all.
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { dotnet: { command: "dotnet test" } },
        },
        reportPath: "TestResults/coverage.cobertura.xml",
        reportContent: '<coverage line-rate="0.9"></coverage>',
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        mode: "no-fix",
        repoWritable: true,
        trackedFiles: ["App.csproj"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert — no dangling comma and no invented zero.
    assert.equal(result.status, "pass");
    assert.equal(result.notice, "dotnet-coverage: 90.0% line");
});

// Why use assertion-in-loop here: both report locations are one behaviour
// (the step finds the report and passes), and the message names the failing row.
test("passes when coverage meets default 80% minimum", async () => {
    // Arrange
    for (const location of [
        "coverage.cobertura.xml",
        "TestResults/coverage.cobertura.xml",
    ] as const) {
        const dir = await makeTempDir("quality-dc-");
        await setupCoverageRepo({
            root: dir,
            config: {
                version: TEST_SHA,
                coverage: { dotnet: { command: "dotnet test" } },
            },
        });
        await writeFile(join(dir, "App.csproj"), "<Project/>");
        const calls: string[][] = [];
        const scratch = { dir: dir as string | null };

        // Act
        const result = await runDotNetCoverageStep({
            ctx: { mode: "no-fix", repoRoot: dir, scratch },
            trackedFiles: ["App.csproj"],
            runner: reportWriterRunner({
                calls,
                xml: SAMPLE_XML,
                location,
            }),
        });

        // Assert
        assert.equal(result.status, "pass", location);
        assert.match(result.notice ?? "", /85\.0%/, location);
    }
});

// Why use assertion-in-loop here: each scenario is one row of the same
// line-gate behaviour, and the assertion message names the failing row.
test("gates line coverage against the minimum", async () => {
    // Arrange
    const SCENARIOS = [
        {
            label: "below default 80% line",
            minimums: undefined,
            xml: '<coverage line-rate="0.5" branch-rate="0.5"></coverage>',
            re: /50\.0%.*80%/u,
            status: "fail",
        },
        {
            label: "meets custom 50% line",
            minimums: { line: 50 },
            xml: '<coverage line-rate="0.6" branch-rate="0.5"></coverage>',
            re: /60\.0%/u,
            status: "pass",
        },
    ] as const;
    for (const { label, minimums, xml, re, status } of SCENARIOS) {
        const config: Record<string, unknown> = {
            version: TEST_SHA,
            coverage: { dotnet: { command: "dotnet test" } },
        };
        if (minimums) {
            (config.coverage as { dotnet: { minimums?: unknown } }).dotnet.minimums = minimums;
        }
        const dir = await makeTempDir("quality-dc-");
        await setupCoverageRepo({ root: dir, config });
        await writeFile(join(dir, "App.csproj"), "<Project/>");
        const calls: string[][] = [];
        const scratch = { dir: dir as string | null };

        // Act
        const result = await runDotNetCoverageStep({
            ctx: { mode: "no-fix", repoRoot: dir, scratch },
            trackedFiles: ["App.csproj"],
            runner: reportWriterRunner({
                calls,
                xml,
                location: "TestResults/coverage.cobertura.xml",
            }),
        });

        // Assert
        assert.equal(result.status, status, label);
        assert.match(result.notice ?? "", re, label);
    }
});

/** A dotnet-coverage repo whose report has one class per named file. */
async function nestedFloorRepo({
    minimums,
    fileMinimums,
    extra = {},
}: {
    minimums?: { line?: number; branch?: number; function?: number };
    fileMinimums?: { line?: number; branch?: number; function?: number };
    extra?: Record<string, unknown>;
}): Promise<string> {
    const dir = await makeTempDir("quality-dc-");
    const dotnet: Record<string, unknown> = { command: "dotnet test" };
    if (minimums !== undefined) {
        dotnet.minimums = minimums;
    }
    if (fileMinimums !== undefined) {
        dotnet.fileMinimums = fileMinimums;
    }
    await setupCoverageRepo({
        root: dir,
        config: { version: TEST_SHA, coverage: { dotnet }, ...extra },
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");
    return dir;
}

/** Run the step over a report the fake runner writes into the repo. */
async function runNestedFloorScenario({
    dir,
    xml,
}: {
    dir: string;
    xml: string;
}): Promise<Awaited<ReturnType<typeof runDotNetCoverageStep>>> {
    const calls: string[][] = [];
    const scratch = { dir: dir as string | null };
    return runDotNetCoverageStep({
        ctx: { mode: "no-fix", repoRoot: dir, scratch },
        trackedFiles: ["App.csproj"],
        runner: reportWriterRunner({
            calls,
            xml,
            location: "TestResults/coverage.cobertura.xml",
        }),
    });
}

/** A base config whose dotnet coverage stages one line migration. */
function baseDotnetConfigWithMigration({
    fileMinimums = 80,
    to = 95,
}: {
    fileMinimums?: number;
    to?: number;
} = {}) {
    return {
        version: TEST_SHA,
        coverage: {
            dotnet: {
                command: "dotnet test",
                minimums: { line: 80 },
                fileMinimums: { line: fileMinimums },
            },
        },
        legacyCodebase: {
            migrations: [
                {
                    rule: "coverage.fileMinimums.line",
                    from: 80,
                    to,
                    owner: "mark",
                    ticket: "#28",
                    due: "2099-12-31",
                },
            ],
        },
    };
}

test("an absent fileMinimums defaults the dotnet file floor to the house 80", async () => {
    // Arrange — src/b sits exactly on 80%; the 85% aggregate passes.
    const dir = await nestedFloorRepo({
        minimums: { line: 80 },
    });
    const classes = [
        { file: "src/a.cs", hits: Array(10).fill(1) },
        { file: "src/b.cs", hits: [...Array(8).fill(1), 0, 0] },
    ];

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({ lineRate: "0.85", classes }),
    });

    // Assert
    assert.equal(result.status, "pass");
});

test("an absent fileMinimums fails a dotnet file below the house 80", async () => {
    // Arrange — 7/10 is below the default floor while the aggregate still passes.
    const dir = await nestedFloorRepo({
        minimums: { line: 80 },
    });
    const classes = [
        { file: "src/a.cs", hits: Array(10).fill(1) },
        { file: "src/b.cs", hits: [...Array(7).fill(1), 0, 0, 0] },
    ];

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({ lineRate: "0.85", classes }),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(result.errors, [
        {
            kind: "finding",
            file: "src/b.cs",
            line: 0,
            column: 0,
            rule: "coverage/line",
            message: "line 70.0% (7/10) < 80% minimum — 1 more line hit needed",
        },
    ]);
});

test("an absent fileMinimums caps the dotnet floor at a low aggregate", async () => {
    // Arrange — an 18% aggregate gives an 18% floor, not the house 80.
    const dir = await nestedFloorRepo({
        minimums: { line: 18 },
    });
    const classes = [
        { file: "src/a.cs", hits: [...Array(18).fill(1), 0, 0] },
        { file: "src/b.cs", hits: Array(80).fill(0) },
    ];

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({ lineRate: "0.18", classes }),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.errors?.[0]?.message ?? "", /< 18% minimum/u);
});

test("an absent fileMinimums keeps the dotnet floor below a high aggregate", async () => {
    // Arrange — a 99% aggregate caps the file floor at 80.
    const dir = await nestedFloorRepo({
        minimums: { line: 97 },
    });
    const classes = [
        {
            file: "src/a.cs",
            hits: [...Array(79).fill(1), ...Array(21).fill(0)],
        },
        { file: "src/b.cs", hits: Array(3000).fill(1) },
    ];

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({ lineRate: "0.99", classes }),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.errors?.[0]?.message ?? "", /< 80% minimum/u);
});

test("an explicit dotnet fileMinimums overrides the default floor", async () => {
    // Arrange — 8/10 passes the default 80 but fails the declared 90.
    const dir = await nestedFloorRepo({
        minimums: { line: 80 },
        fileMinimums: { line: 90 },
    });
    const classes = [
        { file: "src/a.cs", hits: Array(10).fill(1) },
        { file: "src/b.cs", hits: [...Array(8).fill(1), 0, 0] },
    ];

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({ lineRate: "0.9", classes }),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.errors?.[0]?.message ?? "", /< 90% minimum/u);
});

test("dotnet per-file branch coverage reads each line's condition coverage", async () => {
    // Arrange — src/b carries a 1/2 branch while every line is covered.
    const dir = await nestedFloorRepo({
        minimums: { line: 80 },
        fileMinimums: { branch: 90 },
    });
    const xml = `<coverage line-rate="1" branch-rate="0.5"><packages><package name="P" line-rate="1" branch-rate="0.5"><classes>
        <class name="A" filename="src/a.cs" line-rate="1" branch-rate="1"><lines><line number="1" hits="1"/></lines></class>
        <class name="B" filename="src/b.cs" line-rate="1" branch-rate="0.5"><lines><line number="1" hits="1" branch="True" condition-coverage="50% (1/2)"/></lines></class>
    </classes></package></packages></coverage>`;

    // Act
    const result = await runNestedFloorScenario({ dir, xml });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.errors?.[0]?.message ?? "", /branch 50\.0%.*< 90% minimum/u);
});

test("dotnet per-file function coverage fails loudly as unsupported", async () => {
    // Arrange — Cobertura carries no per-file function metric.
    const dir = await nestedFloorRepo({
        minimums: { line: 80 },
        fileMinimums: { function: 90 },
    });

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({
            lineRate: "1",
            classes: [{ file: "src/a.cs", hits: [1] }],
        }),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /no per-file function coverage/u);
});

test("dotnet per-file diagnostics name an absolute Cobertura path", async () => {
    // Arrange — a class filename written as an absolute checkout path.
    const dir = await nestedFloorRepo({
        minimums: { line: 80 },
        fileMinimums: { line: 90 },
    });
    const xml = `<coverage line-rate="1" branch-rate="1"><packages><package name="P" line-rate="1" branch-rate="1"><classes><class name="A" filename="${join(dir, "src/a.cs")}" line-rate="1" branch-rate="1"><lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>`;

    // Act
    const result = await runNestedFloorScenario({ dir, xml });

    // Assert
    assert.equal(result.status, "pass");
});

test("the dotnet per-file notice counts every failing file", async () => {
    // Arrange — two files below the default floor while the aggregate passes.
    const dir = await nestedFloorRepo({ minimums: { line: 80 } });
    const classes = [
        { file: "src/a.cs", hits: Array(10).fill(0) },
        { file: "src/b.cs", hits: Array(10).fill(0) },
    ];

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({ lineRate: "0.8", classes }),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /2 files below the floor/u);
});

test("a dotnet report with no coverage data fails before the per-file check", async () => {
    // Arrange — a zero line rate and no branch rate is no data.
    const dir = await nestedFloorRepo({ minimums: { line: 80 } });

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: '<coverage line-rate="0"></coverage>',
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /contains no coverage data/u);
});

test("a dotnet migration keeps a base file low while new code meets the target", async () => {
    // Arrange — the legacy class is at 80, the new class at 100.
    applyBaseFiles(["src/legacy.cs"]);
    const dir = await nestedFloorRepo({
        minimums: { line: 80 },
        extra: {
            legacyCodebase: {
                migrations: [
                    {
                        rule: "coverage.fileMinimums.line",
                        from: 80,
                        to: 97,
                        owner: "mark",
                        ticket: "#123",
                        due: "2099-12-31",
                    },
                ],
            },
        },
    });
    const classes = [
        { file: "src/legacy.cs", hits: [...Array(8).fill(1), 0, 0] },
        { file: "src/new.cs", hits: Array(10).fill(1) },
    ];

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({ lineRate: "0.9", classes }),
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /1 base file\(s\) below the 97% target/u);
});

test("a dotnet migration fails a new file below the target", async () => {
    // Arrange — the new class is below 97 while the legacy class is grandfathered.
    applyBaseFiles(["src/legacy.cs"]);
    const dir = await nestedFloorRepo({
        minimums: { line: 80 },
        extra: {
            legacyCodebase: {
                migrations: [
                    {
                        rule: "coverage.fileMinimums.line",
                        from: 80,
                        to: 97,
                        owner: "mark",
                        ticket: "#123",
                        due: "2099-12-31",
                    },
                ],
            },
        },
    });
    const classes = [
        { file: "src/legacy.cs", hits: [...Array(8).fill(1), 0, 0] },
        { file: "src/new.cs", hits: [...Array(8).fill(1), 0, 0] },
    ];

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({ lineRate: "0.8", classes }),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.deepEqual(
        result.errors?.map((error) => error.file),
        ["src/new.cs"],
    );
});

test("a dotnet migration grandfathers a base file when the ratchet omits fileMinimums", async () => {
    // Arrange — base and working both omit fileMinimums; the .NET house floor
    // is 80 and the migration stages 60 -> 95.
    const legacyCodebase = {
        migrations: [
            {
                rule: "coverage.fileMinimums.line",
                from: 60,
                to: 95,
                owner: "mark",
                ticket: "#123",
                due: "2099-12-31",
            },
        ],
    };
    applyBaseConfig({
        version: TEST_SHA,
        coverage: { dotnet: { command: "dotnet test", minimums: { line: 80 } } },
        legacyCodebase,
    });
    applyBaseFiles(["src/legacy.cs"]);
    const dir = await nestedFloorRepo({
        minimums: { line: 80 },
        extra: { legacyCodebase },
    });
    const classes = [
        { file: "src/legacy.cs", hits: [...Array(7).fill(1), ...Array(3).fill(0)] },
        { file: "src/new.cs", hits: Array(10).fill(1) },
    ];

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({ lineRate: "0.85", classes }),
    });

    // Assert — the base file keeps its 60% `from` floor.
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /1 base file\(s\) below the 95% target/u);
});

test("a stale dotnet migration fails when no base file is below the target", async () => {
    // Arrange
    applyBaseFiles(["src/legacy.cs"]);
    const dir = await nestedFloorRepo({
        minimums: { line: 80 },
        extra: {
            legacyCodebase: {
                migrations: [
                    {
                        rule: "coverage.fileMinimums.line",
                        from: 80,
                        to: 97,
                        owner: "mark",
                        ticket: "#123",
                        due: "2099-12-31",
                    },
                ],
            },
        },
    });

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({
            lineRate: "1",
            classes: [{ file: "src/legacy.cs", hits: Array(10).fill(1) }],
        }),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /stale migration/u);
});

test("a branch retires a base dotnet migration the working config omits", async () => {
    // Arrange — the base staged 80 -> 95; the branch declares 95 and drops it.
    applyBaseConfig(baseDotnetConfigWithMigration());
    applyBaseFiles(["src/legacy.cs"]);
    const dir = await nestedFloorRepo({
        minimums: { line: 80 },
        fileMinimums: { line: 95 },
    });

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({
            lineRate: "1",
            classes: [{ file: "src/legacy.cs", hits: Array(10).fill(1) }],
        }),
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.equal(result.errors, undefined);
    assert.match(
        result.notice ?? "",
        /retired migration coverage\.fileMinimums\.line in the working \.defined\.json/u,
    );
    assert.deepEqual(result.notices, [
        {
            kind: "migration",
            file: ".defined.json",
            message:
                "retired migration coverage.fileMinimums.line in the working .defined.json — the base revision still carries it until merge",
        },
    ]);
});

test("a dotnet migration still declared by the working config stays stale", async () => {
    // Arrange — base and branch both declare it, and no base file is below target.
    const base = baseDotnetConfigWithMigration();
    applyBaseConfig(base);
    applyBaseFiles(["src/legacy.cs"]);
    const dir = await nestedFloorRepo({
        minimums: { line: 80 },
        extra: { legacyCodebase: base.legacyCodebase },
    });

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({
            lineRate: "1",
            classes: [{ file: "src/legacy.cs", hits: Array(10).fill(1) }],
        }),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /stale migration/u);
});

test("retiring a dotnet migration while lowering fileMinimums keeps the base floor", async () => {
    // Arrange — the base floor is 95; the branch removes the migration and
    // lowers its declared per-file floor to 50.
    applyBaseConfig(baseDotnetConfigWithMigration({ fileMinimums: 95, to: 95 }));
    applyBaseFiles(["src/legacy.cs"]);
    const dir = await nestedFloorRepo({
        minimums: { line: 80 },
        fileMinimums: { line: 85 },
    });

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({
            lineRate: "0.8",
            classes: [
                {
                    file: "src/legacy.cs",
                    hits: [...Array(8).fill(1), 0, 0],
                },
            ],
        }),
    });

    // Assert — the ratchet keeps the base's 95 floor.
    assert.equal(result.status, "fail");
    assert.match(result.errors?.[0]?.message ?? "", /< 95% minimum/u);
    assert.match(result.notice ?? "", /retired migration/u);
});

test("an absent working config keeps the base dotnet migration", async () => {
    // Arrange — no working .defined.json; the base stages 80 -> 95 over an 80% file.
    applyBaseConfig(baseDotnetConfigWithMigration());
    applyBaseFiles(["src/legacy.cs"]);
    const dir = await makeTempDir("quality-dc-");
    await writeFile(join(dir, "App.csproj"), "<Project/>");

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({
            lineRate: "0.8",
            classes: [
                {
                    file: "src/legacy.cs",
                    hits: [...Array(8).fill(1), 0, 0],
                },
            ],
        }),
    });

    // Assert — a missing file is a broken checkout, not a retirement.
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /1 base file\(s\) below the 95% target/u);
    assert.doesNotMatch(result.notice ?? "", /retired migration/u);
});

test("a dotnet function migration fails loudly as unsupported", async () => {
    // Arrange — Cobertura carries no per-file function metric.
    applyBaseFiles(["src/a.cs"]);
    const dir = await nestedFloorRepo({
        minimums: { line: 80 },
        extra: {
            legacyCodebase: {
                migrations: [
                    {
                        rule: "coverage.fileMinimums.function",
                        from: 21,
                        to: 98,
                        owner: "mark",
                        ticket: "#123",
                        due: "2099-12-31",
                    },
                ],
            },
        },
    });

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({
            lineRate: "1",
            classes: [{ file: "src/a.cs", hits: [1] }],
        }),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /no per-file function coverage/u);
});

test("no-fix runs the coverage command in a scratch workspace, isolated from the repo", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { dotnet: { command: "dotnet test" } },
        },
        // A report in the repo must NOT satisfy the pass: no-fix runs the
        // command in the scratch (left empty by the fake) and reads the report
        // from there too, so the repo's report is invisible.
        reportPath: "coverage.cobertura.xml",
        reportContent: SAMPLE_XML,
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");
    const calls: string[][] = [];
    const scratch = { dir: null as string | null };
    try {
        // Arrange — the injected runner records each call and writes nothing.
        const runner = (async ({ cmd, args, cwd }) => {
            calls.push([cmd, ...(args ?? []), cwd ?? ""]);
            return {
                status: 0,
                stdout: "",
                stderr: "",
                signal: null,
                timedOut: false,
                cancelled: false,
                truncated: false,
            } satisfies CommandResult;
        }) as typeof import("../../lib/proc.mts").run;

        // Act
        const result = await runDotNetCoverageStep({
            ctx: { mode: "no-fix", repoRoot: dir, scratch },
            trackedFiles: ["App.csproj"],
            runner,
        });

        // Assert
        assert.equal(result.status, "fail");
        assert.match(result.notice ?? "", /no coverage report/u);
        assert.equal(calls.length, 1);
        assert.equal(calls[0]![0], "sh");
        const runCwd = calls[0]!.at(-1)!;
        assert.notEqual(runCwd, dir);
        assert.equal(scratch.dir, runCwd);
    } finally {
        cleanupScratch(scratch);
    }
});

test("no-fix validates the report the command writes into the scratch", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { dotnet: { command: "dotnet test" } },
        },
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");
    const calls: string[][] = [];
    const scratch = { dir: null as string | null };
    try {
        // Act
        const result = await runDotNetCoverageStep({
            ctx: { mode: "no-fix", repoRoot: dir, scratch },
            trackedFiles: ["App.csproj"],
            runner: reportWriterRunner({
                calls,
                xml: SAMPLE_XML,
                location: "TestResults/coverage.cobertura.xml",
            }),
        });

        // Assert
        assert.equal(result.status, "pass");
        assert.match(result.notice ?? "", /85\.0%/u);
        assert.equal(scratch.dir, calls[0]!.at(-1));
    } finally {
        cleanupScratch(scratch);
    }
});

test("no-fix runs the consumer command once", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { dotnet: { command: "dotnet run coverage" } },
        },
        reportPath: "coverage.cobertura.xml",
        reportContent: SAMPLE_XML,
    });

    // Act
    const { calls } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["App.csproj"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert
    assert.equal(calls.length, 1);
    assert.equal(calls[0]![0], "sh");
    assert.equal(calls[0]![1], "-c");
    assert.equal(calls[0]![2], "dotnet run coverage");
});

// --- coverage.dotnet source population, exclude and root ---

/** A dotnet repo with the given coverage entry and one report class per file. */
async function populationRepo({
    dotnet,
    classes,
    trackedFiles,
}: {
    dotnet: Record<string, unknown>;
    classes: { file: string; hits: number[] }[];
    trackedFiles: string[];
}): Promise<{
    dir: string;
    run: () => Promise<Awaited<ReturnType<typeof runDotNetCoverageStep>>>;
}> {
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { dotnet: { command: "dotnet test", ...dotnet } },
        },
        reportPath: "coverage.cobertura.xml",
        reportContent: classReport({ lineRate: "1", classes }),
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");
    return {
        dir,
        run: async () => {
            const { result } = await runCoverageScenario({
                step: runDotNetCoverageStep,
                refreshReports: true,
                repoRoot: dir,
                scratchDir: dir,
                trackedFiles,
                runnerOutcomes: { sh: { status: 0 } },
            });
            return result;
        },
    };
}

test("a declared source file absent from the report fails as coverage/source", async () => {
    // Arrange
    const repo = await populationRepo({
        dotnet: { minimums: { line: 50 }, source: ["src/**"] },
        classes: [{ file: "src/Reached.cs", hits: [1] }],
        trackedFiles: ["App.csproj", "src/Reached.cs", "src/Missing.cs"],
    });

    // Act
    const result = await repo.run();

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /1 source file is absent/u);
    assert.deepEqual(
        result.errors?.map((error) => [error.rule, error.file]),
        [["coverage/source", "src/Missing.cs"]],
    );
});

test("a source selector that matches no tracked file fails at the config", async () => {
    // Arrange
    const repo = await populationRepo({
        dotnet: { minimums: { line: 50 }, source: ["nowhere/**"] },
        classes: [{ file: "src/Reached.cs", hits: [1] }],
        trackedFiles: ["App.csproj", "src/Reached.cs"],
    });

    // Act
    const result = await repo.run();

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /matches no tracked file/u);
    assert.deepEqual(
        result.errors?.map((error) => [error.rule, error.file]),
        [["coverage/source", ".defined.json"]],
    );
});

test("an excluded file is absent from the declared source population", async () => {
    // Arrange — Missing is unreported and judged; Excluded is unreported and exempt.
    const repo = await populationRepo({
        dotnet: {
            minimums: { line: 50 },
            source: ["src/**"],
            exclude: ["src/Excluded.cs"],
        },
        classes: [{ file: "src/Reached.cs", hits: [1] }],
        trackedFiles: ["App.csproj", "src/Reached.cs", "src/Missing.cs", "src/Excluded.cs"],
    });

    // Act
    const result = await repo.run();

    // Assert
    assert.deepEqual(
        result.errors?.map((error) => [error.rule, error.file]),
        [["coverage/source", "src/Missing.cs"]],
    );
});

test("an excluded file is skipped by the per-file floor", async () => {
    // Arrange — the class is in the report at 0%, below the 80% file floor.
    const repo = await populationRepo({
        dotnet: {
            minimums: { line: 50 },
            fileMinimums: { line: 80 },
            exclude: ["src/Excluded.cs"],
        },
        classes: [
            { file: "src/Reached.cs", hits: [1] },
            { file: "src/Excluded.cs", hits: [0] },
        ],
        trackedFiles: ["App.csproj", "src/Reached.cs", "src/Excluded.cs"],
    });

    // Act
    const result = await repo.run();

    // Assert
    assert.equal(result.status, "pass");
});

test("root maps a report-relative path onto the repo for the per-file floor", async () => {
    // Arrange — the report writes a package-relative path, judged at 0%.
    const repo = await populationRepo({
        dotnet: {
            minimums: { line: 50 },
            fileMinimums: { line: 80 },
            root: "src",
        },
        classes: [{ file: "Thing.cs", hits: [0] }],
        trackedFiles: ["App.csproj", "src/Thing.cs"],
    });

    // Act
    const result = await repo.run();

    // Assert
    assert.deepEqual(
        result.errors?.map((error) => [error.rule, error.file]),
        [["coverage/line", "src/Thing.cs"]],
    );
});

test("root maps a report-relative path for the population check", async () => {
    // Arrange — a passing report whose path only matches once root is applied.
    const repo = await populationRepo({
        dotnet: { minimums: { line: 50 }, source: ["src/**"], root: "src" },
        classes: [{ file: "Thing.cs", hits: [1] }],
        trackedFiles: ["App.csproj", "src/Thing.cs"],
    });

    // Act
    const result = await repo.run();

    // Assert
    assert.equal(result.status, "pass");
});

test("no declared source keeps the population check off", async () => {
    // Arrange — a tracked file absent from the report is not judged.
    const repo = await populationRepo({
        dotnet: { minimums: { line: 50 } },
        classes: [{ file: "src/Reached.cs", hits: [1] }],
        trackedFiles: ["App.csproj", "src/Reached.cs", "src/Missing.cs"],
    });

    // Act
    const result = await repo.run();

    // Assert
    assert.equal(result.status, "pass");
});

test("a summary-only report cannot prove a declared source population", async () => {
    // Arrange — the report carries an aggregate rate but no class records.
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                dotnet: {
                    command: "dotnet test",
                    minimums: { line: 50 },
                    source: ["src/**"],
                },
            },
        },
        reportPath: "coverage.cobertura.xml",
        reportContent: '<coverage line-rate="0.9" branch-rate="0.8"></coverage>',
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");

    // Act
    const { result } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["App.csproj", "src/Thing.cs"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert — a named ceiling, not one false finding per source file.
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /cannot be proven from a summary-only report/u);
    assert.equal(result.errors, undefined);
});

// --- coverage.dotnet.reports merging ---

test("parseCoberturaReports merges files by filename and unions their lines", () => {
    // Arrange — src/a is split across both reports; each report hits one line.
    const first = classReport({
        lineRate: "0.5",
        classes: [
            { file: "src/a.cs", hits: [1, 0] },
            { file: "src/b.cs", hits: [1] },
        ],
    });
    const second = classReport({
        lineRate: "0.5",
        classes: [
            { file: "src/a.cs", hits: [0, 1] },
            { file: "src/c.cs", hits: [0] },
        ],
    });

    // Act
    const merged = parseCoberturaReports({ contents: [first, second] });

    // Assert — 3 hit lines out of 4 unique lines; a hit line is counted once.
    assert.deepEqual(merged.files, [
        {
            path: "src/a.cs",
            linesFound: 2,
            linesHit: 2,
            branchesFound: 0,
            branchesHit: 0,
        },
        {
            path: "src/b.cs",
            linesFound: 1,
            linesHit: 1,
            branchesFound: 0,
            branchesHit: 0,
        },
        {
            path: "src/c.cs",
            linesFound: 1,
            linesHit: 0,
            branchesFound: 0,
            branchesHit: 0,
        },
    ]);
    assert.deepEqual(merged.summary, {
        lineRate: { value: 75n, scale: 2 },
        branchRate: undefined,
    });
});

test("parseCoberturaReports sums branch hits across the merged files", () => {
    // Arrange — one file has 1/2 conditions, the other 2/2.
    const first = `<?xml version="1.0"?><coverage line-rate="1" branch-rate="0.5"><packages><package name="P"><classes><class name="A" filename="src/a.cs"><lines><line number="1" hits="1" branch="True" condition-coverage="50% (1/2)"/></lines></class></classes></package></packages></coverage>`;
    const second = `<?xml version="1.0"?><coverage line-rate="1" branch-rate="1"><packages><package name="P"><classes><class name="B" filename="src/b.cs"><lines><line number="1" hits="1" branch="True" condition-coverage="100% (2/2)"/></lines></class></classes></package></packages></coverage>`;

    // Act
    const merged = parseCoberturaReports({ contents: [first, second] });

    // Assert
    assert.deepEqual(merged.files, [
        {
            path: "src/a.cs",
            linesFound: 1,
            linesHit: 1,
            branchesFound: 2,
            branchesHit: 1,
        },
        {
            path: "src/b.cs",
            linesFound: 1,
            linesHit: 1,
            branchesFound: 2,
            branchesHit: 2,
        },
    ]);
    assert.deepEqual(merged.summary, {
        lineRate: { value: 1n, scale: 0 },
        branchRate: { value: 75n, scale: 2 },
    });
});

test("parseCoberturaReports keeps one line's highest branch outcome across reports", () => {
    // Arrange — the same line reports 1/2 and then 2/2 conditions.
    const first = `<?xml version="1.0"?><coverage line-rate="1" branch-rate="0.5"><packages><package name="P"><classes><class name="A" filename="src/a.cs"><lines><line number="1" hits="1" branch="True" condition-coverage="50% (1/2)"/></lines></class></classes></package></packages></coverage>`;
    const second = `<?xml version="1.0"?><coverage line-rate="1" branch-rate="1"><packages><package name="P"><classes><class name="A" filename="src/a.cs"><lines><line number="1" hits="1" branch="True" condition-coverage="100% (2/2)"/></lines></class></classes></package></packages></coverage>`;

    // Act
    const merged = parseCoberturaReports({ contents: [first, second] });

    // Assert
    assert.deepEqual(merged.files, [
        {
            path: "src/a.cs",
            linesFound: 1,
            linesHit: 1,
            branchesFound: 2,
            branchesHit: 2,
        },
    ]);
});

/**
 * Write each given repo-relative report file into `dir` and return a runner
 * that leaves the pre-created reports in place.
 */
async function reportsRepo({
    minimums,
    fileMinimums,
    reports,
    reportFiles,
}: {
    minimums?: Record<string, number>;
    fileMinimums?: Record<string, number>;
    reports: string[];
    reportFiles: Record<string, string>;
}): Promise<string> {
    const dir = await makeTempDir("quality-dc-");
    const dotnet: Record<string, unknown> = {
        command: "dotnet test",
        reports,
        minimums: minimums ?? { line: 80 },
    };
    if (fileMinimums !== undefined) {
        dotnet.fileMinimums = fileMinimums;
    }
    await setupCoverageRepo({
        root: dir,
        config: { version: TEST_SHA, coverage: { dotnet } },
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");
    for (const [path, content] of Object.entries(reportFiles)) {
        const full = join(dir, path);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content);
    }
    return dir;
}

test("coverage.dotnet.reports merges globbed reports before the aggregate and floor", async () => {
    // Arrange — two nested reports; only their merged totals reach 15/16.
    const first = classReport({
        lineRate: "1",
        classes: [
            { file: "src/a.cs", hits: [1, 1, 1, 1] },
            { file: "src/b.cs", hits: [1, 0] },
        ],
    });
    const second = classReport({
        lineRate: "1",
        classes: [
            { file: "src/b.cs", hits: [0, 1] },
            {
                file: "src/c.cs",
                hits: [1, 1, 1, 1, 1, 1, 1, 1, 1, 0],
            },
        ],
    });
    const dir = await reportsRepo({
        reports: ["reports/**/*.cobertura.xml"],
        reportFiles: {
            "reports/unit/coverage.cobertura.xml": first,
            "reports/api/coverage.cobertura.xml": second,
        },
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["App.csproj", "src/a.cs", "src/b.cs", "src/c.cs"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /93\.75% line/u);
});

test("coverage.dotnet.reports unions per-file coverage across reports for the floor", async () => {
    // Arrange — each report hits one of src/b's two lines; the floor is 100%.
    const sqliteFree = { file: "src/b.cs", hits: [1, 0] };
    const dir = await reportsRepo({
        minimums: { line: 80 },
        fileMinimums: { line: 100 },
        reports: ["reports/unit.xml", "reports/api.xml"],
        reportFiles: {
            "reports/unit.xml": classReport({
                lineRate: "1",
                classes: [sqliteFree],
            }),
            "reports/api.xml": classReport({
                lineRate: "1",
                classes: [{ file: "src/b.cs", hits: [0, 1] }],
            }),
        },
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["App.csproj", "src/b.cs"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert
    assert.equal(result.status, "pass");
});

test("no-fix without a scratch box runs in one working root and cleans it", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-own-scratch-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                dotnet: { command: "dotnet test", minimums: { line: 80 } },
            },
        },
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");
    const calls: string[][] = [];
    const runner = reportWriterRunner({
        calls,
        xml: SAMPLE_XML,
        location: "TestResults/coverage.cobertura.xml",
    });

    // Act
    const result = await runDotNetCoverageStep({
        ctx: { mode: "no-fix", repoRoot: dir },
        trackedFiles: ["App.csproj"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    const workingRoot = calls.find((call) => call[0] === "sh")?.at(-1);
    assert.ok(workingRoot !== undefined);
    assert.notEqual(workingRoot, dir);
    assert.equal(existsSync(workingRoot), false);
});

test("default report path ignores a stale root report and reads fresh TestResults", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-stale-default-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                dotnet: { command: "dotnet test", minimums: { line: 80 } },
            },
        },
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");
    writeFileSync(
        join(dir, "coverage.cobertura.xml"),
        classReport({
            lineRate: "0",
            classes: [{ file: "src/a.cs", hits: [0] }],
        }),
    );
    const runner = reportWriterRunner({
        calls: [],
        xml: classReport({
            lineRate: "1",
            classes: [{ file: "src/a.cs", hits: [1] }],
        }),
        location: "TestResults/coverage.cobertura.xml",
    });

    // Act
    const result = await runDotNetCoverageStep({
        ctx: { mode: "no-fix", repoRoot: dir, scratch: { dir } },
        trackedFiles: ["App.csproj", "src/a.cs"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /100\.0% line/u);
    assert.match(
        result.notice ?? "",
        /ignored 1 stale report\(s\) not written by this run: coverage\.cobertura\.xml/u,
    );
});

test("configured reports read only the fresh report and name the stale one", async () => {
    // Arrange — the stale report is 100%; reading it would inflate the total.
    const dir = await makeTempDir("quality-dc-stale-fresh-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                dotnet: {
                    command: "dotnet test",
                    reports: ["reports/**/*.xml"],
                    minimums: { line: 40 },
                },
            },
        },
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");
    mkdirSync(join(dir, "reports"), { recursive: true });
    writeFileSync(
        join(dir, "reports/stale.xml"),
        classReport({
            lineRate: "1",
            classes: [{ file: "src/a.cs", hits: [1, 1] }],
        }),
    );
    const runner = reportWriterRunner({
        calls: [],
        xml: classReport({
            lineRate: "0.5",
            classes: [{ file: "src/a.cs", hits: [1, 0] }],
        }),
        location: "reports/fresh.xml",
    });

    // Act
    const result = await runDotNetCoverageStep({
        ctx: { mode: "no-fix", repoRoot: dir, scratch: { dir } },
        trackedFiles: ["App.csproj", "src/a.cs"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /50\.0% line/u);
    assert.match(
        result.notice ?? "",
        /ignored 1 stale report\(s\) not written by this run: reports\/stale\.xml/u,
    );
});

test("a same-size report rewritten with a newer mtime is fresh", async () => {
    // Arrange — old and new reports differ only in the line-rate digit.
    const dir = await makeTempDir("quality-dc-mtime-only-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                dotnet: { command: "dotnet test", minimums: { line: 80 } },
            },
        },
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");
    const path = join(dir, "coverage.cobertura.xml");
    writeFileSync(
        path,
        classReport({
            lineRate: "0",
            classes: [{ file: "src/a.cs", hits: [0] }],
        }),
    );
    utimesSync(path, new Date(1000), new Date(1000));
    const runner = reportWriterRunner({
        calls: [],
        xml: classReport({
            lineRate: "1",
            classes: [{ file: "src/a.cs", hits: [1] }],
        }),
        location: "coverage.cobertura.xml",
    });

    // Act
    const result = await runDotNetCoverageStep({
        ctx: { mode: "no-fix", repoRoot: dir, scratch: { dir } },
        trackedFiles: ["App.csproj", "src/a.cs"],
        runner,
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /100\.0% line/u);
});

test("a fresh invalid report still names its stale sibling", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-fresh-invalid-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                dotnet: {
                    command: "dotnet test",
                    reports: ["reports/**/*.xml"],
                    minimums: { line: 80 },
                },
            },
        },
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");
    mkdirSync(join(dir, "reports"), { recursive: true });
    writeFileSync(
        join(dir, "reports/stale.xml"),
        classReport({
            lineRate: "1",
            classes: [{ file: "src/a.cs", hits: [1] }],
        }),
    );
    const runner = reportWriterRunner({
        calls: [],
        xml: '<coverage line-rate="0.9" branch-rate="0.8"></coverage>',
        location: "reports/fresh.xml",
    });

    // Act
    const result = await runDotNetCoverageStep({
        ctx: { mode: "no-fix", repoRoot: dir, scratch: { dir } },
        trackedFiles: ["App.csproj", "src/a.cs"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(
        result.notice ?? "",
        /no per-file Cobertura records; dotnet-coverage: ignored 1 stale report\(s\) not written by this run: reports\/stale\.xml/u,
    );
});

test("all stale configured reports fail naming the stale paths", async () => {
    // Arrange
    const dir = await reportsRepo({
        reports: ["reports/**/*.xml"],
        reportFiles: {
            "reports/one.xml": classReport({
                lineRate: "1",
                classes: [{ file: "src/a.cs", hits: [1] }],
            }),
            "reports/two.xml": classReport({
                lineRate: "1",
                classes: [{ file: "src/a.cs", hits: [1] }],
            }),
        },
    });
    const { runner } = fakeRunner({ sh: { status: 0 } });

    // Act
    const result = await runDotNetCoverageStep({
        ctx: { mode: "no-fix", repoRoot: dir, scratch: { dir } },
        trackedFiles: ["App.csproj", "src/a.cs"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(
        result.notice ?? "",
        /matched no report files written by this run: reports\/\*\*\/\*\.xml;/u,
    );
    assert.match(
        result.notice ?? "",
        /ignored 2 stale report\(s\) not written by this run: reports\/one\.xml, reports\/two\.xml/u,
    );
});

test("an all-stale default report fails with the no-report notice and stale path", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-all-stale-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                dotnet: { command: "dotnet test", minimums: { line: 80 } },
            },
        },
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");
    writeFileSync(
        join(dir, "coverage.cobertura.xml"),
        classReport({
            lineRate: "1",
            classes: [{ file: "src/a.cs", hits: [1] }],
        }),
    );
    const { runner } = fakeRunner({ sh: { status: 0 } });

    // Act
    const result = await runDotNetCoverageStep({
        ctx: { mode: "no-fix", repoRoot: dir, scratch: { dir } },
        trackedFiles: ["App.csproj", "src/a.cs"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /no coverage report at coverage\.cobertura\.xml/u);
    assert.match(
        result.notice ?? "",
        /ignored 1 stale report\(s\) not written by this run: coverage\.cobertura\.xml/u,
    );
});

test("a fresh default report with no coverage data names its stale sibling", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-default-empty-stale-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                dotnet: { command: "dotnet test", minimums: { line: 80 } },
            },
        },
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");
    writeFileSync(
        join(dir, "coverage.cobertura.xml"),
        classReport({
            lineRate: "1",
            classes: [{ file: "src/a.cs", hits: [1] }],
        }),
    );
    const calls: string[][] = [];
    const runner = reportWriterRunner({
        calls,
        xml: "<coverage></coverage>",
        location: "TestResults/coverage.cobertura.xml",
    });

    // Act
    const result = await runDotNetCoverageStep({
        ctx: { mode: "no-fix", repoRoot: dir, scratch: { dir } },
        trackedFiles: ["App.csproj", "src/a.cs"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /Cobertura XML contains no coverage data/u);
    assert.match(
        result.notice ?? "",
        /ignored 1 stale report\(s\) not written by this run: coverage\.cobertura\.xml/u,
    );
});

test("a per-file floor failure names ignored stale reports", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-floor-stale-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                dotnet: {
                    command: "dotnet test",
                    minimums: { line: 50 },
                    fileMinimums: { line: 90 },
                },
            },
        },
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");
    writeFileSync(
        join(dir, "coverage.cobertura.xml"),
        classReport({
            lineRate: "1",
            classes: [{ file: "src/a.cs", hits: [1] }],
        }),
    );
    const calls: string[][] = [];
    const runner = reportWriterRunner({
        calls,
        xml: classReport({
            lineRate: "0.6",
            classes: [{ file: "src/a.cs", hits: [1, 1, 0] }],
        }),
        location: "TestResults/coverage.cobertura.xml",
    });

    // Act
    const result = await runDotNetCoverageStep({
        ctx: { mode: "no-fix", repoRoot: dir, scratch: { dir } },
        trackedFiles: ["App.csproj", "src/a.cs"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /per-file: 1 file below the floor/u);
    assert.match(
        result.notice ?? "",
        /ignored 1 stale report\(s\) not written by this run: coverage\.cobertura\.xml/u,
    );
});

test("a source population failure names ignored stale reports", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-population-stale-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: {
                dotnet: {
                    command: "dotnet test",
                    minimums: { line: 50 },
                    source: ["src/**"],
                },
            },
        },
    });
    await writeFile(join(dir, "App.csproj"), "<Project/>");
    writeFileSync(
        join(dir, "coverage.cobertura.xml"),
        classReport({
            lineRate: "1",
            classes: [{ file: "src/a.cs", hits: [1] }],
        }),
    );
    const calls: string[][] = [];
    const runner = reportWriterRunner({
        calls,
        xml: classReport({
            lineRate: "1",
            classes: [{ file: "src/a.cs", hits: [1] }],
        }),
        location: "TestResults/coverage.cobertura.xml",
    });

    // Act
    const result = await runDotNetCoverageStep({
        ctx: { mode: "no-fix", repoRoot: dir, scratch: { dir } },
        trackedFiles: ["App.csproj", "src/a.cs", "src/missing.cs"],
        runner,
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /1 source file is absent/u);
    assert.match(
        result.notice ?? "",
        /ignored 1 stale report\(s\) not written by this run: coverage\.cobertura\.xml/u,
    );
});

test("a stale migration failure names ignored stale reports", async () => {
    // Arrange
    applyBaseFiles(["src/legacy.cs"]);
    const dir = await nestedFloorRepo({
        minimums: { line: 80 },
        extra: {
            legacyCodebase: {
                migrations: [
                    {
                        rule: "coverage.fileMinimums.line",
                        from: 80,
                        to: 97,
                        owner: "mark",
                        ticket: "#123",
                        due: "2099-12-31",
                    },
                ],
            },
        },
    });
    writeFileSync(
        join(dir, "coverage.cobertura.xml"),
        classReport({
            lineRate: "1",
            classes: [{ file: "src/legacy.cs", hits: [1] }],
        }),
    );

    // Act
    const result = await runNestedFloorScenario({
        dir,
        xml: classReport({
            lineRate: "1",
            classes: [{ file: "src/legacy.cs", hits: Array(10).fill(1) }],
        }),
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /stale migration/u);
    assert.match(
        result.notice ?? "",
        /ignored 1 stale report\(s\) not written by this run: coverage\.cobertura\.xml/u,
    );
});

test("coverage.dotnet.reports fails when no report matches the selectors", async () => {
    // Arrange — the configured glob matches nothing in the working root.
    const dir = await reportsRepo({
        reports: ["reports/**/*.cobertura.xml"],
        reportFiles: {},
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["App.csproj"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(
        result.notice ?? "",
        /matched no report files.*reports\/\*\*\/\*\.cobertura\.xml/u,
    );
});

test("coverage.dotnet.reports fails when the matched reports have no per-file data", async () => {
    // Arrange — summary-only Cobertura carries no filename to merge by.
    const dir = await reportsRepo({
        reports: ["reports/summary.xml"],
        reportFiles: {
            "reports/summary.xml": '<coverage line-rate="0.9" branch-rate="0.8"></coverage>',
        },
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["App.csproj"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /no per-file Cobertura records/u);
});

test("coverage.dotnet.reports globs skip .git and node_modules directories", async () => {
    // Arrange — decoy reports outside the repo inventory would fail the floor.
    const decoy = classReport({
        lineRate: "0",
        classes: [{ file: "src/decoy.cs", hits: [0] }],
    });
    const dir = await reportsRepo({
        reports: ["**/*.cobertura.xml"],
        reportFiles: {
            "TestResults/coverage.cobertura.xml": classReport({
                lineRate: "1",
                classes: [{ file: "src/a.cs", hits: [1, 1] }],
            }),
            ".git/coverage.cobertura.xml": decoy,
            "node_modules/pkg/coverage.cobertura.xml": decoy,
        },
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["App.csproj", "src/a.cs"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert
    assert.equal(result.status, "pass");
    assert.match(result.notice ?? "", /100\.0% line/u);
});

test("coverage.dotnet.reports fails when an exact selector matches no file", async () => {
    // Arrange — the exact path does not exist in the working root.
    const dir = await reportsRepo({
        reports: ["reports/missing.cobertura.xml"],
        reportFiles: {},
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["App.csproj"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /matched no report files.*reports\/missing\.cobertura\.xml/u);
});

test("coverage.dotnet.reports fails with a named notice when a glob base is not a directory", async () => {
    // Arrange — `reports` is a file, so the selector matches nothing.
    const dir = await reportsRepo({
        reports: ["reports/*.cobertura.xml"],
        reportFiles: { reports: "not a directory" },
    });

    // Act
    const { result } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["App.csproj"],
        runnerOutcomes: { sh: { status: 0 } },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.match(result.notice ?? "", /matched no report files.*reports\/\*\.cobertura\.xml/u);
});

test("coverage.dotnet command failure names a missing .NET runtime", async () => {
    // Arrange
    const dir = await makeTempDir("quality-dc-");
    await setupCoverageRepo({
        root: dir,
        config: {
            version: TEST_SHA,
            coverage: { dotnet: { command: "dotnet test" } },
        },
    });

    // Act
    const { result, notes } = await runCoverageScenario({
        step: runDotNetCoverageStep,
        refreshReports: true,
        repoRoot: dir,
        scratchDir: dir,
        trackedFiles: ["App.csproj"],
        runnerOutcomes: {
            sh: {
                status: 1,
                stderr: "Testhost process exited with error: You must install or update .NET to run this application.\nFramework: 'Microsoft.NETCore.App', version '8.0.0' (x64)\n.NET location: /usr/share/dotnet/\n",
            },
        },
    });

    // Assert
    assert.equal(result.status, "fail");
    assert.equal(
        result.notice,
        "dotnet-coverage: coverage command failed: missing runtime Microsoft.NETCore.App 8.0.0 — the gate image does not carry this framework; retarget the test project or exclude it from coverage.dotnet.command",
    );
    assert.ok(
        notes.includes("Framework: 'Microsoft.NETCore.App', version '8.0.0' (x64)"),
        "the stderr tail still names the missing runtime",
    );
});
