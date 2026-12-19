// tools/perf/bench.mts — the benchmark harness effect adapter.
//
// All pure logic (argument parsing, volume selection, statistics, rendering)
// lives in runtime/core/perf-bench.mts and is covered by the gate's suite.
// This driver only resolves checkout metadata, spawns the gate and prints.
//
// Usage:
//   node tools/perf/bench.mts [--repo <path>] ... [--runs N]
//       [--verb comply|verify|scan] [--cold] [--json <file>] [--compare <file>]

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";

import {
    benchUsage,
    coldVolumesToRemove,
    parseBenchArgs,
    renderBenchmark,
    type BenchDocument,
    type BenchOptions,
    type BenchVerb,
    type CheckoutBench,
    type CheckoutMetadata,
    type ParsedBenchRun,
} from "../../runtime/core/perf-bench.mts";
import { parseTimingLines } from "../../runtime/lib/timings.mts";

interface CommandOutput {
    status: number;
    stdout: string;
    stderr: string;
}

function runCommand(
    command: string,
    args: readonly string[],
    cwd?: string,
): CommandOutput {
    const result = spawnSync(command, args, {
        cwd,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error !== undefined) {
        throw new Error(`${command} failed: ${result.error.message}`);
    }
    return {
        status: result.status ?? 1,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
    };
}

function checkoutRoot(repo: string): string {
    const result = runCommand("git", [
        "-C",
        resolve(repo),
        "rev-parse",
        "--show-toplevel",
    ]);
    if (result.status !== 0) {
        throw new Error(`not a git repository: ${repo}`);
    }
    return resolve(result.stdout.trim());
}

function checkoutHead(root: string): string {
    const result = runCommand("git", ["-C", root, "rev-parse", "HEAD"]);
    if (result.status !== 0) {
        throw new Error(`cannot read HEAD in ${root}: ${result.stderr.trim()}`);
    }
    return result.stdout.trim();
}

function shimExists(root: string): boolean {
    return existsSync(join(root, "runtime", "comply.sh"));
}

function checkoutPin(root: string, launcher: "shim" | "defined"): string {
    if (launcher === "shim") {
        const envPath = join(root, "runtime", "tool-versions.env");
        return createHash("sha256")
            .update(readFileSync(envPath))
            .digest("hex")
            .slice(0, 12);
    }
    const configPath = join(root, ".defined.json");
    if (!existsSync(configPath)) {
        return "latest";
    }
    try {
        const config = JSON.parse(readFileSync(configPath, "utf8")) as {
            version?: unknown;
        };
        return typeof config.version === "string" ? config.version : "latest";
    } catch {
        return "unknown";
    }
}

function selectEngine(): string {
    const override = process.env.DEFINED_ENGINE;
    if (override !== undefined && override.trim() !== "") {
        return override.trim();
    }
    for (const engine of ["podman", "docker"]) {
        const probe = spawnSync(engine, ["--version"], {
            encoding: "utf8",
        });
        if (probe.status === 0) {
            return engine;
        }
    }
    throw new Error("no container engine found (podman or docker)");
}

function removeColdVolumes(root: string): void {
    const engine = selectEngine();
    const listed = runCommand(engine, [
        "volume",
        "ls",
        "--filter",
        `label=defined.repo.path=${root}`,
        "--format",
        "{{.Name}}",
    ]);
    if (listed.status !== 0) {
        throw new Error(
            `cannot list ${engine} volumes: ${listed.stderr.trim()}`,
        );
    }
    const names = listed.stdout
        .split("\n")
        .map((name) => name.trim())
        .filter((name) => name !== "");
    for (const name of coldVolumesToRemove({ names })) {
        const removed = runCommand(engine, ["volume", "rm", "-f", name]);
        if (removed.status !== 0) {
            throw new Error(
                `cannot remove volume ${name}: ${removed.stderr.trim()}`,
            );
        }
    }
}

function gateInvocation(
    root: string,
    verb: BenchVerb,
): { command: string; args: string[] } {
    if (shimExists(root)) {
        const shim = join(root, "runtime", "comply.sh");
        if (verb === "verify") {
            return { command: shim, args: ["--check-only", "--timings"] };
        }
        if (verb === "scan") {
            return { command: shim, args: ["scan", "--timings"] };
        }
        return { command: shim, args: ["--timings"] };
    }
    return { command: "defined", args: [verb, "--timings"] };
}

function checkoutMetadata(root: string): CheckoutMetadata {
    const launcher = shimExists(root) ? "shim" : "defined";
    const hostCpus = cpus();
    return {
        repo: root,
        head: checkoutHead(root),
        pin: checkoutPin(root, launcher),
        launcher,
        cores: hostCpus.length,
        cpu: hostCpus[0]?.model ?? "unknown",
    };
}

function runCheckout({
    repo,
    options,
}: {
    repo: string;
    options: BenchOptions;
}): CheckoutBench {
    const root = checkoutRoot(repo);
    const metadata = checkoutMetadata(root);
    if (options.cold) {
        removeColdVolumes(root);
    }
    const invocation = gateInvocation(root, options.verb);
    const runs: ParsedBenchRun[] = [];
    for (let index = 1; index <= options.runs; index += 1) {
        process.stderr.write(
            `bench: ${root} ${options.verb} run ${index}/${options.runs}\n`,
        );
        const result = runCommand(invocation.command, invocation.args, root);
        runs.push({
            index,
            status: result.status,
            entries: parseTimingLines({ text: result.stderr }),
        });
    }
    return { metadata, runs };
}

function collect(options: BenchOptions): BenchDocument {
    const seen = new Set<string>();
    const checkouts: CheckoutBench[] = [];
    for (const repo of options.repos) {
        const root = resolve(repo);
        if (seen.has(root)) {
            continue;
        }
        seen.add(root);
        checkouts.push(runCheckout({ repo, options }));
    }
    return {
        version: 1,
        verb: options.verb,
        runsPerCheckout: options.runs,
        cold: options.cold,
        checkouts,
    };
}

/**
 * Run the benchmark CLI: parse arguments, run each checkout, save raw runs
 * when asked, print the Markdown report.
 *
 * @returns The process exit code.
 */
export function runBenchCli(): number {
    let invocation;
    try {
        invocation = parseBenchArgs({
            argv: process.argv.slice(2),
            cwd: process.cwd(),
        });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`bench: ${message}`);
        console.error(benchUsage());
        return 2;
    }
    if (invocation.kind === "help") {
        console.log(benchUsage());
        return 0;
    }
    const options = invocation.options;
    try {
        const baseline =
            options.compare === undefined
                ? undefined
                : (JSON.parse(
                      readFileSync(options.compare, "utf8"),
                  ) as BenchDocument);
        const document = collect(options);
        if (options.json !== undefined) {
            writeFileSync(
                options.json,
                `${JSON.stringify(document, null, 2)}\n`,
            );
        }
        console.log(renderBenchmark({ document, baseline }));
        return 0;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`bench: ${message}`);
        return 1;
    }
}

if (import.meta.main) {
    process.exitCode = runBenchCli();
}
