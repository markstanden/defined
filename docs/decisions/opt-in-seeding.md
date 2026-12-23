---
Area: decisions
Keywords: seeding, seed, opt-in, bootstrap, managed files, editorconfig, Directory.Build.props, agents block, gate workflow, workflow.disable, TargetFramework, net10.0, drift
Summary: Every gate-installed artefact is opt-in: `.defined.json` seed names it, and a named artefact is gate-owned (comply replaces it, verify gates its drift). Replaces inference and the seeded-vs-managed split; retires the workflow key.
---

# Decision — every installed artefact is opt-in

Claim sections follow [`standards/documentation.md`](../../standards/documentation.md).

## Facts

- Before this change `comply` inferred what to install: it seeded
  `.editorconfig` and `.gitattributes` only when absent, seeded
  `Directory.Build.props` when tracked .NET projects existed and
  `dotnet.disable` was not set, and always managed the gate workflow and the
  AGENTS.md block (`runtime/setup.mts`, pre-change `bootstrapFiles`).
- `.defined.json` now has a top-level `seed` allowlist of exact-case tokens:
  `editorconfig`, `gitattributes`, `dotnetProps`, `agentsBlock`, `workflow`.
  An absent key installs nothing; an empty array, a non-array, an unknown token
  and a mis-cased token are config errors; repeats are deduped in first-seen
  order (`runtime/lib/config.mts`).
- A named artefact is gate-owned. An absent file is installed, an identical one
  is left alone, and a differing one is overwritten and reported `updated` by
  `installManagedFiles`; `comply` names each restored file on stderr so the
  overwrite is never silent, and `verify` reports the copy `absent` or `drift`
  (`runtime/lib/managed-files.mts`, `runtime/setup.mts`). There is no second
  install mode.
- An un-opted file on disk is never read, written or reported. With no `seed`
  key, `comply` creates `.defined.json` and nothing else, and `verify` reports
  `bootstrap: pass` on an otherwise empty checkout.
- An existing consumer carries no `seed` key, so after an image update its
  on-disk artefacts are neither updated nor checked while `verify` stays green.
  The README's "Upgrading an adopted repo" note tells it to add the set it
  already carries, naming only what it wants gate-owned.
- The retired `workflow` key fails the config parse with a message naming both
  fixes: `.defined.json: "workflow" is retired — remove the key to install
  nothing, or add "workflow" to "seed" to install the gate workflow`. On
  `comply`/`verify` that parse error is an unhandled
  rejection (pre-existing for every config error); `scan` reports it through
  the JSON contract.
- `dotnet.disable` still switches the `dotnet`/`dotnet-coverage` steps off, but
  no longer affects file ownership: `seed: ["dotnetProps"]` installs the props
  even beside `dotnet.disable`.
- The house `standards/Directory.Build.props` now sets
  `TargetFramework=net10.0`. MSBuild properties are last-write-wins, so a
  project overrides it down or up in its `.csproj` or in a repo-owned
  `Directory.Build.targets`. A multi-targeting project (`TargetFrameworks`)
  must also set `<TargetFramework></TargetFramework>`, or it builds for
  `net10.0` only. With no framework anywhere the SDK stops at
  `error NETSDK1013: The TargetFramework value '' was not recognized`.
- The old seeded-drift heuristic reported a notice for this repo's own
  `Directory.Build.props` although `diff` showed only XML comment text
  differed: `withoutCosmetics` skipped lines that _start_ with `<!--`, so a
  multi-line comment's continuation lines counted as settings. The heuristic is
  deleted; only `configDrift` remains (`runtime/core/ownership-drift.mts`).
- The broken fixture now ships `"seed": ["editorconfig", "dotnetProps"]` and
  its class library declares no `TargetFramework`, so the opt-in house props is
  what makes it build (`runtime/lib/fixture.mts`). Its e2e check-only pass
  errors `NETSDK1013` before `comply` installs the props.

## Inferred

- An allowlist is the right shape because it mirrors `scope.include`: a
  non-empty array of exact strings, deduped, unknown entries rejected. One
  vocabulary answers "what does the gate own here", and an absent key reads as
  "nothing".
- Opted in means replaced, not merged. A merge or marked-block variant would
  let a repo weaken the floor after an injected section with no drift for the
  gate to see; a verbatim replace keeps the floor exact and the delta lives in
  a file the repo owns (`Directory.Build.targets`).
- The retired key fails loudly rather than warning: a silently ignored
  `workflow` key reads as "opted in" to an operator who expected the workflow
  installed. No local consumer carried the key.
- The upgrade is a documented, one-time edit, not a migration shim: a missing
  key cannot be distinguished from a deliberate opt-out, and inferring "this
  repo meant the old defaults" would reintroduce the implicit ownership this
  decision removes.
- A restored file is reported on stderr rather than in the result JSON: the
  report contract's `errors` are findings and `notices` are weakened floors,
  while an overwritten gate copy is a repair. One stderr line keeps the single
  JSON result line intact and matches the earlier disabled-workflow advisory.
- Deleting the seeded-drift heuristic follows from the contract: an opted-in
  file's only permitted state is the gate's copy, which the bootstrap check
  already gates. Cosmetic-sensitive notices were noise, and the file-format
  parser an accurate version would need is not worth its maintenance.
- The `gitattributes` opt-in renormalises line endings at the next `git add`
  (`* text=auto eol=lf`); check `git ls-files --eol` before opting in.

## Tested

- `node --test runtime/lib/config.test.mts` — 68 pass, 0 fail, covering every
  `seed` token, dedupe, empty/non-array/unknown/mis-cased rejection, the
  `dotnet.disable` pairing and the retired key.
- `node --test runtime/lib/managed-files.test.mts` — 10 pass, 0 fail: a
  differing file is overwritten and reported `updated`, and the pass continues.
- `node --test runtime/setup.test.mts runtime/core/report.test.mts
  runtime/lib/explain.test.mts` — 68 pass, 0 fail: installs nothing without
  `seed`, installs exactly what each token names, replaces a differing opted-in
  file and names it on the advisory sink (quiet on install/unchanged), leaves
  un-opted files untouched, and checks nothing when nothing is opted in.
- `node --test runtime/core/ownership-drift.test.mts` — 8 pass, 0 fail, all
  through `configDrift` with no filesystem.
- `node --test runtime/fixture.test.mts` — 7 pass, 0 fail, 0 skipped against the
  real container: the opted-in fixture keeps every verdict, including the
  CS1591 floor after `comply` and the 4-space prettier repair.

## Open questions

- After this change `verify` passes on an unadopted repo, which was `scan`'s
  documented reason to exist. `scan` still differs (`bootstrap: "skip"`,
  `--files`); whether the verb still earns its keep is a product question.
- On `comply`/`verify` a config-parse error is an unhandled rejection: stack
  trace on stderr, empty stdout, exit 1. Only `scan` reports it through the
  JSON contract. Pre-existing for every config error; the retired key inherits
  it.
- The gate does not typecheck. A `typecheck` node check would close the gap
  where a leftover `config.workflow?.disable` passes every test and the gate;
  deferred.
