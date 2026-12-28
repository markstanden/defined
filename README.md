[![Quality gate](https://sonarcloud.io/api/project_badges/quality_gate?project=markstanden_defined)](https://sonarcloud.io/summary/new_code?id=markstanden_defined)

# defined

**defined** — a portable, drop-in quality gate. A single container image
(`runtime/`) that detects any project's stack and runs the right checks,
backed by shared building blocks (`lib/`) and house standards (`standards/`).

## The gate: one command owns local verification

Install the `defined` launcher, then run it from a project root:

```bash
bash cli/install.sh        # one-time install into ~/.local/bin

defined comply             # bootstrap (installs only what .defined.json seed names) → repair → verify
```

`cli/install.sh` resolves the revision to install (the current checkout when run
from a clone, otherwise the latest published `main`), downloads the launcher,
verifies it against a checksum embedded in the installer, and installs it
atomically. It is idempotent — re-running with the same revision is a no-op —
and `--rev <sha>` installs a specific revision.

The launcher also has a lifecycle surface:

```bash
defined version                  # launcher, pin, image, engine and drift
defined update [<sha>|latest]    # move the pin, launcher and image together
defined prune [--dry-run]        # remove cache volumes whose path or pin is gone
defined --version                # terse one-liner: defined <rev>
```

`defined version` is read-only and never fails on drift — it reports it — and
degrades to "unknown" for anything it cannot resolve offline (`DEFINED_OFFLINE=1`).
`defined update` resolves `latest` to a concrete SHA (never a mutable tag),
writes the pin into `.defined.json` as a working-tree change for you to commit,
reinstalls the launcher at that revision, then pulls the exact image. After the
pull it removes the volumes keyed to the pin it replaced (the repo's dependency
and content caches) and sweeps labelled volumes whose repo path or pin is gone;
the image and the machine-global npm/nuget stores are shared across pins and
are never touched. When the image carries one, `update` also prints the newest
20 one-line commit summaries baked into it as `RECENT_CHANGES.txt`, offline
from the image already pulled. `defined prune` runs the same liveness rule on
demand over the whole estate, including unlabelled volumes (override the
scanned roots with `DEFINED_ESTATE_ROOTS`; the scan stops nine levels down and
does not follow a symlinked directory, so name the real root of a checkout
reached that way);
`--dry-run` lists without removing. `defined update` refuses to run in the
defined source repo itself.

In the defined source repo itself, `comply` and `verify` never use the published
image: the image is built _from_ this code, so gating against it would test the
last release rather than the change in hand. Both verbs delegate to
`runtime/comply.sh`, which builds an image from the working tree and mounts
`runtime/`, `lib/` and `standards/` over the baked copies — `verify` runs its
read-only `--check-only` pass. A one-line note on stderr says so, keeping stdout
to the gate's single JSON result line (see **Output** below).

**Always use `comply` for the full local and agent verdict.** It installs the
artefacts `.defined.json` names, repairs safe findings, then re-verifies — one
command, exit 0 only when the checkout is green. `verify` exists solely for the
pipeline: it is the full read-only check the installed `defined--verify.yml`
runs in CI (never writes), and is not the command for a developer to reach for.

**Run `comply` alone — never chain `defined comply && defined scan` (or
`&& defined verify`).** `comply` already ends with the same no-fix verification
pass that `verify` runs and a superset of `scan`'s static tier, so the second
read-only verb repeats checks and doubles the CPU time for no new signal. Use
`scan --files` as the fast inner loop on the files you changed, `scan` to try
the static tier on a repo you are not adopting, and `verify` only in CI —
_instead of_ `comply`, never after it. `defined explain comply` (or `verify`,
`scan`) serves the same run-mode guidance offline.

### Fast inner loop and try-out: `defined scan`

`scan` runs the **static tier** only: the checks that need only file bytes and
the image's tools — `node`, `eslint`, `purity`, `architecture`,
`test-hygiene`, `shell`, `yaml`, `workflow`, the `tofu` format check and the
workflow-filename grammar. It restores dependencies only for a config-triggered
repo root when a consumer Prettier or ESLint config needs them, honouring a
declared root package's install policy and never the packages a consumer
command declares. It never creates `.editorconfig`,
`.gitattributes`, `Directory.Build.props`, `tsconfig.json`, the gate workflow,
an AGENTS block or a `.defined.json`, and it never writes to the checkout.

The static tier skips dynamic work: `node-checks`, `node-coverage`,
`typecheck`, the dotnet family (`dotnet`, `dotnet-coverage`), a consumer
`naming.command`, and `tofu init`/`validate`. Those report `skip` in the
results map under one `selection` notice that names every skipped step and says
`scan` never repairs — coverage floors, typecheck and test execution need
`comply` for the full verdict. A green scan stays `compliant`; there is
no distinct status. Use `verify` for the full read-only verdict and `comply`
for the full local gate. After opt-in seeding `verify` also passes on an
unadopted repo; `scan` still differs by running only the static tier and
accepting `--files`. Use it to try the gate on a repo you have not adopted —
or one you do not own.

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/markstanden/defined/main/cli/scan.sh)
bash <(curl -fsSL https://raw.githubusercontent.com/markstanden/defined/main/cli/scan.sh) --full --timings
```

`cli/scan.sh` downloads `cli/defined` from the published `main` branch,
verifies it against a checksum, and caches it under
`${XDG_CACHE_HOME:-~/.cache}/defined/launcher-<hash>` keyed by launcher
content, so a repeat run downloads nothing; `--refresh` forces a fresh fetch.
Nothing is installed and nothing is added to `PATH`; `--min`/`--full`/
`--timings` pass straight through to the verb.

A `.defined.json` is honoured when present — including a **gitignored** one:
config is read from the mounted repo, never from the git scope, so a
consumer-repo config can stay uncommitted. Put `.defined.json` in
`.git/info/exclude` and `scan` honours its static-tier settings (scope, ESLint
tuning, purity rules) locally. Three caveats: CI never sees an
ignored config (a fresh clone has no file), so a `scope.include` kept out of
the commit narrows local runs only and `scan` says so in its `notices`;
declared commands run against a copy of the git scope, so gitignored fixtures
or `.env` files are absent there — the same rule `verify` follows; and a
repo-owned `.prettierignore` must itself be in the git scope to travel, so a
gitignored one has no effect on `scan`.

Consumer commands are never guessed and never taken from argv: `node.checks`,
`coverage.*.command` and `naming.command` run only when `.defined.json`
declares them, and `scan`'s static tier never runs them (it names them in its
selection notice). With no config those steps report `skip`; `verify` and
`comply` run declared commands, while `scan` runs the gate's own static checks
only.

`scan` accepts `--files <paths…>` to narrow the static content checks to the
named files and directories, for a focused pass over what you just changed:

```bash
defined scan --files src/order.ts tests/order.test.ts
defined scan --files lib/adapters
```

The named files replace `scope.include` for that run and are handed to the
eight static content steps (`node`, `eslint`, `purity`, `architecture`,
`test-hygiene`, `shell`, `yaml`, `tofu`); they report the same static rule set
as `verify`, so a narrowed pass checks fewer files without paying for the
dynamic steps. A named directory selects every git-scope file beneath it,
recursively — test files included, ignored files excluded. `tofu`
format-checks the named `.tf` files only — `scan` never runs `tflint`, `init`
or `validate`, even when `.tf` files are named. The static repo-wide steps
still judge the whole repository: `naming`'s workflow-filename grammar and
`workflow` (actionlint, zizmor, gitleaks). The report carries one `selection`
notice naming the skipped dynamic steps and, on a `--files` run, the narrowed
steps and repo-wide checks, because the exit code keeps its whole-repository
meaning: a narrowed run can still fail, or pass, on files you did not name. A
named file must be in the git scope (tracked, or untracked and not ignored),
and a named directory must contain at least one such file; otherwise it is a
usage error, so a typo or an ignored path never silently narrows the run.

`scan` needs an image that knows the verb: an unpinned repo rides `latest`
(always current), while a repo pinned to an older gate image reports that
image's usage error until `defined update`.

## `defined audit`: gate-circumvention findings

`defined audit [--diff [--base <ref>]] [--files <paths…>] [--min|--full]` is a
read-only report, not a gate: it lists gate-circumvention evidence in one
compact JSON line and never changes the verdict or the checkout. It audits
repo config (`.defined.json` and `sonar-project.properties`) in every mode,
plus suppression and skip/focus markers in source files:

```bash
defined audit                      # whole git inventory
defined audit --diff               # every file changed since the merge base
defined audit --diff --base main   # explicit base ref
defined audit --files src/order.ts # exact files or directories
defined audit --full               # add scope and declarations blocks
```

The default scope is the whole git scope (`trackedFiles`). `--files` narrows
the source scan to named files/directories (directories expand recursively; a
path outside the git scope is a usage error). `--diff` scans every changed
file whole, including untracked files, from the merge base of the base ref;
the base resolves from `--base`, else `DEFINED_BASE_REF`, else `origin/HEAD`.
`--diff` and `--files` conflict; `--base` without `--diff` is a usage error,
and `--timings` is not accepted.

The JSON contract matches the result verbs: `{"status":"audited"}` plus
`findings` when any exist, each finding carrying its canon `audit/*` rule id
and a `defined explain <rule>` hint; `--full` adds the `scope` (`mode`,
`files`, plus `base`, `mergeBase`, `head` in `--diff` mode) and `declarations`
(resolved purity lists) blocks. The
verb exits 0 whenever the report rendered (findings or not), 1 on a runtime
failure (git/fs probe) and 2 on a usage error. It holds no lock, writes no
ratchet, cache or run record, and runs with the repo mounted read-only and no
network, like `explain`. The rule contract is
[`standards/audit.md`](standards/audit.md), the remedies are catalogued in
[`docs/defined/audit.md`](docs/defined/audit.md), and
`defined explain audit` serves the run-modes guide.

## Output: one JSON result line

Every result verb prints exactly one compact JSON object (plus a newline) to
stdout, and exits non-zero unless it reports `"status":"compliant"`. The default is concise —
`status` plus any `errors` — so a passing run is one short line:

```json
{ "status": "compliant" }
```

Add `--full` for the per-check `results` map, worth one contextual run to see
the plan and noise on every run after that:

```json
{
    "status": "compliant",
    "results": {
        "bootstrap": "pass",
        "prettier": "pass",
        "eslint": "skip",
        "tests": "skip"
    }
}
```

- **`status`** — `compliant` or `not_compliant`; always present, and always
  agrees with the exit code.
- **`errors`** — actionable diagnostics for failing checks and bootstrap drift
  (`check`, `kind`, `message`, and `file`/`line`/`column`/`rule`/`source`/`hint`
  where known; `rule` is the tool's id and `hint` is the matching
  `defined explain <rule>` pointer when that id is a known term; `source` is the
  finding's code line, clamped for display).
  Present whenever there is at least one; omitted on success, in both modes.
- **`notices`** — advisory, present only when found; it never affects `status`
  or the exit code. Each entry is
  `{ "kind": "config" | "selection" | "migration", "message", "file"? }`:
  `config` means a
  `.defined.json` override weakens the house floor (an `eslint`/`dotnet`
  `disable` switch, a coverage line minimum below the house default of 80, or a
  `scope.include` that narrows what the content checks judge) or a working
  `.defined.json` entry the base-commit ratchet ignored until pushed (pointing
  at committing/pushing it or setting `DEFINED_BASE_REF=HEAD`; a removed node
  check gets its own notice), `migration`
  means a `legacyCodebase` migration still grandfathers findings and names the
  count per file and the deadline, and `selection`
  means `scan` skipped its dynamic steps (naming them and pointing at `comply`
  for the full verdict), and on a `--files` run also names the narrowed steps
  and the static steps that still judge the whole repository. Opted-in
  artefact drift is not a notice — that stays a bootstrap failure. `scan` has
  no bootstrap check, so it emits no bootstrap errors, but it does report
  `config` notices: a narrowed scope must be visible on the verb a consumer
  repo actually runs.
- **`results`** — every check in the run plan, including skipped ones, keyed by
  stable id (`pass`, `fail`, `skip`, `error`, `blocked`). Present with `--full`
  only. On `scan`, `bootstrap` is `skip` and the dynamic steps (`node-checks`,
  `node-coverage`, `typecheck`, `dotnet`, `dotnet-coverage`) are `skip`.

When another `comply` already holds this checkout, a run does not wait. It
prints a third status — `busy` — carrying the running invocation's identity and
the git-scope files edited after that run started, and exits non-zero:

```json
{
    "status": "busy",
    "lock": {
        "pid": 42,
        "startedAt": "…",
        "checkout": "/repo",
        "command": "comply"
    },
    "newerThanRun": ["src/a.ts"]
}
```

An empty `newerThanRun` means the running gate is judging your current code, so
wait for it; a non-empty list means your edits are not in that run, so cancel it
and rerun. `verify` and `scan` are read-only and never contend.

```bash
defined comply          # concise: status (+ errors when present)  [default]
defined comply --full   # adds the per-check results map
defined comply --timings  # adds monotonic phase/step durations on stderr
```

The two presentations describe the identical run — same checks, same
diagnostics, same advisory notices, same exit code — so the flag changes
presentation only, never scope. Parsers should treat a missing `errors` (or
`notices`) key as empty (`jq -r '.errors // []'`).

`defined prune` follows the same one-object contract:
`{"status":"compliant","removed":N}` with any refused names under `failed`,
or `{"status":"compliant","wouldRemove":[…]}` under `--dry-run`. A refused
removal is reported, not fatal: prune exits 0. If the engine cannot return
volume labels, prune joins those volumes by the estate scan instead.

### Opt-in timings

`--timings` is independent of the presentation flags and writes one line per
completed phase and step to **stderr**, so the stdout contract is untouched:

```bash
defined comply --timings 2>timings.log
```

```
defined: identity sha=33e5a288f5647bd6d96b4ddf5695593bc0c7bad1 host=stormtrooper dirty=no
defined: formatters node=prettier dotnet=dotnet-format
defined: timing ratchet 60ms
defined: timing inventory 40ms
defined: timing setup 412ms
defined: timing fix/node 8110ms
defined: timing formatter/fix/prettier 312ms
defined: timing fix pass 9120ms
defined: cache node hit=41 miss=3
defined: cache eslint hit=41 miss=3
defined: timing no-fix/node 4600ms
defined: timing formatter/no-fix/dotnet-format 3800ms
defined: timing no-fix pass 4900ms
defined: timing comply total 14630ms
```

The channel grammar (`parseTimingLines`, exported from `runtime/lib/timings.mts`):

- `defined: identity sha=<sha> host=<host> [dirty=<yes|no>]` — `<sha>` is the
  tested HEAD commit SHA (or `unknown` when it cannot resolve); `<host>` is the
  host machine name the launcher forwards (never the container's own hostname,
  and `unknown` when it is absent); `dirty` records whether the working tree
  had uncommitted changes at run time and is omitted when git status could not
  resolve or on older records.
- `defined: formatters node=<id> dotnet=<id>` — the resolved gate-owned
  formatter ids for the run (`prettier` or `oxfmt` for node, `dotnet-format`
  for dotnet), emitted once per timed run beside the identity line and omitted
  on older records.
- `defined: timing <label> <ms>ms` — `<label>` is a gate-owned phase/step name
  and may contain spaces and slashes; `<ms>` is a non-negative integer. A
  formatter process is recorded as `formatter/<fix|no-fix>/<id>`, one line per
  formatter per pass (repeated invocations summed), and is not counted as a
  no-fix step.
- `defined: cache <step> hit=<n> miss=<m>` — `<step>` is a gate-owned step id;
  `<n>` and `<m>` are non-negative integers.

Lines matching none of the grammar are ignored by the parser. Durations use a
monotonic clock, so cold and warm runs compare consistently. Labels are
gate-owned step and phase names only — never command text or environment — so
no command credential can reach the log. The identity line carries only the
tested commit SHA, host machine name and working-tree dirty state; the launcher passes the host because a
container's own hostname is its container ID. The numbers are indicative, not a
benchmark contract: image pull, a cold named-volume cache and a busy host all
land in them. The cache `hit`/`miss` lines are the content-cache metrics
described below.

A timed result verb (`comply`, `verify` or `scan` with `--timings`) also writes
its `defined:` channel lines followed by its stdout verdict line to
`run-<verb>.log` in the gate's own cache directory (`DEFINED_CACHE_DIR`), so
`defined reflect` can report the newest measured run. Without `--timings` no
record is written and an existing one is left alone; a busy or failed-preparation
run writes nothing; a failed record write prints one stderr notice and never
changes the run's verdict or exit code.

### Content caches

Repeated iterations over a large checkout mostly reconsider files that did not
change. The `node` (Oxfmt or Prettier) and `eslint` steps key each file's
verdict by its content hash plus a gate identity; each formatter has its own
manifest and identity, and both hash the two house formatter config shas
(`prettier.config.mjs` and `prettierignore`). For Prettier the identity adds
the effective config, ignore/`.editorconfig` policy, and the `.defined.json`
overrides the config reads. For Oxfmt it adds the pinned tool, the ignore
policy (including tracked `.gitignore` files), tracked `.editorconfig` files,
and discovered `.oxfmtrc.json(c)` / `oxfmt.config.ts(mts)` config files (a
TypeScript config with a relative import bypasses the cache). Reuse re-runs only
changed or new files; a run where nothing changed spawns neither tool. A
consumer Prettier config is
cached from its own bytes plus the root `package.json` and lockfiles; a config
with a relative import bypasses the cache. A seeded ESLint config is cached from
the seeded gate-owned files, root `package.json` and lockfiles, and the
`.defined.json` overrides; a relative import outside the seeded files bypasses
it. A repo-owned ESLint config still bypasses the cache. The repair (`comply`)
pass reads the same cache and runs only over files without a cached clean
verdict: the formatter never writes the cache, while the ESLint repair records
its post-fix per-file verdict under the post-fix content hash so verification
reuses it instead of linting the same files again. The `purity` step has the
same per-file cache, keyed
by the tool pin, its config and rule module, the resolved policy JSON and the
hash of the gated JS/TS inventory. Migration base-tree verdicts are cached under
the base commit, tool pin, rule code and policy.

The cache lives outside the checkout, on a named volume keyed by pin + repo
(`defined-cache-<pin>-<repo>` → `/home/node/.cache/defined`), so read-only
`verify` can use it without writing to the repo; override the location with
`DEFINED_CACHE_DIR`. It is a pure optimisation: a verdict is always rebuilt from
per-file facts, any cache read or write failure degrades to a miss, and the
manifest is pruned to the live git inventory on flush, so a narrowed run keeps
untouched files' verdicts while deleted files drop out. Hit/miss counts print
under `--timings` (above); the merged report is identical whether or not the
cache is warm. Ceiling: house v1 rules are file-local, which is what makes
per-file reuse sound — a future rule that lints one file in the context of
others would need the unit (or the identity) widened. Node's module compile
cache is disabled in the image (`NODE_DISABLE_COMPILE_CACHE=1`); the volume
also holds OpenTofu's provider plugin cache (`tofu-plugins`, set as
`TF_PLUGIN_CACHE_DIR` for `tofu` commands).

### Dependency caches

Dependency restores write to two machine-global named volumes, `defined-npm`
and `defined-nuget`. npm's cache and NuGet's global package folder are
concurrency-safe, content-addressed stores, so every checkout and worktree on
the machine shares one warm store and a pin bump re-downloads nothing. The
`node`/`eslint` and content-cache volumes remain keyed by pin + repo,
because a dependency tree must match the gate image's ABI. The launcher labels
those at creation (`defined.repo.path`), and `defined prune`
removes any whose repo path or pin is gone; a versionless checkout (the source
repo) keeps every pin-keyed volume.

Both passes reuse a warm tree whose manifest, lockfile and installed metadata
are current, so a repeated `comply` no longer reinstalls dependencies in place.
The default npm restore is `npm ci --no-audit --no-fund`: no audit request to
the registry and no funding banner. A cold read-only `verify` or `scan` copies
its scratch install into the empty pin-keyed dependency volume when it is
writable, so later read-only runs copy instead of installing (root packages
only; a nested package keeps its tree in the scratch copy). Only an
auto-detected npm or pnpm lockfile install is warmed, and a failed copy is
cleaned up rather than left as a partial tree. The volume is the gate's own
cache, never the checkout.

Nothing is migrated from the per-repo caches, so each checkout's first restore
on a launcher carrying the global stores is cold. An online host needs no
action. A host that can only run `DEFINED_OFFLINE=1` cannot fetch into an empty
store, so once per checkout run `DEFINED_NETWORK=host defined comply`; host
networking lets the repo's own tests reach whatever the host can, so keep it to
that warm-up run.

### Concurrency and cancellation

Repair (`comply`'s fix pass) is strictly sequential. Verification (the no-fix
pass) runs independent steps together, bounded by `DEFINED_CONCURRENCY` (default
4); a step waits for its prerequisites, and steps that run consumer code take a
shared lock so their outputs are never written concurrently. The result is
assembled in step order whatever the completion order, and `blocked` means a
prerequisite did not pass. A cancellation (Ctrl-C or `SIGTERM`) stops pending
steps and kills running children; the gate still prints its JSON result and
exits non-zero.

```bash
DEFINED_CONCURRENCY=8 defined comply   # widen the verification bound
```

The launcher is a bash script needing git + podman/docker (plus the standard
coreutils any bash environment has); it prefers podman, mounts the repo
read-write for `comply` and read-only for `verify`, and runs the exact image
pinned in the repo's `.defined.json` — so local green = merge green: the
installed CI workflow reads that same pin and no gate version is duplicated
anywhere (decision #36).

Set `DEFINED_ENGINE` to force an engine, `DEFINED_OFFLINE=1` to run the
container with no network (`--network=none`), and `DEFINED_NETWORK=<mode>` to
set another mode explicitly (`--network=<mode>`; `host` needs no `tun`). The
gate's checks need no network, and offline mode avoids podman's pasta backend,
which fails on hosts without the `tun` kernel module; dependency restore then
uses the named volumes' cache, so the image must already be present locally.
The read-only `explain`, `reflect` and `audit` verbs default to `--network=none`
(they never restore dependencies); `DEFINED_NETWORK` overrides that default for
any verb. On an engine failure containing a pasta or `/dev/net/tun` error the
launcher keeps the engine's output and appends a hint naming
`DEFINED_NETWORK=host` and `DEFINED_OFFLINE=1`; it never retries automatically.
The two settings may not disagree: the only mode that combines with offline is
`none`.

The gate detects the stack (steps are named in the order `naming → node-deps →
node → eslint → purity → architecture → node-checks → typecheck →
node-coverage → dotnet → dotnet-coverage → shell → smoke → yaml → workflow →
tofu`; in the no-fix pass
independent steps may run concurrently), skips cleanly when an ecosystem is
absent, and fails loudly when a pinned tool is missing. `verify` and `scan`
never write to the repo, so their write-capable steps — `node-deps`, `node`,
`eslint`, `node-checks`, `typecheck`, `node-coverage`, the `dotnet` family and
`tofu` — work in a scratch copy of the git scope under the container's `/tmp`
(a read-only mount cannot host `node_modules/`, `obj/`/`bin/` or
`.terraform/`), and the repo checkout is never touched. A read-only `verify`
lends children running in the scratch the checkout's git context
(`GIT_DIR=<checkout>/.git`, `GIT_WORK_TREE=<scratch>`, `GIT_OPTIONAL_LOCKS=0`)
after a probe confirms `git ls-files` works there, so `git ls-files`,
`git status` and `git rev-parse HEAD` read the checkout's history; writes to
`.git` fail on the read-only mount. The lent variables are inherited by every
descendant and `GIT_DIR` wins over repository discovery, so a test that creates
its own fixture repository must run its git commands with `GIT_DIR`,
`GIT_WORK_TREE` and `GIT_OPTIONAL_LOCKS` removed from the child environment
(`fixtureGitEnv` in `lib/proc.mts`; the gate's own fixture helpers do this) —
placing the fixture under the system temp directory alone is not enough. A
cold read-only run
may still warm the gate's own dependency volume from that scratch install (see
above), never the checkout. `comply` is write-capable, so its no-fix
verification pass runs in the repo too: coverage reports, dependency reuse and
the build output (`obj/`) stay in the checkout, the scratch copy and dependency
copy are skipped, and any build output the consumer does not gitignore enters
the git scope on the next run. The `tofu` family is the exception: `tofu init`,
the `tflint` check and `validate` always run in a scratch copy in both modes,
while `tofu fmt` and repair's `tflint --fix` write to the repo under `comply` —
so a tracked `.terraform.lock.hcl` is never rewritten by the gate in any mode
(run `tofu init` yourself to update it). The coverage report lands at `coverage/lcov.info`, where a scanner such as
SonarQube reads it. The house
ESLint run passes `--concurrency auto` and shellcheck runs in bounded parallel
chunks merged in file-list order; repo-owned and seeded ESLint configs do not
get the flag, because they run the consumer's own ESLint version. Tool
versions are pinned in
[`runtime/tool-versions.env`](runtime/tool-versions.env) — a pin change rebuilds
the image.

**Scope is git's.** Every step judges the repo's git content — tracked plus
untracked-but-not-ignored files (`git ls-files -co --exclude-standard`).
Gitignored paths are never analysed, locally or in CI, so local and CI agree by
construction; committed content is always gated. Tools that would otherwise walk
the filesystem (`oxfmt`, `prettier`, `gitleaks`) are pointed at the tracked list instead.

## Guidance without the network: `defined explain`

```bash
defined explain shell       # a step id from the run plan
defined explain SC2086      # a rule id from an error's `rule` field
defined explain complexity
defined explain house/cognitive-complexity
defined explain property-testing   # a house guide
defined explain property-testing-typescript   # the TypeScript shape
defined explain property-testing-conventions   # the shared PT1–PT17 rule set
defined explain node-testing   # a testing guide
defined explain mutation-friendly   # mutation-friendly code and test rules
defined explain legacyCodebase   # the staged-migration contract
defined explain audit   # the audit verb guide
defined explain formatter   # the node formatter choice (Oxfmt, or Prettier by config)
```

`explain` answers "what does this check mean?" from the house guidance **inside
the pinned image** — no network, no repo writes — so the answer always matches
the revision actually gating you (upstream `main` may be newer). It takes one
topic, a **step id** (`naming`, `eslint`, `purity`, `yaml`, … the ids in
`results`), a **rule id** (shellcheck `SC…`, a yamllint rule name, an eslint
rule such as `complexity` / `house/cognitive-complexity` / `regexp/*` /
`jsdoc/*`, or a purity rule such as
`defined/pure-module` / `defined/cqs-query`), or a **house guide**
(`property-testing`, `property-testing-typescript`,
`property-testing-conventions`, `node-testing`, `unit-testing`, `property`,
`testing`, `mutation-friendly`, `legacyCodebase`, `formatter`), and
prints one compact JSON object:

```json
{
    "topic": "complexity",
    "kind": "rule",
    "owner": { "side": "house", "detail": "standards/eslint.config.mjs" },
    "doc": "standards/node-eslint.md",
    "guidance": "# House ESLint\n…"
}
```

`owner` says whether the effective configuration is **house** or **consumer**
(overridden in this repo), so you can tell the gate's default from your own
tailoring. `kind` is `step`, `rule` or `guide`. `doc`/`guidance` carry the
governing house document verbatim; a step with no house document carries a
one-line `notice` instead. An unknown topic is
a concise error on stderr and exit 2, so a successful `explain` is always
parseable. The gate's own launcher mounts the repo read-only for this verb and
defaults it to no container network.

## Reflection report: `defined reflect`

`defined reflect --effort <name> [--base <ref>]` renders the reflection report,
read-only and offline:

```bash
defined reflect --effort timings-identity --base main > /tmp/reflect.md
```

stdout carries the Markdown document, opening with a `## Reflection metadata`
fenced JSON block (schema `1`) for machine parsing and rollups alongside the
prose sections kept for accountability. The metadata's scripted fields mirror
the report facts: effort/repo, branch/base/head, publish state, tree state,
commit and scope counts, gate pin/launcher/local-runtime, host facts, the run
record (`verb`, `command`, `tested_sha`, `tested_dirty`, `stale`, `verdict`,
`timings_ms`, `no_fix_steps_ms`, `cache`) and `circumvention_candidates`
counts by kind. The `judgement` object starts with `null` fields the agent
fills: `outcome`, `reviews` (`code`, `test`, `round_two`),
`gate_usefulness`, `incidents`, `open_decisions` and `rules_read_gaps`; prose
and metadata must agree.

The prose fields are filled from git (branch, base and head SHA, commits and
their changed files, three-dot scope, publish state, tree dirtiness), from the
newest timed run record (`run-<verb>.log` in the cache volume: command, tested
SHA, recorded host and dirty marker, verdict, total/fix/no-fix timings, no-fix
steps and cache counters) and from host facts (recorded host else
`DEFINED_HOST`, CPU model and logical cores from `node:os`). Judgement fields
(what changed, reviews, rules read, circumventations, feedback incidents, open
questions, final-state limits) stay backticked placeholders.

The report's Circumventions section lists mechanical candidates from the added
lines of `base...head`: disabled-rule markers (`eslint-disable`, `@ts-ignore`,
`@ts-expect-error`, `@ts-nocheck`, `SuppressMessage`, `noqa`, `#pragma warning
disable`, coverage-ignore comments and `[ExcludeFromCodeCoverage]`), skip/focus
markers in test files, deleted test files, test files with net-removed
assertions, gate-owned config changes, added why-notes and environment detection.
They are candidates the reviewer triages,
never verdicts; a diff cannot show retry-until-green or a check never run, and
the report says so beside the list.

A base ref resolves from `--base`, then `DEFINED_BASE_REF`, then `origin/HEAD`.
A record whose identity SHA differs from HEAD is reported as stale, naming both
SHAs; a record carries the working-tree state at run time (`dirty=yes|no`, shown
as `dirty: not recorded` only for older records or when git status failed). A
missing record reports the gate measurements as `not measured` rather than
failing; a run record is visible only on the cache volume of the gate surface
that wrote it, so run `defined reflect` with the launcher that ran the timed
command (the source shim uses a separate cache volume). stderr carries a short
fill guide for the metadata `judgement` fields and prose placeholders. An
unresolvable base ref exits 2; a git or record read failure exits 1.

The verb mounts the repo and the content cache read-only and mounts no
dependency volumes; the launcher forwards the checkout name as
`DEFINED_REPO_NAME` and the launcher revision as `DEFINED_LAUNCHER_REV` so the
report's boundary and gate-pin lines name the host checkout and gate identity.
In the defined source repo, `runtime/comply.sh` forwards the same plus
`DEFINED_LOCAL_RUNTIME=1` and renders the gate pin as the local source runtime.

## Adopt the gate in a consumer repo

1. **Install the launcher** — fetch and run the installer, which verifies and
   installs `defined` onto PATH (normally `~/.local/bin/defined`):

    ```bash
    curl -fsSL -o install.sh https://raw.githubusercontent.com/markstanden/defined/main/cli/install.sh
    bash install.sh
    ```

    A bash script needing git + podman/docker.

2. **Commit the config** — add a `.defined.json` file. `version` is optional:
   omit it to ride the current published default image, or pin an immutable
   tag (e.g. the git SHA of the gate commit you're adopting) for
   reproducibility. Add optional `coverage` configuration:

    ```jsonc
    {
        "version": "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
        "formatter": "oxfmt",
        "coverage": {
            "node": {
                "command": "npm run test:coverage",
                "minimums": { "line": 80, "branch": 70 },
            },
            "dotnet": {
                "command": "dotnet test --collect:XPlat",
                "minimums": { "line": 80 },
            },
        },
    }
    ```

    Absent `coverage` (or an absent ecosystem entry) skips that coverage step;
    `command` generates the report in `comply` mode; omitted minimums default
    to 80% line coverage. Minimums are integers 0–100 — a fractional value is
    a config error, because the gate compares exactly in integer arithmetic.
    The optional top-level `formatter` key selects the node formatter
    (`"oxfmt"` default, or `"prettier"` for the opt-in Prettier formatter); an
    unknown or non-string value fails the config read.

    `fileMinimums` applies the same shape per file: every instrumented file must
    meet it, except a file named in `exclude` (both ecosystems).
    Omitting `fileMinimums` does **not** disable the per-file check: node
    coverage defaults to `{ line: 100, branch: 100, function: 100 }`, so every
    file the per-file check judges must be fully covered unless a floor is
    declared. A dated `legacyCodebase` migration stages the raise for existing
    files; new files meet the default immediately. .NET coverage, whose
    Cobertura report has no per-file function metric, keeps the line-only low
    default `{ line: min(80, aggregate line) }`. A declared effect adapter in
    `purity.effects.allow` faces `coverage.node.adapterMinimums` when declared
    (line required, every metric at least 80) and `fileMinimums` otherwise, so
    no floor is lowered implicitly: its uncovered branches are the effect
    boundary a unit test cannot reach, so a thin adapter declares the lower
    floor it needs, and the aggregate still counts the file. A file
    whose report carries no branches is not held to a branch floor. A path
    reported more than once — a test runner writes one `SF:` record per test
    process, so a module imported by several tests or by a spawned child lands
    as several records — is merged by union: a line, branch or function any
    record covered counts as covered, and the file is judged once. A .NET
    summary-only Cobertura report carries no per-file data; its per-file floor
    is unproven and only the aggregate is judged. With `source` declared it
    cannot prove the population, so the step names that ceiling instead of
    reporting every source file absent.

    `source` closes the other half of the denominator: every tracked file
    matching a source selector must appear in the report, or be named in
    `exclude`. A module no test loads is absent from a v8 report, so without
    this check it would have no per-file floor at all. `exclude` is for
    generated, vendored or fixture paths; the ratchet keeps the base's entries
    and ignores a branch's new ones, so hiding a file needs a reviewed base
    change. The check is opt-in per repo (absent `source` skips it) and a
    selector that matches no tracked file fails. An excluded file is also
    skipped by the per-file floor; the aggregate still counts it. A report
    written from a package subdirectory (`frontend/src/...` reported as
    `src/...`) declares `root`; it is a base-level path mapping, not a branch
    setting. Both ecosystems honour `source`, `exclude` and `root`, so the same
    keys shape a Cobertura report.

    ```jsonc
    "coverage": {
        "node": {
            "command": "npm run test:coverage",
            "minimums": { "line": 90, "branch": 90 },
            "fileMinimums": { "line": 90, "branch": 90 },
            "source": ["src/**/*.mts", "lib/**/*.mts"],
            "exclude": ["src/generated/**"],
        },
    }
    ```

    Nothing is installed unless it is named in the top-level `seed` allowlist.
    A named artefact is **gate-owned**: `comply` keeps it at the gate's copy and
    `verify` gates its drift. An un-opted file on disk is never read, written or
    reported.

    ```jsonc
    "seed": ["editorconfig", "gitattributes", "eslintConfig", "dotnetProps", "tsconfig", "agentsBlock", "workflow"]
    ```

    | token           | installs                                              | before you opt in                                                                                                                                                                                                                                                                                                                                                   |
    | --------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
    | `editorconfig`  | `.editorconfig`                                       | formatter and shfmt indent, .NET analyser settings; replaced every run                                                                                                                                                                                                                                                                                              |
    | `gitattributes` | `.gitattributes`                                      | `* text=auto eol=lf` renormalises line endings at the next add                                                                                                                                                                                                                                                                                                      |
    | `eslintConfig`  | `eslint.config.mjs` + its sibling modules             | the house ESLint config at your root, gate-owned, with every sibling module it imports; its external imports must be in `package.json`, and no other root `eslint.config.*` may exist                                                                                                                                                                               |
    | `dotnetProps`   | `Directory.Build.props`                               | house props verbatim, targeting `net10.0` — your settings live elsewhere: set `TargetFramework` in each `.csproj` to change it, the rest in `Directory.Build.targets`; language version follows the target framework's default (an explicit `<LangVersion>` belongs in your targets); a multi-targeting project must also set `<TargetFramework></TargetFramework>` |
    | `tsconfig`      | `tsconfig.json`                                       | the tough-love strict project for the `typecheck` step ([standards/typecheck.md](standards/typecheck.md)); the repo must declare `@types/node`, and a repo needing `paths`, `jsx` or bundler resolution owns the whole file instead                                                                                                                                 |
    | `agentsBlock`   | the `<!-- defined:start/end -->` block in `AGENTS.md` | prose outside the block is preserved; the whole file stays out of the formatter while seeded                                                                                                                                                                                                                                                                        |
    | `workflow`      | `.github/workflows/defined--verify.yml`               | the CI gate — not the `workflow` step, which lints your workflows                                                                                                                                                                                                                                                                                                   |

    ### SonarQube and gate-owned files

    A seeded artefact is not consumer source: it has no consumer tests, so
    Sonar measures it as uncovered, and a finding in it cannot be fixed locally
    because `comply` restores the gate's copy. A consumer that seeds
    `eslintConfig` should therefore add `eslint.config.mjs` and its six
    sibling modules (`eslint-env.mjs`, `cognitive-complexity.mjs`,
    `no-boolean-flag.mjs`, `duplicate-shapes.mjs`, `regex-density.mjs`,
    `ast-walk.mjs`) to `sonar.coverage.exclusions` — coverage only, never
    `sonar.exclusions`.

    Keeping them in issue analysis is deliberate: a Sonar issue in a
    gate-owned file is a gate defect, and its appearance across the estate is
    the signal that forces the fix at the source. Report it in `defined`; never
    fork or edit the seeded file. If a consumer's quality gate is blocked and
    the fix cannot land first, `sonar.exclusions` is a temporary exception —
    cite the upstream ticket in a comment and remove the entry when the
    release ships.

    Add optional `node` project checks to run the consumer's own
    ESLint/`tsc`/tests (and any other declared command) — the gate restores the
    package's dependencies first and resolves the consumer's local binaries, not
    the gate's:

    ```jsonc
    "node": {
        "checks": [
            { "name": "lint", "command": "eslint .", "fix": "eslint --fix ." },
            { "name": "typecheck", "command": "tsc --noEmit" },
            { "name": "test", "command": "vitest run" },
        ],
    }
    ```

    The flat form targets the sole tracked `package.json` (any depth); set `dir`
    for an explicit package, or `packages: [{ dir, install, checks }]` for a
    monorepo. A repo tracking more than one `package.json` must declare its
    targets: the flat form with no `dir` fails with `multiple package.json
    tracked (<paths>); set "dir" or "packages"` — the missing declaration is the
    finding, not the nested manifest. Restore auto-detects `npm`/`yarn`/`pnpm`
    from the lockfile (override with `install`, or `false` to skip); a check's
    `fix` command runs in `comply` only, then the check re-runs. Absent `node`
    (or no `checks`) skips cleanly.

    Add optional `naming` rules to enforce your project's naming doctrine — the
    gate always enforces the workflow-filename grammar
    ([`standards/naming.md`](standards/naming.md)) and runs your command over
    the git scope:

    ```jsonc
    "naming": {
        "command": "quality/naming.sh",
        "fix": "quality/naming.sh --fix",
    }
    ```

    `command` must exit non-zero on violations; `fix` runs first in `comply`
    only. Absent `naming` runs the workflow grammar alone.

    The `eslint` key carries the house-step switches. Turn the step off when a
    repo deliberately owns its own lint entirely:

    ```jsonc
    "eslint": { "disable": true }
    ```

    The house config carries two independent complexity floors: ESLint core
    `complexity` (cyclomatic) at 10, and the in-house
    `house/cognitive-complexity` rule at 10 — Sonar's `typescript:S3776`
    metric, deliberately tighter than Sonar's 15. Cyclomatic catches a wide,
    shallow function; cognitive catches a narrow, deep one; a function may trip
    both. Test files (`*.test.*`, `*.spec.*`) are exempt. Raise or drop either
    per repo; a repo-owned `eslint.config.*` governs itself and is unaffected:

    ```jsonc
    "eslint": { "complexityMax": 12, "cognitiveComplexityMax": 12 }
    ```

    `false` drops that rule entirely.

    It also carries the public-API documentation floor: exported functions and
    properties need a JSDoc block with a real summary (`jsdoc/require-*`;
    a bare `/** */` block is a finding), and any parameter/returns tag an
    author records must carry a description. Test files are exempt,
    meaningfulness stays reviewer work (never write filler to pass the
    linter), and a repo still building out its docs can drop the floor:

    ```jsonc
    "eslint": { "requireJsdoc": false }
    ```

    See [`standards/documentation.md`](standards/documentation.md) for the
    doctrine and [`standards/node-eslint.md`](standards/node-eslint.md) for
    the rule list. The .NET equivalent is the `CS1591` floor in
    `Directory.Build.props` when `seed` names `dotnetProps`.

    An `eslint` entry in `node.checks` is only needed to run your _own_
    config/toolchain at a version or with plugins the gate does not carry; a
    repo-owned `eslint.config.*` at the root is already run by the ESLint step
    itself.

    Opt into purity and command/query contracts with the top-level `purity`
    object. Each list works alone; omission opts out. `pureModules` are positive
    repo-relative paths or globs, and CQS targets name an exact file plus a
    top-level binding:

    ```jsonc
    "purity": {
        "pureModules": ["lib/system-status.mts", "lib/derive/**/*.ts"],
        "commands": [{ "file": "lib/receipts.mts", "name": "saveReceipt" }],
        "queries": [{ "file": "lib/receipts.mts", "name": "readReceipt" }],
        "effects": {
            "scope": ["lib/**", "src/core/**"],
            "allow": {
                "lib/proc.mts": ["subprocess"],
                "lib/lock.mts": ["fs", "clock", "timer"]
            }
        },
        "boundaries": [
            { "from": ["src/core/**"], "deny": ["src/infra/**"] },
            { "from": ["src/ui/**"], "allow": ["src/ui/**", "src/core/**"] }
        ],
        "layers": [
            { "rank": 0, "selectors": ["src/core/**"] },
            { "rank": 1, "selectors": ["src/app/**"] }
        ]
    }
    ```

    `layers` states the dependency direction for the architecture step: lower
    ranks are more foundational, and an import from a lower rank into a higher
    one is a `defined/layer-direction` finding. Ranks are declared once and no
    file may sit in two; test files are exempt. A `purity` object that declares
    only `layers` leaves the purity step skipped — the architecture step owns
    the check.

    `effects` is the thin-wrapper check: `scope` is the code the rule is about,
    and `allow` names the adapter that owns each effect — an unlisted file
    inside the scope may use none. Capabilities are `clock`, `timer`, `random`,
    `console`, `env`, `process`, `fetch`, `fs`, `subprocess` and `network`, and
    each is recognised whether it arrives as an ambient global or as its
    built-in module (`node:timers`, `node:console`, `node:process`,
    `node:perf_hooks`, `node:sqlite`, `node:worker_threads`). Any other built-in
    is treated as deterministic and needs no declaration; test files are
    exempt, and a declaration the file never exercises is itself a finding. A
    declared frontier widens a whole-repository run to every file it covers,
    because "no file outside a declaration uses this" is the contract. The
    ratchet lets a branch remove or narrow an entry, and declare an adapter for
    a path absent from the base revision or outside the base frontier's scope;
    a new exemption or capability for a path already inside the base frontier
    is ignored, and the notice names the path and its base versus working
    capabilities (a base-tracked path inside the base scope keeps base
    capabilities; a new adapter file path or a path outside the base scope
    takes the new capability). Adopting
    it on an existing repo is an effect inventory, so start with the
    directories where the discipline matters and grow outward. The facade
    shape and a worked example live in
    [`docs/defined/effect-frontier.md`](docs/defined/effect-frontier.md). A
    scope that
    names only declared adapters is a policy error: widen it to the code you
    own (for example the `coverage.node.source` selectors), or the rule guards
    nothing.

    `boundaries` states dependency direction: a file matching `from` may not
    import one matching `deny`, or — with `allow` instead — may import only the
    files it names. Exactly one of the two lists is declared per rule; `allow`
    is a closed set resolved against the gated files, so every supported file
    outside the set is denied, and a target outside `scope.include` is never
    judged. Every list is selector globs resolved against the git inventory
    before the rule runs, so the finding names the exact target. Only relative
    specifiers are judged — a bare name is a package or built-in — and type-only
    imports and re-exports cross freely because they erase. A literal `import()`,
    `require()` or `import x = require()` is a dependency edge and is judged;
    the compiled spelling (`../store.mjs` naming `store.mts`) counts, and so
    does a directory import whose index is denied; a computed specifier is
    unread. It is a direct-edge check: no cycles, and no path reached two
    modules away.

    The check is independent of the ESLint step: it runs with the baked parser
    even when `eslint.disable` is true, and a repo-owned config, its `ignores`,
    inline disable comments and restored dependencies cannot suppress it. A
    useful failure reads `lib/system-status.mts:14 imports "node:fs/promises".
    Move the Node built-in use to the caller and pass its contents or result
    into the calculation.` The remedy is the point: a pure module takes its
    input as a parameter; a command writes and returns nothing; a query reads
    and returns without writing; an effect belongs to the adapter that declares
    it. Supported declarations are top-level functions and `const`
    arrows/function expressions; methods, generators and overload signatures
    without an implementation are reported, never skipped. Rules:
    `defined/pure-module`, `defined/cqs-command`, `defined/cqs-query`,
    `defined/cqs-targets`, `defined/effect-adapter`,
    `defined/adapter-surface`, `defined/import-boundary`. Full table and limits:
    [`standards/node-purity.md`](standards/node-purity.md). `purity` reuses its
    per-file cache only under an identity of the tool pin, its config and rule
    module, the resolved policy JSON and the gated JS/TS inventory hash; a
    changed policy or inventory is a new identity, so a stale green cannot
    replay.

    A pure module is also judged through its helpers: the architecture step
    follows runtime relative imports from every `pureModules` file and reports
    a chain that reaches a `purity.effects.allow` adapter, naming the whole path
    (`lib/pure.mts → lib/mid.mts → lib/adapter.mts`). Type-only imports are
    erased and never extend a chain, and a file inside `effects.scope` but not
    `pureModules` is an orchestrator that may call an adapter. The selectors
    resolve over the git inventory, so a narrowed selection judges only the
    chains it can see. Test files (`*.test.*`, `*.spec.*`) are never selected
    by `pureModules`, as they are never part of the frontier, so a directory
    glob may cover a folder of colocated tests.

    Declarations that would silently judge nothing are policy errors rather
    than findings, because a check that passes by selecting no file reads
    green: a `pureModules` selector matching no supported file or only test
    files, an `effects.scope` selector matching none, an `effects.allow` entry
    outside the scope or absent from the git scope, and a CQS target naming a
    file purity cannot judge. The error says which case it is — a stale path
    (nothing in the repository matches), a test-only selector (test files are
    never selected), or a live one pointing outside a declared
    `scope.include`, in which case it names an example match and the two ways
    to resolve it (widen the scope, or move the declaration inside it). On a
    `scan --files` run the named JS/TS files are linted instead of
    the policy files: a named pure module is still judged, an undeclared file
    simply has no rule to break, and config selectors are validated against the
    whole inventory rather than the selection.

    When the base-commit ratchet unions a base `pureModules` selector whose
    file has moved out of the working tree, that stale base selector is dropped,
    so a branch can move a declared pure module and widen its selector in the
    same PR. Working selectors are still validated and a stale one stays a
    policy error.

    Import cycles are always on, with no key to declare: each file's relative
    imports are parsed with the image's TypeScript, and every strongly connected
    component is reported once at the import that closes it. Type-only imports,
    bare specifiers, and an extension-less import that names no directory index
    are not edges; test files are exempt; `scope.include` or `scan --files`
    narrows the judged files. The escape is a
    `// Why use import-cycle here: <reason>` note above the closing import,
    which silences the finding but stays counted in the step notice.

    A repo may also declare ranked layers under `purity.layers`, and the same
    step enforces the direction: an import from a lower rank into a higher rank
    is a `defined/layer-direction` finding at the import line. Ranks are
    declared once, no file may sit in two, and a selector matching nothing is a
    policy error; the escape is a `// Why use layer-direction here: <reason>`
    note. Contract and limits:
    [`standards/architecture.md`](standards/architecture.md).

    `.editorconfig`, `.gitattributes`, `eslint.config.mjs`,
    `Directory.Build.props`, `tsconfig.json`, the gate workflow and the AGENTS
    block are installed only when `seed` names them
    (see step 2). Opting in over an existing copy is a conscious decision:
    `comply` replaces it with the house copy (naming each restored file on
    stderr) and `verify` reports a hand-edit as drift. To keep your own rules,
    leave the artefact out of `seed` — an un-named file is never read, written
    or reported.

    **Upgrading an adopted repo.** A `.defined.json` with no `seed` installs
    nothing, so an existing repo keeps its files but stops receiving gate
    updates — including its AGENTS block and CI workflow, while `verify` still
    passes. Add the set you already carry:

    ```jsonc
    "seed": ["editorconfig", "gitattributes", "agentsBlock", "workflow"]
    ```

    Name only what you want gate-owned. A repo-local `Directory.Build.props`
    (or a customised `.editorconfig`/`.gitattributes`) stays yours by leaving
    its token out; move .NET settings you want to keep into a
    `Directory.Build.targets` before naming `dotnetProps`.

    The retired `"workflow"` key is now a config error. A host that cannot run
    the GitHub workflow simply does not name `workflow`: remove the key and
    `comply` installs nothing for it.

    `dotnet.disable` turns the `dotnet` and `dotnet-coverage` steps off. It
    does not affect file ownership — `Directory.Build.props` installs only when
    `seed` names `dotnetProps` — and cannot be combined with `coverage.dotnet`,
    `dotnet.workspaces` or `dotnet.testProjects`; the config parse rejects every
    combination.

    `dotnet.testProjects` is the separate discovery-parity allowlist: the test
    projects the declared suite owns, as repo-relative `*.csproj` paths. Listed
    projects must still be reached by `coverage.dotnet.command` (or carry a
    why-note), while tracked test projects omitted from the list are disclosed
    as a selection notice rather than findings. Absent judges the whole
    inventory, and the ratchet unions the list so a branch cannot drop a base
    entry.

    A repo gating part of a multi-project solution names its workspaces
    explicitly. This replaces discovery, which needs exactly one solution or one
    lone project and refuses to guess between several:

    ```jsonc
    "dotnet": {
        "workspaces": [
            "tests/App.Tests/App.Tests.csproj",
        ],
    }
    ```

    Each entry is a repo-relative `*.sln`, `*.slnx` or `*.csproj`, must be part
    of the git scope (the working copy is materialised from it), and is
    restored, format-checked, built and tested in declared order. A declared
    entry outside the scope fails the step naming itself. `dotnet-coverage`
    still waits on the `dotnet` step, so a passing scoped workspace is also what
    unblocks a scoped `coverage.dotnet` command.

    Both `dotnet format` calls pass `--no-restore` after the step's own restore,
    and the image sets `DOTNET_CLI_USE_MSBUILD_SERVER=0` and
    `MSBUILDDISABLENODEREUSE=1` so short-lived format/build/test runs leave no
    resident MSBuild server or worker nodes behind; a large solution that wants
    its build servers would need those defaults changed.

    The image ships .NET SDKs 8, 10 and 11 (.NET 11 is the default `dotnet`) so
    repositories targeting `net8.0`, `net10.0` or `net11.0` format, build and
    test. When a recognised `DOTNET_TEST_RUNNER` is set
    (`Microsoft.Testing.Platform` or `VSTest`, trimmed and case-insensitive),
    the step asks `dotnet --version` in the directory it runs `dotnet` from and
    honours the value only when the SDK that will run is .NET 11 or later — so
    a pin's `rollForward` counts as the SDK applies it, and SDKs 10 and 8
    ignore the variable as the SDKs themselves do. A run without the variable
    spawns nothing extra. `global.json` is read from that directory (the repo,
    or the scratch copy for read-only `verify`). Both launchers
    forward a non-empty `DOTNET_TEST_RUNNER` into the container, and the
    managed workflow forwards the repository variable of the same name. Both
    launchers and the managed workflow also forward a non-empty
    `TOOL_WORKSPACE` (the managed workflow from the repository variable of the
    same name) for an explicit solution or project selection. When
    MTP is selected, it runs `dotnet test --solution <workspace>` or
    `--project <workspace>` (MTP mode rejects a positional solution); any other
    value, or no file, keeps the default VSTest positional call. MTP mode
    requires a `.sln`, `.slnx` or `.csproj` workspace, so a directory
    `TOOL_WORKSPACE` fails before restore.

    The `tofu` step runs `fmt`, `tflint`, `init` and `validate` — `fmt` over the
    tracked `.tf` files, and the rest once per module directory (the top-most
    directories holding tracked `.tf`), so a module under `infrastructure/` is
    actually checked, not skipped because the repo root has no `.tf`. Pin the
    directories explicitly when the layout is ambiguous:

    ```jsonc
    "tofu": { "dirs": ["infrastructure"] }
    ```

    **Narrowing the content scope** — the repository is the gate's scope by
    default, and that stays the doctrine. A repo that is not yet house-clean
    everywhere can declare which files the content checks judge:

    ```jsonc
    "scope": {
        "include": ["src/App/**", "tests/App.Tests/**"],
    }
    ```

    Selectors use the same documented glob as `purity.pureModules` (`*` one
    segment, `**` zero or more, `?` one character) and a trailing `/` means the
    whole subtree. The scope filters what the `node`, `eslint`, `shell`, `yaml`,
    `tofu` and `purity` checks _report on_; it never narrows the working copy or
    the dependency restore, so a pinned `dotnet.workspaces` build still sees
    every file it references and a config-declared Prettier/ESLint plugin still
    resolves from its manifest, and it never touches gate machinery such as the
    gate workflow check. A scope that matches no file in the git scope is a
    config error, not a clean run.

    Two consequences to keep in mind. `scan` reports the narrowed scope as a
    `notices` entry, so a green run says what it did not look at. And a config
    kept out of the commit (`.git/info/exclude`) narrows local runs only: CI, if
    the repo ever runs the gate, still judges the whole repository, so local
    green stops implying merge green for that repo.

    **Coverage command examples** — the command must land the report at a fixed
    path: `coverage/lcov.info` (node) or `coverage.cobertura.xml` /
    `TestResults/coverage.cobertura.xml` (dotnet), unless `.NET` names its
    reports with `coverage.dotnet.reports`.

    ```jsonc
    "coverage": {
        "node": {
            "command": "node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info",
            "minimums": { "line": 90 },
        },
        "dotnet": {
            "command": "dotnet test && find . -path '*/TestResults/coverage.cobertura.xml' -exec cp {} TestResults/coverage.cobertura.xml \\;",
            "minimums": { "line": 90 },
        },
    }
    ```

    - The node example uses the built-in lcov reporter (zero dependencies); a
      vitest project instead runs `vitest run --coverage --reporter=lcov`.
    - The dotnet example works with a coverlet-instrumented test project
      (`CoverletOutput=TestResults/` in the csproj); the `find` stages the
      per-project report to the gate's fixed path. The SDK's
      `--collect:"XPlat Code Coverage"` works too but writes under a GUID
      subfolder, so staging is still required. Under MTP mode, the Microsoft
      collector instead runs `dotnet test --project <test.csproj> --coverage
      --coverage-output-format cobertura --coverage-output
      "$(pwd)/TestResults/coverage.cobertura.xml"` (add the
      `Microsoft.Testing.Extensions.CodeCoverage` package, keep the output path
      absolute, and omit `--coverage-output` when several test projects share
      one run). Cobertura class filenames are resolved against the report's
      first `<source>` root and rebased on the working root when inside it, so
      coverlet's root-relative paths and absolute collector paths need no
      normaliser. For several suites, declare
      `"reports": ["TestResults/**/*.cobertura.xml"]` on `coverage.dotnet`: the
      step merges the matched files by filename as a line-level union (each line
      and branch outcome counted once) before the aggregate and per-file floors.
      The ratchet unions the list with the base, so a branch can add a report
      but never remove one.
    - **Minimums are declared only here** (`.defined.json`) — CLI-declared.
      Don't duplicate them in XML (e.g. a coverlet `Threshold`): the gate is
      the single authority.
    - **Performance** — the coverage command is usually the wall-clock cost.
      Keep one run, name a duplicated test check in `coverage.node.satisfies`,
      emit only the lcov reporter in the gate path, and measure
      `--test-concurrency` / `--test-isolation` for the Node test runner. The
      gate caches formatter and ESLint verdicts per file, so repeated runs only
      re-check changed files. Full guidance: `defined explain node-coverage`.

    `fileMinimums` applies the same shape per file, so one file falling inside a
    passing average still fails:

    ```jsonc
    "coverage": {
        "node": {
            "command": "npm run test:coverage",
            "minimums": { "line": 90, "branch": 90 },
            "fileMinimums": { "line": 90, "branch": 90 },
        },
    }
    ```

    Omitting `fileMinimums` sets the node per-file floor to the house standard
    `{ line: 100, branch: 100, function: 100 }`, so every file the per-file check
    judges is fully covered. A dated `legacyCodebase` migration stages the raise
    for existing files while new files meet it immediately; a migration's `from`
    may sit below the house default, so a grandfathered file keeps the lower
    floor until the due date. .NET coverage keeps the line-only low default
    `min(80, aggregate line)` (80 for a 97% repo, 18 for an 18% repo, the house
    80 when no aggregate is declared) because a Cobertura report has no per-file
    function metric. The same entry stages a gated rule with `"from": "off"` and
    `"to": "on"` — a house ESLint rule, or a purity contract
    (`defined/effect-adapter`, `defined/adapter-surface`) — keyed per finding by
    `path:rule:<trimmed source line>`.
    An explicit lower `fileMinimums` is a reviewed base-level exception, never a
    branch decision; removing the key is not an opt-out. A branch that removes
    the migration retires it in the working config: the run drops it and the
    notice says the base revision still carries it until merge, while the
    merged floors still apply. A migration still declared whose working report
    has met its target is stale, and the finding says so against the working
    report and asks for removal from `.defined.json`. An absent working
    `.defined.json` keeps the base migration rather than reading as a
    retirement.

    ```jsonc
    "legacyCodebase": {
        "migrations": [
            {
                "rule": "coverage.fileMinimums.line",
                "from": 80,
                "to": 97,
                "owner": "mark",
                "ticket": "#123",
                "due": "2026-12-31",
            },
        ],
    }
    ```

    A red run names the file, the metric and the work needed — the failing file
    is in the report, not the average (wrapped here; the gate prints one line):

    ```json
    {
        "status": "not_compliant",
        "errors": [
            {
                "check": "node-coverage",
                "kind": "finding",
                "file": "src/report.mts",
                "line": 0,
                "column": 0,
                "rule": "coverage/branch",
                "hint": "defined explain coverage/branch",
                "message": "branch 88.4% (708/801) < 90% minimum — 13 more branch hits needed; uncovered branch lines: 41, 58"
            }
        ]
    }
    ```

    The rule id is `coverage/<metric>` (`coverage/line`, `coverage/branch`,
    `coverage/function`), so a downstream reader can filter the list. When the
    report carries detail, a line, branch or function failure also names its
    uncovered locations — `DA` source lines, `BRDA` branch lines, or
    `FN`/`FNDA` function names with their `FN` line when present — up to five
    entries, then a count. A summary-only report still names the file and the
    shortfall.

    When the coverage command also runs your test task, tell the gate so it is
    not run twice: `satisfies` names the `node.checks` entry the coverage
    command executes, and `node-checks` then skips it. This is explicit — the
    gate never infers equivalence from command text, because two superficially
    similar commands may cover different suites:

    ```jsonc
    "coverage": {
        "node": {
            "command": "vitest run --coverage",
            "satisfies": { "check": "test" },   // "package" defaults to the root
        },
    },
    "node": { "checks": [{ "name": "test", "command": "vitest run" }] },
    ```

    The coverage command runs once and its report is fresh; a test-execution
    failure and a coverage-threshold failure stay distinct diagnostics. When a
    coverage command fails, the report carries a concise summary — exit label,
    working root and failing command, except that the .NET missing-runtime
    notice replaces it when recognised — and the bounded tail of its output
    (the Node `✖ failing tests:` block when present, otherwise the last 30
    lines / 4000 characters) is written to stderr, never embedded in the JSON
    errors.
    An empty-output Node `--test` failure is rerun once with the spec reporter
    for that stderr tail; the original failure and verdict stay authoritative.

