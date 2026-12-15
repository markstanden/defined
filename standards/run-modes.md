# Running the gate: comply, verify and scan

`defined comply` is the local and agent command: bootstrap (installs only what
`.defined.json` `seed` names) → repair safe findings → verify in one pass. It
holds the per-checkout lock and exits 0 only when the checkout is green.

`defined verify` is the read-only pipeline check the installed
`defined--verify.yml` runs in CI. It never writes; it does report bootstrap
drift.

`defined scan` is the install-less read-only try-out: the same no-fix check
steps as `verify` with the bootstrap check skipped, so it never adopts or
demands a gate-owned artefact. Use it instead of `comply` on a repo you are
not adopting, or with `--files <paths…>` to narrow the content checks.

## Never chain comply with a read-only verb

Run `defined comply` alone. `comply` already ends with the same no-fix
verification pass that `verify` and `scan` run, so `defined comply && defined
scan` (or `&& defined verify`) repeats every check and doubles the CPU time for
no new signal. If you need a read-only run, use `verify` or `scan` _instead of_
`comply` — not after it.
