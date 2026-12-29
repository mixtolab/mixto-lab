#!/bin/sh
# Launches the test gate from main's copy (ADR 0119).
#
# This file is the text of `~/.mixto/compuerta.sh` (outside the repo): the local control and the
# builder use it. The gate is taken from main's git objects with `git archive`, never from the tree
# being tested, so a PR cannot change the one that reviews it.
#
# Usage: compuerta.sh <tree already merged with main> <main's revision> [--pr N | --cuerpo file]
#                     [--declaracion file] [--guardar-en folder]
set -eu
tree=${1:?Missing the folder of the tree being tested}
main=${2:?Missing the revision of main (for example origin/main)}
shift 2

sha=$(git -C "$tree" rev-parse --verify "$main^{commit}")
# While main does not carry the gate there is nothing to test with. As soon as it does, it is
# mandatory: a PR cannot remove it because what counts is what is on main, not in its tree.
# The question is put to main's tree: if git cannot read it, `set -e` cuts here in red, instead of
# taking a read failure for "main does not carry it".
carries=$(git -C "$tree" ls-tree --name-only "$sha" -- scripts/compuerta/index.mjs)
if [ -z "$carries" ]; then
  echo "main does not carry the test gate yet: it does not run."
  exit 0
fi

copy=$(mktemp -d "${TMPDIR:-/tmp}/compuerta-main.XXXXXX")
trap 'rm -rf "$copy"' EXIT
git -C "$tree" archive "$sha" scripts/compuerta | tar -x -C "$copy"

# The gate runs in the background and is waited for here: this way a signal to this script (the
# control being cut) arrives immediately and is passed on to it, which kills what it launched and
# removes its trees. With the gate in the foreground, `sh` does not attend to the signal until it
# finishes on its own. `$gate` is a child of this script that has not been waited for yet: its number
# cannot have passed to another process.
node "$copy/scripts/compuerta/index.mjs" --arbol "$tree" --main "$sha" "$@" &
gate=$!
cut() {
  trap - INT TERM HUP
  kill -TERM "$gate" 2>/dev/null || true
  wait "$gate" 2>/dev/null || true
  exit 130
}
trap cut INT TERM HUP
# Without `set -e` in this wait: if a signal cuts it, `cut` has to run before exiting.
status=0
wait "$gate" || status=$?
exit "$status"