3. **Gate locally** — run `defined comply`. It installs only the artefacts
   `.defined.json` `seed` names (see step 2), repairs safe findings, then
   re-verifies. A named artefact is **gate-owned**: `comply` replaces a
   differing copy so a gate update propagates, and `verify` reports absence or
   drift. An un-opted file is never read, written or reported: with no `seed`
   key, `comply` creates `.defined.json` and nothing else, and `verify` passes
   on an otherwise empty checkout.

    **Tighten the floor; don't fork it.** The house config is a floor, not a
    straitjacket — keep project tightening in a layer you own rather than
    editing a gate-owned file: for .NET, put project-specific settings (e.g.
    `TreatWarningsAsErrors`, `Deterministic`, extra analyzers) in a
    `Directory.Build.targets`, which MSBuild imports after
    `Directory.Build.props`. The house default then stays recognisable and your
    deltas are explicit and diffable. Raise changes to installed files
    upstream, never by hand.

    Oxfmt runs to its defaults (including `printWidth: 100`), discovers
    `.oxfmtrc.json(c)` and `oxfmt.config.ts(mts)` config files (including nested
    ones), and does not load consumer Prettier configs. Select the node formatter with top-level
    `"formatter": "oxfmt"` (the default) or `"formatter": "prettier"` in
    `.defined.json`; an unknown or non-string value is a config error. A
    consumer-owned `prettier.config.mjs` (or any `.prettierrc*` /
    `prettier.config.*` file) at the repo root is honoured by the Prettier
    path; indentation stays owned by `.editorconfig`, which prettier gives
    higher priority than any config. A repo that needs Prettier plugins keeps
    `"formatter": "prettier"`; its house config is the baked
    `prettier.config.mjs`. Seeded gate-owned artefacts are never handed to the
    formatter — `comply` refreshes them from the gate copy before verification
    — so a formatter change cannot drift them.

    ESLint is the correctness half of the loop. With no `eslint.config.*` at the
    repo root the gate lints the git-scoped JS/TS with its **baked house config**
    (flat config, selected with `--config`, plugins resolved in-image — nothing
    is installed into or written to the repo). Name `eslintConfig` in `seed` and
    that same config installs at the root as a gate-owned file, together with
    the in-house rule module it imports — `comply` refreshes both, `verify` gates
    each file's drift, and the step runs them through your restored ESLint, so
    your own `eslint .` and the gate agree. A repo-owned
    `eslint.config.*` is honoured instead: the gate runs _that_ config through
    the repo's own restored ESLint, and writes `eslint.config.defined.mjs`
    beside it as an example of the current house default. v1 of the house config
    is deliberately narrow — the super-linear-regex floor
    (`regexp/no-super-linear-move` + `regexp/no-super-linear-backtracking`, the
    local reproduction of Sonar `typescript:S8786`) with
    `eslint-config-prettier` last so ESLint never votes on formatting. Switch
    the step off with `"eslint": { "disable": true }`.

    | tool            | the gate brings                                       | a repo's own copy                  |
    | --------------- | ----------------------------------------------------- | ---------------------------------- |
    | `.editorconfig` | installed when `seed` names `editorconfig`            | gate-owned; `comply` replaces it   |
    | oxfmt           | default; house defaults including 100-column width    | `.oxfmtrc.json(c)` discovered      |
    | prettier        | opt-in `"formatter": "prettier"`, baked config        | root Prettier config honoured      |
    | ESLint          | baked, and installed when `seed` names `eslintConfig` | runs theirs; house example written |

    Run the loop through the gate rather than against host tooling: `defined
    comply` applies what ESLint can auto-fix (`--fix`) and the re-check reports
    the remainder. By default neither the house config nor its plugins live in
    your `package.json`; naming `eslintConfig` is the opt-in to carrying the
    config's imports yourself.

