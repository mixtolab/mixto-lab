#!/bin/sh
# Backup of a Mixto Lab installation in server mode. It runs inside the compose `backup` service,
# on the Postgres image (it carries pg_dump of the same version as the database).
#
#   mixto-backup loop             backs up once a day, from the BACKUP_TIME hour on
#   mixto-backup now [label]      backs up right away and ends (the label goes in the name)
#
# Each backup is a folder /backups/mixto-<UTC date>[-label] with:
#   database.dump   the whole database (pg_dump, Postgres's custom format)
#   files.tar.gz    the installation's files folder, without leftovers of interrupted writes
#   manifest.json   app version, last applied migration and date
#   SHA256SUMS      hashes of the three files, to check the copy before restoring
#
# The folder is built under another name and renamed at the end: either it is complete or it is not there.
# The master key does NOT go in the backup: it is kept apart (see docs/deployment/restore.md).
#
# The backup is not encrypted and carries the whole database (emails, password hashes, sessions):
# its folders and files are left readable only by whoever administers the machine.
set -eu
umask 077

BACKUP_DIR="${BACKUP_DIR:-/backups}"
FILES_DIR="${FILES_DIR:-/data/files}"
BACKUP_TIME="${BACKUP_TIME:-03:00}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
# How often it looks at the time and how long it waits before retrying a daily backup that failed.
BACKUP_CHECK_SECONDS=20
BACKUP_RETRY_SECONDS=600
MIXTO_VERSION="${MIXTO_VERSION:-unknown}"

log() {
  # One JSON line per event, like the rest of the installation. The values are fixed or come
  # from this script: they carry no quotes that need escaping.
  printf '{"time":"%s","level":"%s","msg":"%s"%s}\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" "${3:-}"
}

fail() {
  log error backup.config_invalid ",\"problem\":\"$1\""
  exit 1
}

case "$BACKUP_TIME" in
  [0-1][0-9]:[0-5][0-9] | 2[0-3]:[0-5][0-9]) ;;
  *) fail "BACKUP_TIME must be HH:MM" ;;
esac
case "$BACKUP_KEEP_DAYS" in
  '' | *[!0-9]*) fail "BACKUP_KEEP_DAYS must be a whole number" ;;
esac
[ "$BACKUP_KEEP_DAYS" -ge 1 ] || fail "BACKUP_KEEP_DAYS must be at least 1"

# Any command that fails stops the backup (`set -e`) and the half-made folder is not published.
make_backup() {
  label="${1:-}"
  if [ -n "$label" ]; then
    case "$label" in
      *[!a-z0-9-]*) fail "the label may only have a-z, 0-9 and -" ;;
    esac
  fi
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  name="mixto-$stamp${label:+-$label}"
  work="$BACKUP_DIR/.partial-$name"
  rm -rf "$work"
  mkdir -p "$work"

  # A single snapshot of the database, even if the app keeps writing.
  pg_dump --format=custom --no-owner --no-privileges --file="$work/database.dump"
  # A freshly created database, before its first migration, does not have that table yet.
  migrated="$(psql -Atc "select to_regclass('drizzle.__drizzle_migrations') is not null")"
  if [ "$migrated" = "t" ]; then
    last_migration="$(psql -Atc 'select coalesce(max(created_at), 0) from drizzle.__drizzle_migrations')"
  else
    last_migration=0
  fi
  case "$last_migration" in
    '' | *[!0-9]*) fail "could not read the last applied migration" ;;
  esac

  if [ -d "$FILES_DIR" ]; then
    tar -C "$FILES_DIR" --exclude=./.tmp -czf "$work/files.tar.gz" .
  else
    tar -czf "$work/files.tar.gz" -T /dev/null
  fi

  printf '{"format":1,"createdAt":"%s","mixtoVersion":"%s","lastMigrationAt":%s,"database":"database.dump","files":"files.tar.gz"}\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$MIXTO_VERSION" "$last_migration" >"$work/manifest.json"
  (cd "$work" && sha256sum database.dump files.tar.gz manifest.json >SHA256SUMS)

  mv "$work" "$BACKUP_DIR/$name"
  size="$(du -sk "$BACKUP_DIR/$name" | cut -f1)"
  log info backup.done ",\"backup\":\"$name\",\"sizeKb\":$size"
}

# Deletes the daily backups older than BACKUP_KEEP_DAYS. The ones with a label (for
# example, those from before an update) stay: whoever asked for them deletes them.
prune() {
  find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name 'mixto-*Z' \
    -mtime "+$((BACKUP_KEEP_DAYS - 1))" | while read -r old; do
    rm -rf "$old"
    log info backup.pruned ",\"backup\":\"$(basename "$old")\""
  done
  # Leftovers of a backup that was cut off (the container stopped halfway).
  find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '.partial-*' -mmin +60 \
    -exec rm -rf {} +
}

mkdir -p "$BACKUP_DIR"

case "${1:-loop}" in
  now)
    shift
    # It runs directly, not inside an `if`: there the shell stops halting on a command
    # that fails (even with `set -e`) and a backup with half a database would pass as good.
    # If it fails, the half-made folder is deleted and it is noted.
    work=""
    on_exit() {
      if [ "$1" -ne 0 ]; then
        [ -z "$work" ] || rm -rf "$work"
        log error backup.failed
      fi
    }
    trap 'on_exit $?' EXIT
    make_backup "$@"
    prune
    ;;
  loop)
    log info backup.start ",\"dailyAt\":\"$BACKUP_TIME\",\"timezone\":\"${TZ:-UTC}\",\"keepDays\":$BACKUP_KEEP_DAYS"
    # The day's backup is made at the first look from the BACKUP_TIME hour onwards,
    # not only at that exact minute: if the machine or the service were stopped at that time,
    # it is made when they come back. The day is noted only once the backup comes out well; if it fails
    # (the database was restarting, the disk filled up), it is retried after ten minutes.
    marker="$BACKUP_DIR/.last-daily"
    due_from="1${BACKUP_TIME%:*}${BACKUP_TIME#*:}"
    while true; do
      today="$(date +%Y-%m-%d)"
      if [ "1$(date +%H%M)" -ge "$due_from" ] && [ "$(cat "$marker" 2>/dev/null || true)" != "$today" ]; then
        # In a separate process, for the same reason as above: so that a failure stops it.
        if /bin/sh "$0" now; then
          echo "$today" >"$marker"
        else
          sleep "$BACKUP_RETRY_SECONDS"
          continue
        fi
      fi
      sleep "$BACKUP_CHECK_SECONDS"
    done
    ;;
  *)
    fail "usage: mixto-backup loop | now [label]"
    ;;
esac
