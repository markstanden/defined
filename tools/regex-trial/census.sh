#!/usr/bin/env bash
# tools/regex-trial/census.sh — print the regex site census for tracked sources.
#
# The census and its output format are tested modules
# (runtime/lib/regex-trial/census.mts, report.mts); this script supplies only
# the file list and the two injected effects. Dev tooling, not shipped.
#
#   tools/regex-trial/census.sh
#   tools/regex-trial/census.sh --summary
set -euo pipefail

cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../.."

# One invocation: a batch split would print a second summary fragment and lose
# the flag for its tail, so the whole list goes on one argv (174 paths today).
mapfile -d '' -t files < <(git ls-files -z -- '*.ts' '*.mts' '*.cts' '*.js' '*.mjs' '*.cjs')

node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { main } from "./runtime/lib/regex-trial/report.mts";
    main(process.argv.slice(1), {
        readFile: (path) => readFileSync(path, "utf8"),
        write: (line) => console.log(line),
    });
' -- "$@" "${files[@]}"