4. **Gate in CI** — name `workflow` in `seed` and `comply` installs
   `.github/workflows/defined--verify.yml`, which gates every pull request, and
   every push to `main`, on its own (no reusable-workflow ref, so there is no
   gate SHA in your workflow to keep in step). It reads the same `.defined.json`
   pin as the local launcher, so local and CI run the same image: a written pin is immutable, an
   omitted `version` rides the current published image. Like the AGENTS block it
   is gate-owned — change it upstream, never by hand. A host that cannot run
   GitHub Actions simply does not name `workflow`.

    **Using Dependabot?** Exclude the gate workflow from its `github-actions`
    updates: Dependabot scans `.github/workflows/`, so it would otherwise propose
    bumping a pin inside the gate-owned file — a change `comply` rejects as
    `differs from gate copy` and reinstalls. Adopt managed pins by bumping the
    `.defined.json` `version` (or running `defined update`) and `comply`. See
    [`standards/dependabot.md`](standards/dependabot.md).

    ```yaml
    # .github/dependabot.yml
    version: 2
    updates:
        - package-ecosystem: github-actions
          directory: /
          exclude-paths:
              - ".github/workflows/defined--verify.yml"
    ```

### Windows hosts (WSL2)

The launcher is a bash script: on Windows, run it **inside WSL**. Install it
there (the installer command above, run inside the distro), with Docker Engine
installed in WSL itself — no Docker Desktop required; the engine is whatever
`podman`/`docker` resolves to inside the distro.

