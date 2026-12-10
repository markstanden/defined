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

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { run } from "../../lib/proc.mts";

/**
 * The fixture-owned tsconfig. It names no `types`, because the fixture carries
 * no `@types/node` and installs nothing over the network; that exercises the
 * repo-owned project path while the seeded default's `types: ["node"]` is
 * covered by the standards artefact and its unit tests. Written in prettier's
 * canonical shape (2 spaces, one-line arrays) so a clean fixture passes the
 * node step before any .editorconfig is installed.
 */
export const FIXTURE_TSCONFIG = [
    "{",
    '  "compilerOptions": {',
    '    "strict": true,',
    '    "types": [],',
    '    "module": "nodenext",',
    '    "moduleResolution": "nodenext",',
    '    "noEmit": true',
    "  },",
    '  "include": ["**/*.mts"],',
    '  "exclude": ["node_modules"]',
    "}",
    "",
].join("\n");

/** Path → content for every broken file. Deterministic and self-contained. */
export function brokenFixtureFiles(): Record<string, string> {
    return {
        // The e2e proves the house .NET floor and the house indent; nothing is
        // installed unless `seed` names it.
        ".defined.json": '{ "seed": ["editorconfig", "dotnetProps"] }\n',

        // node: unformatted JSON; prettier --write repairs.
        "package.json": '{ "name" :  "fixture" }\n',

        // typecheck (2026-12-08): a repo-owned strict project over the .mts
        // sources. `lib/typed.mts` returns a string from a number function —
        // a semantic type error, so no fixer can turn it green.
        "tsconfig.json": FIXTURE_TSCONFIG,

        // eslint offence 1: the super-linear-regex spelling from system-config's
        // lib/healthcheck.mts (Sonar typescript:S8786), fixed in its PR #62.
        // Not auto-fixable, so it stays red after comply like the workflow
        // finding; the regression proof that the house rule catches it.
        "lib/healthcheck.mts":
            "export const MARKDOWN_LINK = /\\[[^\\]]*\\]\\(([^)]*)\\)/g;\n",

        // eslint offence 2 (2026-10-03): the public-API documentation floor.
        // Undocumented exported function/class, an empty interface-method
        // docblock, and a @param name that does not match the signature —
        // one file covering the floor's three checks. None of it is
        // auto-fixable (the jsdoc fixers are disabled), so eslint stays red
        // after comply until the semantic repair supplies real prose.
        "lib/contracts.mts":
            "export interface Probe {\n    /** */\n    measure(value: number): number;\n}\n\nexport function measureAll(value: number): number {\n    return value;\n}\n\nexport const describe = function (value: number): string {\n    return String(value);\n};\n\nexport class Meter {\n    read(): number {\n        return 1;\n    }\n\n    /** Scales the value.\n     *\n     * @param multiplier the scaling factor\n     */\n    scale(value: number, factor: number): number {\n        return value * factor;\n    }\n}\n",

        // typecheck offence: a semantic type error no fixer can repair.
        "lib/typed.mts":
            "/**\n * Adds the supplied amount to the running total.\n *\n * @param amount the amount to add; any number is accepted\n * @returns the new total\n */\nexport function add(amount: number): number {\n    return String(amount);\n}\n",

        // shell: shfmt-bad indentation; shfmt -w repairs.
        "script.sh": '#!/usr/bin/env bash\nif true; then\n  echo "hi"\nfi\n',

        // yaml: trailing whitespace; prettier (house config formats YAML) repairs,
        // then yamllint passes.
        "broken.yml": "key:\n  nested: value  \n",

        // workflow: actionlint finding — check-only, the tripwire that must STAY
        // red. The filename follows the naming grammar so the always-on naming
        // step stays green; only the workflow finding gates.
        ".github/workflows/fixture--build.yml":
            "name: CI\non: push\njobs:\n  build:\n    steps:\n      - run: echo hi\n",

        // tofu: fmt drift (misaligned closing brace); tofu fmt repairs. The
        // config is provider-free — core-only `terraform_data` and no
        // `required_providers` — so `tofu init -backend=false` fetches nothing
        // over the network (#89). tflint stays green: its
        // `terraform_required_providers` rule only checks providers actually
        // referenced, so an absent block is clean and only the fmt offence
        // gates. Keep the e2e independent of registry egress.
        "main.tf":
            'terraform {\n  required_version = ">= 1.0"\n}\n\nresource "terraform_data" "probe" {\n   }\n',

        // dotnet (2026-10-03): the CS1591 floor. A packageless classlib (no
        // NuGet sources needed) with an undocumented public static holder —
        // the shape avoids CA1822/CA1052 so the opted-in floor's only findings
        // are the two CS1591 doc errors. dotnet test exits 0 on a classlib.
        // The project names no TargetFramework: the opted-in house props is
        // what makes it build, which is the tripwire for that rule. Check-only
        // on a fresh clone has no props yet, so the step errors NETSDK1013
        // there and the CS1591 floor bites after comply — the opt-in adoption
        // path itself, end to end.
        ".gitignore": "obj/\nbin/\n",
        "src/Contracts/Contracts.csproj":
            '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n  </PropertyGroup>\n</Project>\n',
        "src/Contracts/Probe.cs":
            "namespace Contracts;\n\npublic static class Probe\n{\n    public static int Measure(int value)\n    {\n        return value;\n    }\n}\n",

        // ignore case: behind the host .prettierignore, must never be touched.
        "dotfiles/nvim/lazy-lock.json": '{ "lock":  true }\n',
        ".prettierignore": "dotfiles/nvim/\n",
    };
}

