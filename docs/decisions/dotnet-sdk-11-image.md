---
Area: decisions
Keywords: dotnet, dotnet sdk, net11, net10, gate image, apt pin, runtime image, tool pins
Summary: The gate image now installs .NET SDK 11.0.101 as the default alongside retained SDK 10.0.404, pinned and asserted with both SDKs/runtimes and a net11 fixture.
---

# Decision — .NET SDK 11 alongside .NET 10 in the gate image

## Facts

- On 2026-12-19 Microsoft's Debian 13 apt feed carried `dotnet-sdk-11.0` `11.0.101-1` and `dotnet-sdk-10.0` `10.0.404-1` for amd64 and arm64 (`packages.microsoft.com/debian/13/prod/dists/trixie/main/binary-*` `Packages.gz`); SDK 11 depends on the 11.0.1 runtime/targeting packs.
- `runtime/tool-versions.env` pins `DOTNET_SDK_VERSION="11.0.101"` and `DOTNET_SDK_10_VERSION="10.0.404"`, with revision `1` for each; `runtime/Containerfile` installs both exact packages and asserts `dotnet --version`, both `dotnet --list-sdks` lines (fixed-string matches) and both `Microsoft.NETCore.App` runtimes.
- Both SDKs share `/usr/share/dotnet`; SDK 11 depends only on the 11.x runtimes and targeting packs (apt package metadata), so retaining the SDK 10 package is what keeps net10 consumers runnable while SDK 11 becomes the default `dotnet`.
- `standards/Directory.Build.props` still targets `net10.0`. A project overrides it in its own `.csproj` (MSBuild last-write-wins), which the net11 fixture does.

## Inferred

- Existing net10 consumers can keep their pins and target framework because SDK 10's runtime and targeting packs stay in the image; the default SDK 11 can still build a net10 project.
- The image now exercises both a net10 and a net11 project through the same `dotnet` step. The net11 fixture is a packageless classlib, so `dotnet test` exits 0 without running a test assembly; package-heavy restore, test-host execution and coverage in a net11 repo follow the same SDK/runtime path but are not covered by that fixture.

## Tested

- `podman build -f runtime/Containerfile ...` succeeded with both SDK/runtime assertions; `dotnet --version` was `11.0.101`, `--list-sdks` carried 11.0.101 and 10.0.404, and `--list-runtimes` carried both major runtimes (2026-12-19).
- `node --test runtime/fixture.test.mts` passed against the rebuilt image, including the existing broken net10 fixture and the new clean net11 fixture (`dotnet` step pass); full `node --test` passed 2,998 tests and `./runtime/comply.sh --full` reported `compliant` (2026-12-19).
- `node --test runtime/containerfile.test.mts` proves `tool-versions.env` defines both SDK version and revision pins and the Containerfile installs and asserts them at those pins.

## Open questions

- When can the retained SDK 10 pin be dropped? Existing consumers still target net10, so it stays until the estate moves.
- Should the gate honour .NET 11's `DOTNET_TEST_RUNNER` environment override? The runner detection still reads `global.json` only; see [dotnet-test-runner-detection.md](./dotnet-test-runner-detection.md).
