// core/fixture-files.mts — the deterministic file maps behind the gate's
// integration fixtures.
//
// Pure data: no filesystem, no process. lib/fixture.mts writes these into a
// temp git repo; keeping the maps apart leaves the writer as wiring.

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

        // eslint offence 1: the super-linear-regex spelling from the dotfiles
        // consumer's lib/healthcheck.mts (Sonar typescript:S8786), fixed in its
        // PR #62.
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
