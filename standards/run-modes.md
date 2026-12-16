# Running the gate: comply, verify and scan

`defined comply` is the local and agent command: bootstrap (installs only what
`.defined.json` `seed` names) → repair safe findings → verify in one pass. It
holds the per-checkout lock and exits 0 only when the checkout is green.

`defined verify` is the read-only pipeline check the installed
`defined--verify.yml` runs in CI. It never writes; it does report bootstrap
drift and runs the full no-fix pass.

`defined scan` is the install-less read-only static tier and the fast inner
loop: it never adopts or demands a gate-owned artefact. It runs only checks
that need file bytes and the image's tools — `node`, `eslint`, `purity`,
`architecture`, `test-hygiene`, `shell`, `yaml`, `workflow`, the `tofu` format
check and the workflow-filename grammar — restoring the repo root only when a
consumer Prettier or ESLint config needs it. It skips `node-checks`,
`node-coverage`, `typecheck`, the dotnet family, a consumer `naming.command`,
and `tofu init`/`validate`; those report `skip` under one `selection` notice
that names them and says to run `comply` for the full verdict. Use
`defined scan --files <paths>` to narrow the static content checks to the files
you changed.

## Never chain comply with a read-only verb

Run `defined comply` alone. `comply` already runs the full verification pass
that `verify` runs (and a superset of `scan`'s static tier), so
`defined comply && defined scan` (or `&& defined verify`) repeats checks and
doubles the CPU time for no new signal. If you need a read-only verdict, use
`verify` (full) or `scan --files` (static inner loop) `_instead of_
`comply` — not after it.
