#!/bin/sh
# Restores a backup made by backup.sh into this installation (server mode).
#
#   ./restore.sh backups/mixto-20261118T030000Z            into a clean installation
#   ./restore.sh --replace backups/mixto-...-antes-de-actualizar
#                                                         replaces whatever there is (going back)
#
# First: the installation has to exist (./install.sh) and its .env has to have the SAME
# MASTER_KEY the backup was made with. The full guide is in docs/deployment/restore.md.
#
# What it does:
#   1. Checks the backup's hashes and that it does not come from a newer version than this one.
#   2. Without --replace, it refuses if the database already has people: it does not overwrite an installation in use.
#   3. Stops the app, the scheduler, the daily backup and the proxy: nobody writes or gets in.
#   4. Loads the backup into a separate database and leaves the files in a separate folder. If anything
#      fails up to here, nothing changed: what there was is still intact.
#   5. Only then does it swap the database and the files for the backup's.
#   6. Starts only the app, without proxy or scheduler (the migration brings the database to this
#      version), and checks that the master key opens what is stored. If it opens it, it brings everything up. If
#      it does not, it leaves everything stopped and says so: nobody got to use the app with the wrong key.
set -eu

say() { printf '%s\n' "$*"; }
die() {
  say "Error: $*" >&2
  exit 1
}

replace=false
if [ "${1:-}" = "--replace" ]; then
  replace=true
  shift
