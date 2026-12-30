#!/bin/sh
# The real services of the tests on a CI machine (ADR 0315), described in `.github/test-services.yaml`.
#
#   scripts/ci-services.sh start [service...]   brings them and starts them in the background
#   scripts/ci-services.sh wait                 waits until they answer, or fails
#
# GitHub's own `services:` brings the images one after another, and nothing else moves until they all
# answer. This way they come at once, while the job installs what it needs.
set -eu
folder="${RUNNER_TEMP:?It is for a CI machine}/test-services"
file="$(dirname "$0")/../.github/test-services.yaml"

up() {
  # The names carry no spaces: the split is on purpose. With no names, all of them.
  # shellcheck disable=SC2046
  docker compose --project-name test-services --file "$file" up --detach --wait --quiet-pull $(cat "$folder/names")
}

case "${1:-}" in
  start)
    shift
    mkdir -p "$folder"
    echo "$@" > "$folder/names"
    nohup "$0" background > "$folder/log" 2>&1 &
    ;;
  background)
    code=0
    up || code=$?
    echo "$code" > "$folder/ended.new"
    mv "$folder/ended.new" "$folder/ended"
    ;;
  wait)
    [ -f "$folder/names" ] || { echo "Nobody started the services" >&2; exit 1; }
    tries=0
    until [ -f "$folder/ended" ]; do
      tries=$((tries + 1))
      if [ "$tries" -gt 300 ]; then
        cat "$folder/log" >&2
        echo "The services did not start in five minutes" >&2
        exit 1
      fi
      sleep 1
    done
    cat "$folder/log"
    # If it went well this ends at once. If not (an image that did not arrive), it is one more try, and
    # what it says decides.
    up
    ;;
  *)
    echo "Usage: ci-services.sh start [service...] | wait" >&2
    exit 2
    ;;
esac