/**
 * Write a fixture repo from a file map into root, git-init it, and commit so
 * every file the map names is tracked. A file the map's `.gitignore` matches
 * stays present on disk but outside the git scope — exactly the shape a
 * locally ignored `.defined.json` has in a work repo.
 */
export async function createFixture({
    root,
    files,
}: {
    root: string;
    files: Record<string, string>;
}): Promise<string> {
    for (const [path, content] of Object.entries(files)) {
        await mkdir(join(root, path.split("/").slice(0, -1).join("/")), {
            recursive: true,
        });
        await writeFile(join(root, path), content);
    }
    await run({ cmd: "git", args: ["init", "-q", "-b", "main"], cwd: root });
    await run({
        cmd: "git",
        args: ["config", "user.email", "fixture@test"],
        cwd: root,
    });
    await run({
        cmd: "git",
        args: ["config", "user.name", "fixture"],
        cwd: root,
    });
    // Disable git's background auto-maintenance: `git commit` would otherwise
    // spawn `maintenance run --auto`, which transiently creates and removes
    // .git/objects/maintenance.lock while the tests walk the tree — a race that
    // surfaces as ENOENT in hashTree.
    await run({
        cmd: "git",
        args: ["config", "maintenance.auto", "false"],
        cwd: root,
    });
    await run({ cmd: "git", args: ["config", "gc.auto", "0"], cwd: root });
    // The host may sign commits (commit.gpgsign = true); a temporary fixture has
    // no key, so the commit would hang on a pinentry prompt. Pin it repo-local.
    await run({
        cmd: "git",
        args: ["config", "commit.gpgsign", "false"],
        cwd: root,
    });
    await run({ cmd: "git", args: ["add", "-A"], cwd: root });
    await run({
        cmd: "git",
        args: ["commit", "-qm", "fixture"],
        cwd: root,
    });
    // A fixture stands in for a real checkout, which has a remote: publish
    // origin/HEAD at the fixture commit so the gate's base-resolution finds a
    // baseline (first adoption, since the fixture commits no .defined.json).
    await run({
        cmd: "git",
        args: ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/heads/main"],
        cwd: root,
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

/**
 * A minimal clean, unadopted repository: no `.defined.json`, no AGENTS.md, no
 * gate-owned defaults, no gate workflow. Content is formatted to the gate's
 * baked defaults — prettier's pure defaults with no `.editorconfig` in the
 * repo — so a read-only scan is green and proves the gate demands no adoption.
 */
export function cleanFixtureFiles(): Record<string, string> {
    return {
        "README.md": "# Fixture\n\nA clean, unadopted repository.\n",
        "lib/echo.mts":
            "/**\n * Echoes the supplied value back to the caller.\n *\n * @param value the value to echo; any number is accepted\n * @returns the same value that was supplied\n */\nexport function echo(value: number): number {\n  return value;\n}\n",
    };
}
