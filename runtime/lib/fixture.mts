// lib/fixture.mts — build a deliberately-broken git repo for gate integration
// tests.
//
// Each ecosystem gets deterministic offences (eslint owns two: the regex
// floor and the documentation floor). The fixture is generated at test time
// into a temp git repo (never stored in the gate's own tracked tree — a
// committed broken fixture would fail the coding-standards repo's own gate).
// Assertions focus on pick-up + auto-fix, not exact messages: check mode
// fails on each broken ecosystem, --fix repairs the auto-fixable ones, and
// a file behind the host .prettierignore is never touched.
//
// This module is the writer (fs + subprocess); the file maps it writes live in
// core/fixture-files.mts and carry no effects of their own.

import { dirname, join } from "node:path";

import { fixtureGitEnv, run } from "../../lib/proc.mts";
import { brokenFixtureFiles } from "../core/fixture-files.mts";
import { nodeEnv } from "./adapters/env.mts";
import { nodeFs } from "./adapters/fs.mts";

/**
 * Write a fixture repo from a file map into root, git-init it, and commit so
 * every file the map names is tracked. A file the map's `.gitignore` matches
 * stays present on disk but outside the git scope — exactly the shape a
 * locally ignored `.defined.json` has in a consumer repo.
 */
export async function createFixture({
    root,
    files,
}: {
    root: string;
    files: Record<string, string>;
}): Promise<string> {
    for (const [path, content] of Object.entries(files)) {
        const destination = join(root, path);
        await nodeFs.mkdir({ path: dirname(destination) });
        await nodeFs.writeText({ path: destination, text: content });
    }
    await run({
        cmd: "git",
        args: ["init", "-q", "-b", "main"],
        cwd: root,
        env: fixtureGitEnv({ env: nodeEnv.all() }),
    });
    await run({
        cmd: "git",
        args: ["config", "user.email", "fixture@test"],
        cwd: root,
        env: fixtureGitEnv({ env: nodeEnv.all() }),
    });
    await run({
        cmd: "git",
        args: ["config", "user.name", "fixture"],
        cwd: root,
        env: fixtureGitEnv({ env: nodeEnv.all() }),
    });
    // Disable git's background auto-maintenance: `git commit` would otherwise
    // spawn `maintenance run --auto`, which transiently creates and removes
    // .git/objects/maintenance.lock while the tests walk the tree — a race that
    // surfaces as ENOENT in hashTree.
    await run({
        cmd: "git",
        args: ["config", "maintenance.auto", "false"],
        cwd: root,
        env: fixtureGitEnv({ env: nodeEnv.all() }),
    });
    await run({
        cmd: "git",
        args: ["config", "gc.auto", "0"],
        cwd: root,
        env: fixtureGitEnv({ env: nodeEnv.all() }),
    });
    // The host may sign commits (commit.gpgsign = true); a temporary fixture has
    // no key, so the commit would hang on a pinentry prompt. Pin it repo-local.
    await run({
        cmd: "git",
        args: ["config", "commit.gpgsign", "false"],
        cwd: root,
        env: fixtureGitEnv({ env: nodeEnv.all() }),
    });
    await run({
        cmd: "git",
        args: ["add", "-A"],
        cwd: root,
        env: fixtureGitEnv({ env: nodeEnv.all() }),
    });
    await run({
        cmd: "git",
        args: ["commit", "-qm", "fixture"],
        cwd: root,
        env: fixtureGitEnv({ env: nodeEnv.all() }),
    });
    // A fixture stands in for a real checkout, which has a remote: publish
    // origin/HEAD at the fixture commit so the gate's base-resolution finds a
    // baseline (first adoption, since the fixture commits no .defined.json).
    await run({
        cmd: "git",
        args: ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/heads/main"],
        cwd: root,
        env: fixtureGitEnv({ env: nodeEnv.all() }),
    });
    return root;
}

/**
 * Write the broken fixture into root, git-init it, and commit so every file is
 * tracked. Returns the repo root.
 */
export async function createBrokenFixture({
    root,
}: {
    root: string;
}): Promise<string> {
    return createFixture({ root, files: brokenFixtureFiles() });
}
