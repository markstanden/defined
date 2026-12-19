# Running the gate: comply, verify and scan

`defined comply` is the local and agent command: bootstrap (installs only what
`.defined.json` `seed` names) → repair safe findings → verify in one pass. It
holds the per-checkout lock and exits 0 only when the checkout is green.

`defined verify` is the read-only pipeline check the installed
`defined--verify.yml` runs in CI. It never writes to the checkout; it does
report bootstrap drift and runs the full no-fix pass. `verify` and `scan` may
still warm the gate's own pin-keyed cache and dependency volumes (compile
cache, provider plugins, content caches, and a cold scratch install copied into
an empty dependency volume), never the checkout.

`comply` runs its repair and verification passes in the checkout itself, so
the .NET build reuses restored `obj` state and any report stays where a scanner
reads it; build outputs the consumer does not gitignore enter the git scope on
the next run.

`defined scan` is the install-less read-only static tier and the fast inner
loop: it never adopts or demands a gate-owned artefact. It runs only checks
that need file bytes and the image's tools — `node`, `eslint`, `purity`,
`architecture`, `test-hygiene`, `shell`, `yaml`, `workflow`, the `tofu` format
check and the workflow-filename grammar — restoring the repo root only when a
consumer Prettier or ESLint config needs it. It skips `node-checks`,
`node-coverage`, `typecheck`, the dotnet family, a consumer `naming.command`,
and `tofu init`/`validate`; those report `skip` under one `selection` notice
that names them and says `scan` never repairs — coverage floors, typecheck and
test execution need `comply` for the full verdict. Use
`defined scan --files <paths>` to narrow the static content checks to the files
and directories you changed; a named directory expands to the git-scope files
beneath it.

## Never chain comply with a read-only verb

Run `defined comply` alone. `comply` already runs the full verification pass
that `verify` runs (and a superset of `scan`'s static tier), so
`defined comply && defined scan` (or `&& defined verify`) repeats checks and
doubles the CPU time for no new signal. If you need a read-only verdict, use
`verify` (full) or `scan --files` (static inner loop) `_instead of_
`comply` — not after it.