So IDE terminals and agent shells on the Windows side can reach it, put a
**git-bash shim** on the Windows PATH — one small file at, say,
`C:\Users\<me>\.local\bin\defined`:

```bash
#!/usr/bin/env bash
# git-bash shim: forward to the WSL launcher with the CWD translated.
set -e
export MSYS_NO_PATHCONV=1
exec wsl.exe -d Ubuntu-24.04 --cd "$(pwd -W)" -- /home/<me>/.local/bin/defined "$@"
```

Three pitfalls the shim has to handle — each cost someone an afternoon:

1. **`wsl.exe` re-joins argv without quoting.** A compound command
   (`bash -lc 'cd "$(wslpath ...)" && defined "$@"'`) loses its inner quotes on
   the way through, so the remote shell word-splits the script. Passing
   `--cd <windows-path>` plus one simple command avoids quoting entirely.
2. **WSL non-login shells append the Windows PATH.** Call the WSL launcher by
   **absolute path**: with a bare `defined`, a non-login WSL shell (no
   `~/.profile`) resolves `$PATH` past the appended Windows entries, finds the
   shim itself and re-runs it inside WSL. The launcher detects that — its
   Windows-side copy lives under `/mnt/...` — and dies naming the problem
   instead of recursing.
3. **git-bash path conversion mangles POSIX-looking arguments.**
   `/home/<me>/.local/bin/defined` arrives at `wsl.exe` rewritten as
   `C:/.../Git/home/...` unless `MSYS_NO_PATHCONV=1` is set.

