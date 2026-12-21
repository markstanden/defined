---
Area: decisions
Keywords: dotnet, dotnet test, Microsoft.Testing.Platform, MTP, VSTest, global.json, DOTNET_TEST_RUNNER, xunit, test runner, discovery parity
Summary: The gate detects the .NET test CLI mode from DOTNET_TEST_RUNNER or global.json (a recognised env value overrides global.json) and uses the named --solution or --project options under MTP, keeping the positional call for VSTest consumers.
---

# Decision — detect the .NET test runner from `DOTNET_TEST_RUNNER` or `global.json`

## Facts

- `runtime/steps/dotnet.mts` runs `dotnet test` in the verification pass: one
  call per discovered or declared workspace (`runVerifyPhase`). Before this
  decision every call was positional (`dotnet test <workspace> --no-build
--no-restore`), which is the VSTest shape.
- Under .NET 10, a repo opts into the new MTP `dotnet test` mode with
  `global.json`:
  `{ "test": { "runner": "Microsoft.Testing.Platform" } }`. Starting with
  .NET 11, a repo can instead set `DOTNET_TEST_RUNNER` to `VSTest` or
  `Microsoft.Testing.Platform`; the SDK trims and lower-cases the value, and a
  recognised value overrides `global.json`. SDKs 10 and 8 ignore the variable.
  MTP mode rejects a positional solution, a positional project and a
  positional directory; the synopsis names `--solution`, `--project` and
  `--test-modules` instead (`dotnet/sdk` `TestCommandValidationTests.cs`,
  `release/10.0.4xx`).
- `resolveTestPlatform` reads `global.json` first to resolve the sdk.version
  major pin, then applies a recognised trimmed, case-insensitive
  `DOTNET_TEST_RUNNER` only when the resolved SDK is 11 or newer (the image
  default when no SDK is pinned). `Microsoft.Testing.Platform` selects `"mtp"`,
  `VSTest` selects `"vstest"`, and absent, empty, unrecognised or
  SDK-too-old values defer to `<workspaceRoot>/global.json`. `global.json` is
  read from the directory the SDK starts its lookup from — the repo for
  `comply`/fix, the scratch copy for read-only `verify`. An absent, unparseable
  or non-MTP document returns `"vstest"`, leaving the existing positional call
  byte-identical.
- `cli/defined` and `runtime/comply.sh` forward a non-empty
  `DOTNET_TEST_RUNNER` into the container, and the managed verify workflow
  forwards the repository variable of that name; otherwise the container never
  sees the caller's choice.
- MTP runs call `dotnet test --solution <workspace>` for `.sln`/`.slnx` and
  `--project <workspace>` for `.csproj`. A directory workspace under MTP fails
  before restore with a notice naming `TOOL_WORKSPACE` and
  `dotnet.workspaces`; no new `.defined.json` key was added.
- The MTP invocation is never positional, even though the SDK accepts some
  positional forms; the named options are what the synopsis and the SDK tests
  document, and the lake's MTP consumer on 10.0.404 (`magento-auto-auditing`)
  still passed with declared `.csproj` workspaces.
- `runtime/lib/test-review/dotnet-discovery.mts` reads the declared
  `coverage.dotnet.command`: a `--project`/`--solution` value (separate or
  `=`-attached) is the target, wins over a positional target, and stops at
  `--`.
- The option list in `dotnet-discovery.mts` stays minimal: only the two target
  options are special; the parser does not model MTP extension options.

## Inferred

- Repos choose their runner through `DOTNET_TEST_RUNNER` or `global.json`; no
  `.defined.json` change is needed.
- A repo with no `DOTNET_TEST_RUNNER` and no `global.json`, or a `global.json`
  containing only `sdk` (or any non-MTP runner), stays on the VSTest path, so
  the gate does not guess from project files.
- The same option-target rule will read a flag-first MTP coverage command
  (`dotnet test --coverage ... --solution App.slnx`) without a separate
  extension-flag list.

## Tested

- `runtime/steps/dotnet.test.mts`: MTP solution, MTP project, declared mixed
  solution/project workspaces in order, directory `TOOL_WORKSPACE` rejected
  before any `dotnet` call (noticing `DOTNET_TEST_RUNNER` vs `global.json` as
  the selector), `DOTNET_TEST_RUNNER` selecting MTP without `global.json`,
  `DOTNET_TEST_RUNNER=VSTest` overriding a MTP `global.json`, mixed-case and
  whitespace values, SDK 8/10 pins ignoring the env override while SDK 11
  honours it, unrecognised env values deferring to `global.json`, and VSTest
  fallback for absent/null/non-object/unparseable/other-runner `global.json`.
- `cli/defined.test.mts` and `runtime/comply-sh.test.mts`: both launchers
  forward a non-empty `DOTNET_TEST_RUNNER` into the engine and omit an empty
  one.
- `runtime/lib/test-review/dotnet-discovery.test.mts`: flag-first MTP command
  with a `--solution` target, `--solution=` attached form, `--project`,
  missing option value, shell-expanded option value, and an option after `--`.

## Open questions

- Should a `global.json` in an ancestor of the workspace root be followed, or
  is the working-root file the intended contract? (Current ceiling is the
  working-root file only.)
