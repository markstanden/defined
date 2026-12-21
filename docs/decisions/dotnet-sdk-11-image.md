---
Area: decisions
Keywords: dotnet, dotnet sdk, net11, net10, net8, gate image, apt pin, tarball pin, runtime image, tool pins, langversion
Summary: The gate image installs .NET SDK 11.0.101 as the default alongside SDK 10.0.404 (apt) and SDK 8.0.319 (official tarball), keeps every SDK/runtime asserted, and lets each repo choose its target framework and language version.
---

# Decision — .NET SDK 11 alongside .NET 10 and .NET 8 in the gate image

## Facts

- The gate supports .NET 8, 10 and 11 concurrently. On 2026-12-19 Microsoft's Debian 13 apt feed carried `dotnet-sdk-11.0` `11.0.101-1` and `dotnet-sdk-10.0` `10.0.404-1` for amd64 and arm64; on 2026-12-21 the same feed carried `dotnet-sdk-8.0` `8.0.319-1` for amd64 only, with no arm64 8.0 package.
- `runtime/tool-versions.env` pins `DOTNET_SDK_VERSION="11.0.101"`, `DOTNET_SDK_10_VERSION="10.0.404"` with Debian revision `1`, and `DOTNET_SDK_8_VERSION="8.0.319"` with per-architecture sha256 pins for the official `builds.dotnet.microsoft.com` SDK tarballs. `runtime/Containerfile` installs the 10/11 apt packages, downloads and verifies the 8 tarball, extracts it into `/usr/share/dotnet` without its top-level `dotnet` muxer, and asserts `dotnet --version`, all three `dotnet --list-sdks` lines and all three `Microsoft.NETCore.App` runtimes.
- All SDKs share `/usr/share/dotnet`; SDK 11 remains the default `dotnet` and repositories choose their target framework (`net8.0`, `net10.0`, `net11.0`).
- `standards/Directory.Build.props` targets `net10.0` by default and no longer pins `<LangVersion>latest</LangVersion>`. A project overrides the target in its `.csproj` (MSBuild last-write-wins), and a repo wanting an explicit language version sets it in its own `Directory.Build.targets`. Leaving the language version to the target framework's default prevents the SDK 11 formatter from emitting C# 15 syntax that an SDK 10 host or CI rejects.

## Inferred

- Existing net8, net10 and net11 consumers keep their pins and target framework because every SDK's runtime and targeting packs stay in the image; the default SDK 11 can still build net8 and net10 projects when no newer syntax is forced.
- The image exercises clean net8, net10 and net11 projects through the same `dotnet` step. These fixtures are packageless classlibs, so `dotnet test` exits 0 without running a test assembly; package-heavy restore, test-host execution and coverage follow the same SDK/runtime path but are not covered by those fixtures.

## Tested

- `node --test runtime/containerfile.test.mts` proves `tool-versions.env` pins all three SDK versions (plus Debian revisions for 10/11 and sha256 pins for the SDK 8 tarball), and the Containerfile installs, verifies, extracts and asserts them; the SDK 8 arch case and its unsupported-arch branch are read inside the SDK 8 block alone — its markers are asserted, so a missing marker fails the test loudly — and a string from the earlier tool-install arch case cannot satisfy them.
- `node --test runtime/fixture.test.mts` runs net8, net10 and net11 fixture projects through the rebuilt gate image and asserts the `dotnet` step passes.
- `node --test runtime/setup.test.mts` proves the seeded `Directory.Build.props` has no `<LangVersion>` pin.

## Open questions

- When can an SDK pin be dropped? Keep all three (.NET 8, 10, 11) while the estate needs them; revisit only when the estate moves off a framework.