## Quality pipeline

This repo's own CI (`defined--test.yml`) also runs a SonarQube Cloud scan,
forcing an **issue-free SonarQube gate** on the default branch — the badge at
the top is that signal for contributors. The scan authenticates with GitHub
OIDC (`SonarSource/sonarqube-auth-action`, `id-token: write`,
`export-env: false`): the workflow reads no `SONAR_TOKEN` secret (the old secret
is kept only for rollback until the first green OIDC run on `main`, then
deleted), the token is passed only
to the scan step, and `sonar.qualitygate.wait=true` makes "Defined Tests" fail
when the Sonar gate is red. The `defined` gate feeds it: run `defined comply`
locally so lint/format/coverage issues are caught before they reach the more
sophisticated server gate. The two coexist — `defined` is the cheap early gate,
SonarQube holds the deeper line, and no `defined` workflow runs a Sonar scan in
consumer repos. The identity files (`sonar-project.properties`,
`.sonarlint/connectedMode.json`) keep IDE analysis and the scanner in step;
neither contains secrets.

## Releases

Releases use semver tags `vMAJOR.MINOR.PATCH` (`v3.0.0` is the first). Pushing a
tag publishes exactly one image tag, `ghcr.io/markstanden/defined:vX.Y.Z`, and a
second publish job creates a GitHub Release with generated notes. Tags matching
`v*.*.*` validate as exact `vMAJOR.MINOR.PATCH` and fail loudly on anything else
(tags not matching the glob start no workflow). Pushes to `main`
continue to move the moving tags (`latest`, the tool-pin `pinhash` and the
12-char `shortsha`), while consumer pins keep using immutable 12-char image tags.
Only the operator pushes release tags; the tag push publishes the image and the
Release.

