// Integration test: the two-verb runtime contract against a real gate run.
//
// Builds a deliberately-broken git repo (lib/fixture.mts), drives the real
// gate against it in-container via runtime/comply.sh, and asserts:
//   1. `--check-only` FAILS non-zero, read-only (every broken ecosystem picked
//      up, bootstrap drift detected, and every file byte-identical after —
//      hash proof that the read-only pass never writes to the checkout).
//   2. `comply` (the default) bootstraps, repairs the auto-fixable ones
//      (node/shell/yaml/tofu go green), stays red for the check-only workflow
//      step, and reports a `not_compliant` JSON result.
//   3. A file behind the host .prettierignore is never touched — even by
//      comply's repair pass.
//   4. After semantic repair of the workflow file, both `--check-only` and
//      `comply` exit 0 with a `compliant` JSON result.
//
// Requires a container engine + the gate image (comply.sh builds it on first
// run). Skips cleanly when no engine is usable so `node --test` stays
// runnable on a bare machine. It also skips under `act`: act runs each step
// in its own runner container, and the fixture nests the gate *inside* that —
// comply.sh mounts a temp repo path, but that path lives in the runner
// container's namespace, which the host engine (reached via the mounted
// socket) cannot see. Gate-in-container cannot work under act; the real
// runner or direct podman is required.
// Run: node --test runtime/fixture.test.mts

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";

import {
    cleanFixtureFiles,
    brokenFixtureFiles,
    FIXTURE_TSCONFIG,
} from "./core/fixture-files.mts";
import { createBrokenFixture, createFixture } from "./lib/fixture.mts";
import { nodeEnv } from "./lib/adapters/env.mts";
import { fixtureGitEnv, run } from "../lib/proc.mts";
import {
    gateShim,
    hasContainerEngine,
    parseGate,
    removeFixtureRepo,
    type GateResult,
} from "./test-helpers.mts";

async function makeTemp(): Promise<string> {
    return mkdtemp(join(tmpdir(), "quality-fixture-"));
}

/**
 * Walk every regular file under root and return path → sha256, except
 * `.git/index`.
 *
 * The index is git's stat cache, not checkout content: git rewrites it on the
 * first read after a commit when the recorded stat looks racy, so the gitleaks
 * step's `git status --ignored` (a read) changes its bytes on a CI runner while
 * leaving every tracked file and every other `.git` entry alone. Hashing it made
 * the no-write assertion depend on filesystem timing. Everything else under
 * `.git` (refs, objects, logs, stray lock files) is still hashed, so a genuine
 * write or ref update still fails the assertion.
 */
function hashTree(root: string): Map<string, string> {
    const hashes = new Map<string, string>();
    const walk = (dir: string): void => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.isFile()) {
                const path = relative(root, full);
                if (path === join(".git", "index")) {
                    continue;
                }
                const digest = createHash("sha256")
                    .update(readFileSync(full))
                    .digest("hex");
                hashes.set(path, digest);
            }
        }
    };
    walk(root);
    return hashes;
}

function assertTreeUntouched(root: string, before: Map<string, string>): void {
    const after = hashTree(root);
    assert.deepEqual(
        [...after].sort(),
        [...before].sort(),
        "verify must never write to the checkout",
    );
}

/** True when a check is present and not a clean pass or skip. */
function isUnsuccessful(result: GateResult, check: string): boolean {
    return ["fail", "error", "blocked"].includes(result.results[check] ?? "");
}

/** The selection notice message a scan must carry, or fail loudly. */
function scanSelectionMessage(result: GateResult): string {
    const notice = result.notices?.find((entry) => entry.kind === "selection");
    assert.ok(notice, "scan must carry a selection notice");
    return notice.message;
}