fi
[ $# -eq 1 ] || die "usage: ./restore.sh [--replace] <backup folder>"
source_dir="$(cd "$1" 2>/dev/null && pwd)" || die "Backup folder not found: $1"
cd "$(dirname "$0")"

[ -f .env ] || die "This installation has no .env. Run ./install.sh first, with the MASTER_KEY of the backup (see docs/deployment/restore.md)."
for file in database.dump files.tar.gz manifest.json SHA256SUMS; do
  [ -f "$source_dir/$file" ] || die "The backup is incomplete: $file is missing."
done

say "Checking the backup..."
(cd "$source_dir" && sha256sum -c --quiet SHA256SUMS) ||
  die "The backup does not match its SHA256SUMS: it is damaged or was changed."

backup_migration="$(sed -n 's/.*"lastMigrationAt":\([0-9]*\).*/\1/p' "$source_dir/manifest.json")"
backup_version="$(sed -n 's/.*"mixtoVersion":"\([^"]*\)".*/\1/p' "$source_dir/manifest.json")"
[ -n "$backup_migration" ] || die "The backup manifest has no lastMigrationAt."

# The last migration this version of the code carries, read from the image itself.
code_migration="$(docker compose run --rm --no-deps -T --entrypoint node migrate -e '
  const journal = JSON.parse(require("node:fs").readFileSync("drizzle/meta/_journal.json", "utf8"));
  process.stdout.write(String(Math.max(...journal.entries.map((e) => e.when))));
')"
# If it could not be read, it does not go on: a comparison with something that is not a number gives no warning.
case "$code_migration" in
  '' | *[!0-9]*) die "Could not read the migrations of this version of Mixto Lab. Run ./install.sh first." ;;
esac
if [ "$backup_migration" -gt "$code_migration" ]; then
  die "The backup comes from a newer version of Mixto Lab ($backup_version). Check out that version and run ./install.sh before restoring."
fi

docker compose up -d --wait db
psql_db() { docker compose exec -T db psql -v ON_ERROR_STOP=1 -U mixto "$@"; }
# Runs a command as administrator on the installation's files volume.
in_files() { docker compose run --rm --no-deps -T --user root --entrypoint sh app -c "$1"; }

# The database may not be there if an earlier restore was cut off just while swapping it.
accounts=0
if [ "$(psql_db -d postgres -Atc "select count(*) from pg_database where datname = 'mixto'")" = "1" ]; then
  accounts="$(psql_db -d mixto -Atc "select case when to_regclass('public.user') is null then 0 else (select count(*) from \"user\") end")"
fi
if [ "$accounts" -gt 0 ] && [ "$replace" = false ]; then
  die "This installation is in use ($accounts accounts). To replace everything with the backup, run again with --replace."
fi

say "Stopping Mixto Lab..."
docker compose stop app scheduler backup proxy

# Up to the swap further down, a failure leaves the installation as it was.
SCRATCH_DB=mixto_restore
STAGING=.tmp/restore
give_up() {
  psql_db -d postgres -q -c "drop database if exists $SCRATCH_DB with (force)" >/dev/null 2>&1 || true
  in_files "rm -rf /data/files/$STAGING" </dev/null >/dev/null 2>&1 || true
  die "$1 Nothing was changed. Start Mixto Lab again with: docker compose up -d"
}

say "Loading the database of the backup..."
psql_db -d postgres -q -c "set client_min_messages = warning" \
  -c "drop database if exists $SCRATCH_DB with (force)" -c "create database $SCRATCH_DB owner mixto"
docker compose exec -T db pg_restore --exit-on-error --no-owner --no-privileges -U mixto -d "$SCRATCH_DB" \
  <"$source_dir/database.dump" || give_up "The database of the backup could not be loaded."

say "Unpacking the files of the backup..."
# In the store's temporary folder: the app does not see it and the backup does not copy it.
in_files "rm -rf /data/files/$STAGING && mkdir -p /data/files/$STAGING && tar -xzf - -C /data/files/$STAGING" \
  <"$source_dir/files.tar.gz" || give_up "The files of the backup could not be unpacked."

say "Replacing the database and the files..."
psql_db -d postgres -q -c "drop database if exists mixto with (force)" -c "alter database $SCRATCH_DB rename to mixto"
in_files "cd /data/files &&
  find . -mindepth 1 -maxdepth 1 ! -name .tmp -exec rm -rf {} + &&
  find $STAGING -mindepth 1 -maxdepth 1 -exec mv {} . \\; &&
  rm -rf $STAGING && chown -R node:node ." </dev/null

say "Starting the app to check the master key..."
# Only the app (and first its migration). Without a proxy nobody from outside gets in, and without a
# scheduler nobody seals anything: if the key is not the right one, it did not get to be used.
docker compose up -d app ||
  die "The backup was loaded, but the app did not start. Look at: docker compose logs migrate app"

health='{}'
tries=0
while [ "$tries" -lt 40 ]; do
  health="$(docker compose exec -T app node -e '
    fetch("http://127.0.0.1:3000/api/health", { signal: AbortSignal.timeout(5000) })
      .then((r) => r.text())
      .then((t) => process.stdout.write(t), () => process.stdout.write("{}"));
  ' 2>/dev/null || echo '{}')"
  case "$health" in
    *'"masterKey":"ok"'* | *'"masterKey":"missing"'* | *'"masterKey":"mismatch"'*) break ;;
  esac
  tries=$((tries + 1))
  sleep 3
done

start_all() {
  docker compose up -d --wait ||
    die "The backup was restored, but not everything started. Look at: docker compose ps"
}
case "$health" in
  *'"masterKey":"ok"'*)
    start_all
    say ""
    say "Restored $(basename "$source_dir") (version $backup_version). The master key opens the stored data."
    ;;
  *'"masterKey":"missing"'*)
    start_all
    say ""
    say "Restored $(basename "$source_dir") (version $backup_version)."
    say "The backup has no master key check yet: the app will create one with the current key."
    ;;
  *'"masterKey":"mismatch"'*)
    docker compose stop app
    die "The backup was loaded, but MASTER_KEY in .env is not the key it was made with. Mixto Lab was left stopped. Put the right key in .env and run: docker compose up -d"
    ;;
  *)
    docker compose stop app
    die "The backup was loaded, but the app did not answer. Mixto Lab was left stopped. Look at: docker compose logs migrate app"
    ;;
esac