## Workflow templates

There is exactly one consumer-facing gate workflow:
[`standards/workflows/defined--verify.yml`](standards/workflows/defined--verify.yml).
`comply` installs it into a consumer repo at `.github/workflows/defined--verify.yml`
when `.defined.json` `seed` names `workflow` — byte-identical to the standards
copy, checked by `verify` — so consumers never hand-edit it and never pin a gate
ref.

It owns its own triggers (`pull_request` and `push`, name-agnostic) and reads
the repo's committed `.defined.json` for the image tag — no inputs — so it runs
the same pinned image as the local launcher. It contains no gate version: the
only gate SHA anywhere is the one in `.defined.json` (decision #36).

`defined--test.yml` and `defined--publish.yml` are this repo's own CI (tests and
image publication); they are not consumer templates. `defined--publish.yml` runs
on **every** main push — deliberately unfiltered, so every main commit carries an
image tag and `defined update latest` always resolves to a pullable SHA.

## Standards

- [`standards/naming.md`](standards/naming.md) — naming doctrine index + workflow filename grammar
- [`standards/naming/shell.md`](standards/naming/shell.md) — shell function tiers, word order, verb vocabulary, file names
- [`standards/naming/typescript.md`](standards/naming/typescript.md) — TypeScript identifiers, CLI entry, module file names
- [`standards/yaml.md`](standards/yaml.md) — YAML lint/format behaviour (`yamllint -s` + node formatter)
- [`standards/shell.md`](standards/shell.md) — shell script rules (bash shebang, `[[ ]]`, explicit `return`)
- [`standards/testing/unit-testing.md`](standards/testing/unit-testing.md) — C#/xUnit testing patterns (reviewer guidance)
- [`standards/testing/property-testing-conventions.md`](standards/testing/property-testing-conventions.md) — the canonical PT1–PT17 conventions shared by both stacks, with the P1–P12 and TS1–TS14 aliases
- [`standards/testing/property-testing.md`](standards/testing/property-testing.md) — the readable C#/FsCheck property shape: law, generator and shrinker, seed ledger, sampling test, canary and file layout
- [`standards/testing/property-testing-typescript.md`](standards/testing/property-testing-typescript.md) — the readable TypeScript/fast-check property shape: law, generator, seed channel, sampling test, canary and file layout
- [`standards/testing/node-testing.md`](standards/testing/node-testing.md) — Node/TypeScript testing + module conventions (reviewer guidance)
- [`standards/testing/test-review.md`](standards/testing/test-review.md) — test-hygiene rule ids, defects versus why-note rules, and the suppression grammar
- [`standards/testing/mutation-friendly.md`](standards/testing/mutation-friendly.md) — mutation-friendly code and test rules, the five predictors, non-vacuity, and staged migrations
- [`standards/node-eslint.md`](standards/node-eslint.md) — the house ESLint step: what it owns, how to override, the v1→v2 growth plan
- [`standards/node-purity.md`](standards/node-purity.md) — the opt-in purity, effect-frontier and CQS step: rule and exception table, supported grammar and limits
- [`standards/architecture.md`](standards/architecture.md) — the default-on import-cycle step and opt-in ranked layers: the contracts, edge rules, why-notes and limits
- [`standards/typecheck.md`](standards/typecheck.md) — the house typecheck step: compiler, seeded floor, door, no-cache rationale and ceilings
- [`standards/documentation.md`](standards/documentation.md) — the API-documentation doctrine and the durable knowledge-doc convention
- [`practices/architecture.md`](practices/architecture.md) — delivery, structure, code and working-style preferences
- [`standards/.editorconfig`](standards/.editorconfig) — editor + dotnet code style (installed when `seed` names `editorconfig`)
- [`standards/Directory.Build.props`](standards/Directory.Build.props) — common MSBuild properties, targeting `net10.0` (installed when `seed` names `dotnetProps`)
- [`standards/.gitattributes`](standards/.gitattributes) — LF/whitespace checkout contract (installed when `seed` names `gitattributes`)
- [`standards/tsconfig.json`](standards/tsconfig.json) — the strict TypeScript project for the `typecheck` step (installed when `seed` names `tsconfig`)
- [`standards/workflows/defined--verify.yml`](standards/workflows/defined--verify.yml) — the gate workflow, installed when `seed` names `workflow`
- [`standards/githooks/pre-commit`](standards/githooks/pre-commit) — optional
  reference commit hook that runs `defined verify` (opt-in, repo-owned).
  Deferring to the gate means it can never format to different rules than CI; it
  is a full pass over the working tree and `--no-verify` bypasses it, so it is
  convenience, not a guarantee.