// Deterministic, engine-free regression guard for #89: the tofu fixture must
// stay provider-free. A provider declaration, a `provider` block or any
// resource other than the core-only `terraform_data` makes `tofu init` fetch a
// registry provider, and flaky egress then fails this e2e for a reason
// unrelated to the change under test.
test("the tofu fixture declares no provider and fetches nothing over the network", () => {
    // Arrange
    const mainTf = brokenFixtureFiles()["main.tf"] ?? "";

    // Act & Assert — the fixture source is the subject; nothing to stage.
    assert.match(mainTf, /resource "terraform_data"/u);

    // Act & Assert — and no registry provider is declared.
    assert.doesNotMatch(
        mainTf,
        /required_providers|\bprovider\s+"|\bresource\s+"(?!terraform_data")/u,
        "the tofu fixture must not declare a provider or a provider-backed resource (#89)",
    );
});

for (const row of [
    { label: "net8", targetFramework: "net8.0" },
    { label: "net10", targetFramework: "net10.0" },
    { label: "net11", targetFramework: "net11.0" },
]) {
    // Why use temp-cleanup-missing here: finally calls removeFixtureRepo, which
    // removes the root through an imported cleanup helper.
    test(
        `a ${row.label} project formats and builds through the gate image`,
        { skip: !hasContainerEngine() },
        async () => {
            // Arrange — a clean project whose own csproj sets the target
            // framework. Exercises that SDK through the gate image.
            const root = await makeTemp();
            try {
                await createFixture({
                    root,
                    files: {
                        ".defined.json":
                            '{ "seed": ["editorconfig", "dotnetProps"] }\n',
                        ".gitignore": "obj/\nbin/\n",
                        "src/Contracts/Contracts.csproj":
                            '<Project Sdk="Microsoft.NET.Sdk">\n' +
                            "  <PropertyGroup>\n" +
                            `    <TargetFramework>${row.targetFramework}</TargetFramework>\n` +
                            "  </PropertyGroup>\n" +
                            "</Project>\n",
                        "src/Contracts/Probe.cs":
                            "namespace Contracts;\n\n" +
                            `/// <summary>Exposes a probe value for the ${row.label} fixture.</summary>\n` +
                            "public static class Probe\n" +
                            "{\n" +
                            "    /// <summary>Returns the supplied value unchanged.</summary>\n" +
                            '    /// <param name="value">The value to return.</param>\n' +
                            "    /// <returns>The value supplied by the caller.</returns>\n" +
                            "    public static int Measure(int value)\n" +
                            "    {\n" +
                            "        return value;\n" +
                            "    }\n" +
                            "}\n",
                    },
                });

                // Act
                const comply = await run({
                    cmd: gateShim(),
                    args: ["--full"],
                    cwd: root,
                    env: fixtureGitEnv({ env: nodeEnv.all() }),
                });

                // Assert
                assert.equal(
                    comply.status,
                    0,
                    `${row.label} comply should pass, got:\n${comply.stdout}\n${comply.stderr}`,
                );
                const gate = parseGate(comply.stdout);
                assert.equal(gate.status, "compliant");
                assert.equal(
                    gate.results.dotnet,
                    "pass",
                    `the dotnet step must format and build the ${row.targetFramework} project`,
                );
            } finally {
                await removeFixtureRepo(root);
            }
        },
    );
}

// Why use assertion-in-loop here: the ecosystem rows are one behaviour — the
// broken fixture must be picked up in full — and each row's message names the
// failing ecosystem.
// Why use temp-cleanup-missing here: finally calls removeFixtureRepo, which
// removes the root through an imported cleanup helper.
test(
    "check-only fails read-only on broken code; comply repairs safe findings and stays red for check-only ones",
    { skip: !hasContainerEngine() },
    async () => {
        // Arrange — one deliberately broken checkout, shared by both phases.
        const root = await makeTemp();
        try {
            await createBrokenFixture({ root });
            const before = hashTree(root);

            // Act — the read-only pass.
            // ---- check-only: non-zero, every ecosystem picked up, no writes ----
            const checkOnly = await run({
                cmd: gateShim(),
                args: ["--check-only", "--full", "--timings"],
                cwd: root,
                env: fixtureGitEnv({ env: nodeEnv.all() }),
            });

            // Assert
            assert.equal(
                checkOnly.status,
                1,
                `check-only should fail, got:\n${checkOnly.stdout}`,
            );
            // --timings is instrumentation only: stdout stays one JSON result
            // line, and the phase/step durations land on stderr.
            assert.match(
                checkOnly.stderr,
                /defined: timing no-fix\/naming \d+ms/u,
                "check-only must report step timings on stderr with --timings",
            );
            assert.match(
                checkOnly.stderr,
                /defined: timing verify total \d+ms/u,
            );
            const checked = parseGate(checkOnly.stdout);
            assert.equal(checked.status, "not_compliant");
            for (const step of [
                "node",
                "eslint",
                "shell",
                "yaml",
                "workflow",
                "tofu",
            ]) {
                assert.ok(
                    isUnsuccessful(checked, step),
                    `${step} should be picked up by the check-only pass, got ${checked.results[step]}`,
                );
            }
            // Bootstrap drift is a check-only finding too: the fixture opts in,
            // and nothing is installed yet.
            assert.equal(checked.results.bootstrap, "fail");
            assert.ok(
                checked.errors?.some((error) => error.check === "bootstrap"),
                "bootstrap drift must appear in errors",
            );
            // The documentation floor must appear in errors: broken docblocks
            // are findings (eslint), never repair output (no autofill).
            const eslintError = checked.errors?.find(
                (error) => error.check === "eslint",
            );
            assert.ok(eslintError, "an eslint finding must appear in errors");
            assert.ok(
                eslintError.rule?.startsWith("jsdoc/") ?? false,
                "a jsdoc documentation finding must appear in errors",
            );
            assertTreeUntouched(root, before);

            // Act
            // ---- comply: bootstraps, repairs, workflow stays red ----
            const comply = await run({
                cmd: gateShim(),
                args: ["--full"],
                cwd: root,
                env: fixtureGitEnv({ env: nodeEnv.all() }),
            });

            // Assert
            assert.equal(
                comply.status,
                1,
                "comply still fails (workflow is check-only)",
            );
            const repaired = parseGate(comply.stdout);
            assert.equal(repaired.status, "not_compliant");
            for (const step of ["node", "shell", "yaml", "tofu"]) {
                assert.equal(
                    isUnsuccessful(repaired, step),
                    false,
                    `${step} should be repaired by comply, got ${repaired.results[step]}`,
                );
            }
            assert.equal(
                repaired.results.workflow,
                "fail",
                "workflow stays red after comply (actionlint is check-only)",
            );
            assert.equal(
                repaired.results.eslint,
                "fail",
                "eslint stays red after comply (the regexp rule is not auto-fixable)",
            );
            assert.equal(
                repaired.results.dotnet,
                "fail",
                "dotnet stays red after comply (CS1591 needs written prose, not a fixer)",
            );
            assert.equal(
                repaired.results.typecheck,
                "fail",
                "typecheck stays red after comply (a type error has no fixer)",
            );

            // Ignored file untouched even by comply's repair pass.
            const ignored = await readFile(
                join(root, "dotfiles/nvim/lazy-lock.json"),
                "utf8",
            );
            assert.equal(
                ignored,
                brokenFixtureFiles()["dotfiles/nvim/lazy-lock.json"],
            );
        } finally {
            await removeFixtureRepo(root);
        }
    },
);

// Why use assertion-in-loop here: the ecosystem rows are one behaviour — scan
// must pick up the whole broken fixture — and each row's message names the
// failing ecosystem.
// Why use temp-cleanup-missing here: finally calls removeFixtureRepo, which
// removes the root through an imported cleanup helper.
test(
    "scan reports broken code, skips the bootstrap check, and neither writes nor adopts",
    { skip: !hasContainerEngine() },
    async () => {
        // Arrange — the same broken checkout verify rejects, with no adoption.
        const root = await makeTemp();
        try {
            await createBrokenFixture({ root });
            const before = hashTree(root);

            // Act
            const scan = await run({
                cmd: gateShim(),
                args: ["scan", "--full"],
                cwd: root,
                env: fixtureGitEnv({ env: nodeEnv.all() }),
            });

            // Assert
            assert.equal(
                scan.status,
                1,
                `scan should fail, got:\n${scan.stdout}`,
            );
            const gate = parseGate(scan.stdout);
            assert.equal(gate.status, "not_compliant");
            for (const step of [
                "node",
                "eslint",
                "shell",
                "yaml",
                "workflow",
                "tofu",
            ]) {
                assert.ok(
                    isUnsuccessful(gate, step),
                    `${step} should be picked up by scan, got ${gate.results[step]}`,
                );
            }
            // The headline difference from verify: bootstrap is a clean skip,
            // never a drift finding, because scan never adopts.
            assert.equal(gate.results.bootstrap, "skip");
            assert.equal(
                gate.errors?.some((error) => error.check === "bootstrap") ??
                    false,
                false,
                "scan must not report bootstrap drift",
            );
            // The static tier skips every dynamic step, including typecheck
            // and the systems the fixture declares no consumer command for.
            assert.equal(gate.results["node-checks"], "skip");
            assert.equal(gate.results["node-coverage"], "skip");
            assert.equal(gate.results.typecheck, "skip");
            assert.equal(gate.results.dotnet, "skip");
            assert.equal(gate.results["dotnet-coverage"], "skip");
            assert.match(
                scanSelectionMessage(gate),
                /typecheck.*run comply for the full verdict/u,
            );
            // Never adopts: every gate-owned artefact stays absent, and the
            // whole tree (including .git) is byte-identical afterwards. The
            // fixture ships its own .defined.json; the tree hash covers it.
            for (const artefact of [
                ".editorconfig",
                ".gitattributes",
                "Directory.Build.props",
                "AGENTS.md",
                ".github/workflows/defined--verify.yml",
            ]) {
                assert.equal(
                    existsSync(join(root, artefact)),
                    false,
                    `scan must never create ${artefact}`,
                );
            }
            assertTreeUntouched(root, before);
        } finally {
            await removeFixtureRepo(root);
        }
    },
);

// Why use temp-cleanup-missing here: finally calls removeFixtureRepo, which
// removes the root through an imported cleanup helper.
test(
    "scan is green on a clean, unadopted repository without touching it",
    { skip: !hasContainerEngine() },
    async () => {
        // Arrange — nothing wrong, nothing adopted: the try-out promise.
        const root = await makeTemp();
        try {
            await createFixture({ root, files: cleanFixtureFiles() });
            const before = hashTree(root);

            // Act
            const scan = await run({
                cmd: gateShim(),
                args: ["scan", "--full"],
                cwd: root,
                env: fixtureGitEnv({ env: nodeEnv.all() }),
            });

            // Assert
            assert.equal(
                scan.status,
                0,
                `scan should pass, got:\n${scan.stdout}`,
            );
            const gate = parseGate(scan.stdout);
            assert.equal(gate.status, "compliant");
            assert.equal(gate.results.bootstrap, "skip");
            assert.equal("errors" in gate, false);
            assert.equal(
                existsSync(join(root, "AGENTS.md")),
                false,
                "an install-less scan seeds no AGENTS block",
            );
            assertTreeUntouched(root, before);
        } finally {
            await removeFixtureRepo(root);
        }
    },
);

// Why use temp-cleanup-missing here: finally calls removeFixtureRepo, which
// removes the root through an imported cleanup helper.
test(
    "scan skips typecheck on a clean repo with a root tsconfig and says so",
    { skip: !hasContainerEngine() },
    async () => {
        // Arrange — the clean fixture plus a repo-owned strict project.
        const root = await makeTemp();
        try {
            await createFixture({
                root,
                files: {
                    ...cleanFixtureFiles(),
                    "tsconfig.json": FIXTURE_TSCONFIG,
                },
            });
            const before = hashTree(root);

            // Act
            const scan = await run({
                cmd: gateShim(),
                args: ["scan", "--full"],
                cwd: root,
                env: fixtureGitEnv({ env: nodeEnv.all() }),
            });

            // Assert
            assert.equal(
                scan.status,
                0,
                `scan should pass, got:\n${scan.stdout}`,
            );
            const gate = parseGate(scan.stdout);
            assert.equal(gate.status, "compliant");
            assert.equal(gate.results.typecheck, "skip");
            assert.match(
                scanSelectionMessage(gate),
                /typecheck.*run comply for the full verdict/u,
            );
            assertTreeUntouched(root, before);
        } finally {
            await removeFixtureRepo(root);
        }
    },
);

// Why use temp-cleanup-missing here: finally calls removeFixtureRepo, which
// removes the root through an imported cleanup helper.
test(
    "scan honours a locally ignored .defined.json (consumer-repo use)",
    { skip: !hasContainerEngine() },
    async () => {
        // Arrange — a clean repo whose config is present on disk but gitignored,
        // so the git scope never carries it; the gate must still read it.
        const root = await makeTemp();
        try {
            await createFixture({
                root,
                files: {
                    ...cleanFixtureFiles(),
                    "package.json":
                        '{\n  "name": "fixture",\n  "private": true\n}\n',
                    ".gitignore": ".defined.json\n",
                },
            });
            await writeFile(
                join(root, ".defined.json"),
                `${JSON.stringify({ eslint: { disable: true } }, null, 2)}\n`,
            );
            const listed = await run({
                cmd: "git",
                args: ["ls-files", "-co", "--exclude-standard"],
                cwd: root,
                env: fixtureGitEnv({ env: nodeEnv.all() }),
            });
            assert.equal(
                listed.stdout.split("\n").includes(".defined.json"),
                false,
                "the fixture config must be outside the git scope",
            );
            const before = hashTree(root);

            // Act
            const scan = await run({
                cmd: gateShim(),
                args: ["scan", "--full"],
                cwd: root,
                env: fixtureGitEnv({ env: nodeEnv.all() }),
            });

            // Assert — the declared ESLint disable took effect, proving the
            // config was read off the mount even though git ignores it.
            assert.equal(
                scan.status,
                0,
                `scan should pass, got:\n${scan.stdout}`,
            );
            const gate = parseGate(scan.stdout);
            assert.equal(gate.status, "compliant");
            assert.equal(gate.results.eslint, "skip");
            assert.equal(gate.results["node-checks"], "skip");
            assert.equal(gate.results.bootstrap, "skip");
            assertTreeUntouched(root, before);
        } finally {
            await removeFixtureRepo(root);
        }
    },
);

// Why use assertion-in-loop here: both argument variants are one behaviour —
// the repaired fixture is green either way — and the failure message names the
// failing variant.
// Why use temp-cleanup-missing here: finally calls removeFixtureRepo, which
// removes the root through an imported cleanup helper.
test(
    "check-only and comply are both green after semantic repair",
    { skip: !hasContainerEngine() },
    async () => {
        // Arrange
        const root = await makeTemp();
        try {
            await createBrokenFixture({ root });

            // Act
            // comply installs the opted-in artefacts + repairs safe findings;
            // workflow stays red until a human/agent fixes the check-only
            // finding.
            const comply = await run({
                cmd: gateShim(),
                args: ["--full"],
                cwd: root,
                env: fixtureGitEnv({ env: nodeEnv.all() }),
            });
            // Assert
            assert.equal(comply.status, 1, "workflow is still check-only-red");

            // Arrange
            // Semantic repair: give the workflow a job-level permissions block
            // (zizmor: excessive-permissions) and a runs-on. The fix must also
            // be prettier-formatted (4-space indent, per the .editorconfig
            // comply installed), or the node step stays red.
            const workflowPath = join(
                root,
                ".github/workflows/fixture--build.yml",
            );
            const repaired = [
                "name: CI",
                "on: push",
                "jobs:",
                "    build:",
                "        runs-on: ubuntu-latest",
                "        permissions:",
                "            contents: read",
                "        steps:",
                "            - run: echo hi",
                "",
            ].join("\n");
            await writeFile(workflowPath, repaired);

            // Repair the ESLint findings: the post-fix regex from the dotfiles
            // consumer's PR #62 (exclude `[` from the class, written
            // `[^[\]]` — the spelling the core no-useless-escape rule
            // accepts), and the documentation floor's real prose — written by
            // hand, never autofilled, matching the house style (4-space
            // indent).
            await writeFile(
                join(root, "lib/healthcheck.mts"),
                "export const MARKDOWN_LINK = /\\[[^[\\]]*\\]\\(([^)]*)\\)/g;\n",
            );
            await writeFile(
                join(root, "lib/contracts.mts"),
                [
                    "/** Probes numeric values by echoing them back. */",
                    "export interface Probe {",
                    "    /** Echoes the supplied value back to the caller. */",
                    "    measure(value: number): number;",
                    "}",
                    "",
                    "/**",
                    " * Measures the supplied value by returning it unchanged.",
                    " *",
                    " * @param value the value to measure; any number is accepted",
                    " * @returns the same value that was supplied",
                    " */",
                    "export function measure(value: number): number {",
                    "    return value;",
                    "}",
                    "",
                ].join("\n"),
            );

            // Repair the typecheck finding: return the value the signature
            // promises. No fixer exists for a semantic type error.
            await writeFile(
                join(root, "lib/typed.mts"),
                [
                    "/**",
                    " * Adds the supplied amount to the running total.",
                    " *",
                    " * @param amount the amount to add; any number is accepted",
                    " * @returns the new total",
                    " */",
                    "export function add(amount: number): number {",
                    "    return amount;",
                    "}",
                    "",
                ].join("\n"),
            );

            // Repair the CS1591 finding: the documented static holder. The
            // shape (static class + static member) keeps the CA analysers
            // quiet so the only red/green delta is the documentation itself.
            await writeFile(
                join(root, "src/Contracts/Probe.cs"),
                [
                    "namespace Contracts;",
                    "",
                    "/// <summary>",
                    "/// Probes numeric values by echoing them back.",
                    "/// </summary>",
                    "public static class Probe",
                    "{",
                    "    /// <summary>",
                    "    /// Echoes the supplied value back to the caller.",
                    "    /// </summary>",
                    '    /// <param name="value">The value to echo; any integer is accepted.</param>',
                    "    /// <returns>The same value that was supplied.</returns>",
                    "    public static int Measure(int value) => value;",
                    "}",
                    "",
                ].join("\n"),
            );

            // Act & Assert — each variant must be green after the repair.
            for (const args of [["--check-only", "--full"], ["--full"]]) {
                const label = args.includes("--check-only")
                    ? "--check-only"
                    : "comply";
                const result = await run({
                    cmd: gateShim(),
                    args,
                    cwd: root,
                    env: fixtureGitEnv({ env: nodeEnv.all() }),
                });
                assert.equal(
                    result.status,
                    0,
                    `${label} should pass after semantic repair, got:\n${result.stdout}`,
                );
                const gate = parseGate(result.stdout);
                assert.equal(
                    gate.status,
                    "compliant",
                    `${label} must report a compliant result`,
                );
                assert.equal(
                    "errors" in gate,
                    false,
                    `${label} compliant result omits the errors key`,
                );
            }
        } finally {
            await removeFixtureRepo(root);
        }
    },
);

// Why use temp-cleanup-missing here: finally calls removeFixtureRepo, which
// removes the root through an imported cleanup helper.
test(
    "a piped report larger than the 64 KiB pipe buffer parses whole",
    { skip: !hasContainerEngine() },
    async () => {
        // Arrange — one unawaited assertion per file, enough findings that the
        // single-line JSON report exceeds the 64 KiB kernel pipe buffer. The
        // regression guards process.exit() cutting the report mid-string when
        // stdout is not a terminal (report truncation at a pipe).
        const files: Record<string, string> = {};
        for (let index = 1; index <= 600; index++) {
            const name = `Unawaited${String(index).padStart(3, "0")}Tests`;
            files[`${name}.cs`] =
                `using Xunit;\n\npublic class ${name}\n{\n    [Fact]\n    public async Task Case()\n    {\n        Assert.ThrowsAsync<ArgumentException>(() => Run());\n    }\n}\n`;
        }
        const root = await makeTemp();
        try {
            await createFixture({ root, files });

            // Act
            const scan = await run({
                cmd: gateShim(),
                args: ["scan"],
                cwd: root,
                env: fixtureGitEnv({ env: nodeEnv.all() }),
            });

            // Assert — the consumer's view: the report must be complete JSON,
            // and it must be large enough that the defect would have cut it.
            const parsed = parseGate(scan.stdout);
            assert.equal(scan.status, 1);
            assert.ok(
                scan.stdout.length > 65536,
                `the fixture must produce a report over 64 KiB, got ${scan.stdout.length} bytes`,
            );
            assert.equal(parsed.status, "not_compliant");
            assert.ok(
                (parsed.errors?.length ?? 0) >= 600,
                `every generated finding must survive, got ${parsed.errors?.length ?? 0}`,
            );
        } finally {
            await removeFixtureRepo(root);
        }
    },
);
