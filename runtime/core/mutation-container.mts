// core/mutation-container.mts — pure container wrapper argument, check and
// lifecycle logic for the mutation audit. Effect adapters bind podman and the
// host filesystem; tests pin every podman argv and failure path without it.

import {
    DEFAULT_MUTATION_CONCURRENCY,
    parseMutationConcurrency,
} from "./mutation-concurrency.mts";

/** One command result with captured output. */
export interface MutationCommandResult {
    /** Process exit status, or a non-zero fallback when the command did not start. */
    readonly status: number;
    /** Captured standard output (empty when streamed). */
    readonly stdout: string;
    /** Captured standard error (empty when streamed). */
    readonly stderr: string;
}

/** Options for running one mutation audit child command. */
export interface MutationCommandOptions {
    /** Working directory for the command. */
    readonly cwd?: string;
    /** Environment for the command. */
    readonly env?: NodeJS.ProcessEnv;
    /** Inherit stdio so long-running output streams live. */
    readonly stream?: boolean;
}

/** Run one child command and return its status and captured output. */
export type MutationCommandRunner = (
    command: string,
    args: readonly string[],
    options?: MutationCommandOptions,
) => MutationCommandResult;

/** Default local image tag for the containerised mutation audit. */
export const DEFAULT_MUTATION_IMAGE = "defined-mutation:local";
/** Default podman container name for the mutation audit. */
export const DEFAULT_MUTATION_CONTAINER = "defined-mutation";
/** Host and container directory names for the disk-backed mutation temp directory. */
export const MUTATION_AUDIT_TMP = "/mutation-tmp";

/** Parsed run-container.sh arguments. */
export type MutationContainerCommand =
    | { readonly kind: "help" }
    | { readonly kind: "error"; readonly message: string }
    | {
          readonly kind: "run";
          readonly foreground: boolean;
          readonly force: boolean;
      };

/** Injected effects for the container runner CLI. */
export interface MutationContainerEnvironment {
    /** Repository root mounted at /work. */
    root: string;
    /** Arguments after the script name. */
    args: readonly string[];
    /** Image tag to run. */
    image: string;
    /** Container name to create. */
    name: string;
    /** Host temp directory mounted into the container. */
    hostTmp: string;
    /** Container temp directory used as TMPDIR. */
    auditTmp: string;
    /** Raw MUTATION_CONCURRENCY setting; unset uses the default. */
    concurrency: string | undefined;
    /** Invoking user id mapped into the container. */
    uid: number;
    /** Invoking group id mapped into the container. */
    gid: number;
    /** Command runner for podman. */
    runner: MutationCommandRunner;
    /** Create a directory on the host. */
    mkdir: (path: string) => void;
    /** Standard output stream. */
    stdout: { write: (chunk: string) => void };
    /** Standard error stream. */
    stderr: { write: (chunk: string) => void };
}

/**
 * The run-container.sh usage text.
 *
 * @returns The usage message.
 */
export function mutationContainerUsage(): string {
    return (
        "usage: tools/mutation/run-container.sh [--foreground|-f] [--force] [--help]\n" +
        "\n" +
        "  --foreground, -f  run attached and remove the container on exit\n" +
        "  --force           forward --force to Stryker, ignoring the incremental cache\n" +
        "  --help, -h        print this message\n" +
        "\n" +
        `MUTATION_CONCURRENCY sets Stryker workers and container caps (default ${DEFAULT_MUTATION_CONCURRENCY}).\n`
    );
}

/**
 * Parse the container wrapper's arguments.
 *
 * @param args The arguments after the script name.
 * @returns The parsed command or an error message.
 */
export function parseMutationContainerArgs(
    args: readonly string[],
): MutationContainerCommand {
    let foreground = false;
    let force = false;
    for (const arg of args) {
        switch (arg) {
            case "--foreground":
            case "-f":
                foreground = true;
                break;
            case "--force":
                force = true;
                break;
            case "--help":
            case "-h":
                return { kind: "help" };
            default:
                return { kind: "error", message: `unknown argument: ${arg}` };
        }
    }
    return { kind: "run", foreground, force };
}

/**
 * Build the complete podman command for one mutation audit run.
 *
 * @param input The container settings and audit flags.
 * @param input.image The image tag to run.
 * @param input.name The container name to create.
 * @param input.repoRoot The host repository root mounted at /work.
 * @param input.uid The invoking user id mapped into the container.
 * @param input.gid The invoking group id mapped into the container.
 * @param input.hostTmp The host temp directory mounted into the container.
 * @param input.auditTmp The container temp path used as TMPDIR.
 * @param input.foreground Whether to run attached and remove on exit.
 * @param input.force Whether to forward --force to StrykerJS.
 * @param input.concurrency Resolved Stryker worker count and container cap size.
 * @returns The podman arguments, starting with `run`.
 */