## Project structure

```bash
defined/
├── cli/                             # installed host launcher (no gate logic)
│   ├── defined                      # bash; needs git + podman/docker
│   ├── scan.sh                      # install-less entry: cached launcher + scan
│   └── install.sh                   # verified, idempotent installer
├── runtime/                         # the container image (the gate)
│   ├── Containerfile                # node 26 slim base, pinned tools
│   ├── tool-versions.env            # single source of tool version pins
│   ├── comply.sh                    # internal source-development shim
│   ├── comply.mts                   # comply/verify orchestration
│   ├── setup.mts                    # bootstrap/check implementation
│   ├── core/                        # pure gate logic — pureModules: ["runtime/core/**"]
│   ├── lib/                         # effectful shell; adapters/ own one capability each
│   ├── steps/                       # one module per ecosystem check
│   └── config/                      # tool configs travelling in the image
├── lib/                             # shared building blocks (proc, paths, git)
├── standards/                       # house standards and tools
│   └── workflows/defined--verify.yml # gate workflow (installed when seed names workflow)
├── practices/                       # architecture + working-style guidance
├── docs/                            # knowledge: brief, deep dives, decisions, issues
└── .github/workflows/                # defined--verify/test/publish
```

Consumers commit a `.defined.json` (optional immutable image tag under
`version` — omitted means the default published image — plus optional coverage
config) read by both the launcher and `defined--verify.yml`; this producer repo
commits its own versionless config, a coverage-only `.defined.json`, so the
gate is tested on the gate.
