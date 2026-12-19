---
Area: decisions
Keywords: dotnet, dotnet test, Microsoft.Testing.Platform, MTP, VSTest, global.json, xunit, test runner, discovery parity
Summary: The gate detects the .NET test CLI mode from global.json in the directory dotnet runs in and uses the named --solution or --project options under MTP, keeping the positional call for every existing VSTest consumer.
---

# Decision — detect the .NET test runner from `global.json`

## Facts

- `runtime/steps/dotnet.mts` runs `dotnet test` in the verification pass: one
  call per discovered or declared workspace (`runVerifyPhase`). Before this
  decision every call was positional (`dotnet test <workspace> --no-build
--no-restore`), which is the VSTest shape.
- Under .NET 10, a repo opts into the new MTP `dotnet test` mode with
  `global.json`:
  `{ "test": { "runner": "Microsoft.Testing.Platform" } }`. MTP mode rejects a
  positional solution, a positional project and a positional directory; the
  synopsis names `--solution`, `--project` and `--test-modules` instead
  (`dotnet/sdk` `TestCommandValidationTests.cs`, `release/10.0.4xx`).
- `resolveTestPlatform` reads only `<workspaceRoot>/global.json`, the directory
  the SDK starts its lookup from — the repo for `comply`/fix, the scratch copy
  for read-only `verify`. An absent, unparseable or non-MTP document returns
  `"vstest"`, leaving the existing positional call byte-identical.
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
  `--`. The gate image now pins .NET SDK 11.0.101 as the default alongside
  retained SDK 10.0.404 (`runtime/tool-versions.env`), but this detection still
  reads only `global.json`, so the .NET 11 `DOTNET_TEST_RUNNER` environment
  override is not read.
- The option list in `dotnet-discovery.mts` stays minimal: only the two target
  options are special; the parser does not model MTP extension options.

## Inferred

- Repos with no `global.json` cannot change behaviour from this decision, and
  repos that opt into MTP on .NET 10 need no `.defined.json` change beyond their
  own `global.json`.
- A repo with a `global.json` containing only `sdk` (or any non-MTP runner)
  stays on the VSTest path, so the gate does not guess from project files.
- The same option-target rule will read a flag-first MTP coverage command
  (`dotnet test --coverage ... --solution App.slnx`) without a separate
  extension-flag list.

## Tested

- `runtime/steps/dotnet.test.mts`: MTP solution, MTP project, declared mixed
  solution/project workspaces in order, directory `TOOL_WORKSPACE` rejected
  before any `dotnet` call, and VSTest fallback for absent/null/non-object/
  unparseable/other-runner `global.json`.
- `runtime/lib/test-review/dotnet-discovery.test.mts`: flag-first MTP command
  with a `--solution` target, `--solution=` attached form, `--project`,
  missing option value, shell-expanded option value, and an option after `--`.

## Open questions

- Should `DOTNET_TEST_RUNNER` be honoured now that the gate image defaults to .NET 11?
- Should a `global.json` in an ancestor of the workspace root be followed, or
  is the working-root file the intended contract? (Current ceiling is the
  working-root file only.)