export function mutationContainerRunArgs(input: {
    readonly image: string;
    readonly name: string;
    readonly repoRoot: string;
    readonly uid: number;
    readonly gid: number;
    readonly hostTmp: string;
    readonly auditTmp: string;
    readonly foreground: boolean;
    readonly force: boolean;
    readonly concurrency: number;
}): string[] {
    const auditCommand = ["bash", "tools/mutation/run-audit.sh"];
    if (input.force) {
        auditCommand.push("--force");
    }
    return [
        "run",
        ...(input.foreground ? ["--rm"] : ["-d"]),
        "--name",
        input.name,
        "--init",
        "--userns=keep-id",
        "--user",
        `${input.uid}:${input.gid}`,
        `--cpus=${input.concurrency}`,
        `--memory=${input.concurrency}g`,
        `--memory-swap=${input.concurrency}g`,
        `--pids-limit=${input.concurrency * 128}`,
        "-v",
        `${input.repoRoot}:/work:rw`,
        "-v",
        `${input.hostTmp}:${input.auditTmp}:rw`,
        "-w",
        "/work",
        "-e",
        "HOME=/tmp",
        "-e",
        `TMPDIR=${input.auditTmp}`,
        "-e",
        `MUTATION_CONCURRENCY=${input.concurrency}`,
        input.image,
        ...auditCommand,
    ];
}

/** Check the image exists, writing the build hint when it is missing. */
function checkImage(environment: MutationContainerEnvironment): number | null {
    const imageCheck = environment.runner(
        "podman",
        ["image", "exists", environment.image],
        { cwd: environment.root },
    );
    if (imageCheck.status !== 0) {
        environment.stderr.write(
            `missing image ${environment.image}; build it with: podman build -t ${environment.image} tools/mutation\n`,
        );
        return 1;
    }
    return null;
}

/** Check for an existing container, refusing a running one and removing a stale one. */
function prepareContainer(
    environment: MutationContainerEnvironment,
): number | null {
    const containerCheck = environment.runner(
        "podman",
        ["container", "exists", environment.name],
        { cwd: environment.root },
    );
    if (containerCheck.status !== 0) {
        return null;
    }
    const inspect = environment.runner(
        "podman",
        ["inspect", "--format", "{{.State.Running}}", environment.name],
        { cwd: environment.root },
    );
    if (inspect.status === 0 && inspect.stdout.trim() === "true") {
        environment.stderr.write(
            `mutation container ${environment.name} is already running\n`,
        );
        return 1;
    }
    const remove = environment.runner("podman", ["rm", environment.name], {
        cwd: environment.root,
    });
    if (remove.status !== 0) {
        environment.stderr.write(
            `failed to remove stale mutation container ${environment.name}\n`,
        );
        return remove.status;
    }
    return null;
}

/**
 * Run the mutation audit in a detached, resource-capped podman container.
 *
 * @param environment The repository, container settings, runner and streams.
 * @returns Zero on success, two on a usage or concurrency error, or the first
 * failing command's status.
 */
export function runMutationContainerCli(
    environment: MutationContainerEnvironment,
): number {
    const command = parseMutationContainerArgs(environment.args);
    if (command.kind === "help") {
        environment.stdout.write(mutationContainerUsage());
        return 0;
    }
    if (command.kind === "error") {
        environment.stderr.write(
            `${command.message}\n${mutationContainerUsage()}`,
        );
        return 2;
    }
    const concurrency = parseMutationConcurrency(environment.concurrency);
    if (concurrency.kind === "error") {
        environment.stderr.write(`${concurrency.message}\n`);
        return 2;
    }

    const imageStatus = checkImage(environment);
    if (imageStatus !== null) {
        return imageStatus;
    }
    const containerStatus = prepareContainer(environment);
    if (containerStatus !== null) {
        return containerStatus;
    }

    environment.mkdir(environment.hostTmp);
    const podmanArgs = mutationContainerRunArgs({
        image: environment.image,
        name: environment.name,
        repoRoot: environment.root,
        uid: environment.uid,
        gid: environment.gid,
        hostTmp: environment.hostTmp,
        auditTmp: environment.auditTmp,
        foreground: command.foreground,
        force: command.force,
        concurrency: concurrency.concurrency,
    });
    if (command.foreground) {
        return environment.runner("podman", podmanArgs, {
            cwd: environment.root,
            stream: true,
        }).status;
    }
    const started = environment.runner("podman", podmanArgs, {
        cwd: environment.root,
    });
    if (started.status !== 0) {
        return started.status;
    }
    environment.stdout.write(
        `started ${environment.name}; follow logs: podman logs -f ${environment.name}\n` +
            `stop gracefully: podman stop -t 120 ${environment.name}\n`,
    );
    return 0;
}
