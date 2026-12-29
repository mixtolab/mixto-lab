#!/bin/sh
# Installs or updates Mixto Lab in server mode, on a machine with Docker. A single command:
#
#   ./install.sh bi.example.test        first time: creates .env with new secrets and brings everything up
#   ./install.sh                        afterwards: updates to the version of this copy of the code
#
# The first time, if you already have the master key of an earlier installation (to restore a
# backup), pass it like this:  MASTER_KEY='k1:...' ./install.sh bi.example.test
#
# Variables that can be given the first time (afterwards they are changed in .env):
#   TLS_MODE=internal       certificate from your own authority, for internal networks or tests
#   HTTP_PORT, HTTPS_PORT   ports of this machine (80 and 443 by default)
#   INSTANCE_COUNT          app instances (2 by default)
#   BACKUP_TIME             time of the daily backup, HH:MM (03:00 by default)
#   BACKUP_TIMEZONE         zone of that time (UTC by default)
#
# When updating, it first builds the new version and asks it whether it would start with this configuration.
# Only then does it stop the app, check that no other container reaches the database and
# that nothing else is still connected to it, back up with the label "antes-de-actualizar" and only
# then change the version. If the new version fails, docs/deployment/restore.md says how to
# go back to the previous one. Going back is running this same thing with the earlier code: the migration refuses
# on the database the new version left, and the script says which backup to restore.
set -eu

cd "$(dirname "$0")"

say() { printf '%s\n' "$*"; }
die() {
  say "Error: $*" >&2
  exit 1
}

command -v docker >/dev/null 2>&1 || die "Docker is not installed."
docker compose version >/dev/null 2>&1 || die "Docker Compose (docker compose) is not available."

# Random values. Only /dev/urandom and the system's basic tools are used.
random_base64() { head -c "$1" /dev/urandom | base64 | tr -d '\n'; }
random_hex() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }

version() {
  if command -v git >/dev/null 2>&1 && git rev-parse --verify -q HEAD >/dev/null 2>&1; then
    git rev-parse --short=12 HEAD
  else
    echo unknown
  fi
}

# The date of the last migration this copy of the code carries, read from its journal. Only with
# basic tools: there is no reason for node to be on the machine.
code_migration() {
  tr ',{' '\n\n' <../../packages/db/drizzle/meta/_journal.json 2>/dev/null |
    sed -n 's/.*"when"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' | sort -n | tail -n 1
}

# What the record (manifest.json) of each pre-update backup says, one line per
# backup: folder|version that made it|last migration. It is read through the backup service, which
# is the one that writes them: on a Linux machine those folders belong to its user and whoever runs this
# script may not have permission to open them.
backup_facts() {
  # shellcheck disable=SC2016
  docker compose run --rm --no-deps -T --entrypoint sh backup -c '
    for dir in /backups/mixto-*-antes-de-actualizar; do
      [ -f "$dir/manifest.json" ] || continue
      printf "%s|%s|%s\n" "${dir#/backups/}" \
        "$(sed -n "s/.*\"mixtoVersion\":\"\([^\"]*\)\".*/\1/p" "$dir/manifest.json")" \
        "$(sed -n "s/.*\"lastMigrationAt\":\([0-9]*\).*/\1/p" "$dir/manifest.json")"
    done' 2>/dev/null || true
}

# Who is still connected to the database, apart from this query and the backups (pg_dump and psql):
# one line "how many|which ones". Empty if it could not be asked. A session with a query in progress
# may belong to an instance already stopped: the database does not notice the client is gone until the
# query ends.
open_sessions() {
  docker compose exec -T db psql -v ON_ERROR_STOP=1 -U mixto -d mixto -Atq <<'SQL' 2>/dev/null || true
select count(*) || '|' || coalesce(string_agg(format('pid %s (user %s, application %s, connected since %s, %s)',
         pid, usename, coalesce(nullif(application_name, ''), 'none'),
         date_trunc('second', backend_start),
         case when state = 'active' then 'running a query since ' || date_trunc('second', query_start)
              else coalesce(state, 'state unknown') end), '; ' order by pid), '')
  from pg_stat_activity
 where datname = current_database() and pid <> pg_backend_pid()
   and backend_type = 'client backend'
   and application_name not in ('pg_dump', 'psql');
SQL
}

# The containers that are on the database's networks and do not belong to this installation: one per line.
# The database opens no port to the outside (compose.yaml): whoever is on one of its Docker
# networks reaches it. This installation's database, proxy and backup can be there; any
# other running container counts: an app instance brought up by hand (`docker compose run`,
# `docker run --network`), whether or not it has an open connection right now. It does not depend on the
# instant you look, which is what open_sessions lacks: an instance without traffic drops
# its connections after ten seconds. If it could not be asked, it answers "?".
#
# What it does not list: what runs on the machine itself outside those networks (a process of the host,
# or a container with `--network host`), which on Linux also reaches the internal address of the
# database. open_sessions remains for that, which only sees whoever has an open connection.
other_containers() {
  db_id="$(docker compose ps -q db 2>/dev/null | head -n 1)"
  [ -n "$db_id" ] || {
    echo '?'
    return
  }
  # shellcheck disable=SC2016
  db_facts="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}|{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}' "$db_id" 2>/dev/null)" || db_facts=""
  project="${db_facts%%|*}"
  networks="${db_facts#*|}"
  case "$db_facts" in
    *"|"*) ;;
    *) networks="" ;;
  esac
  [ -n "$project" ] && [ -n "${networks# }" ] || {
    echo '?'
    return
  }
  for network in $networks; do
    # shellcheck disable=SC2016
    ids="$(docker network inspect -f '{{range $id, $_ := .Containers}}{{$id}} {{end}}' "$network" 2>/dev/null)" || {
      echo '?'
      return
    }
    for id in $ids; do
      [ "$id" != "$db_id" ] || continue
      # shellcheck disable=SC2016
      facts="$(docker inspect -f '{{.Name}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{index .Config.Labels "com.docker.compose.oneoff"}}|{{.State.Running}}' "$id" 2>/dev/null)" || {
        echo '?'
        return
      }
      IFS='|' read -r c_name c_project c_service c_oneoff c_running <<EOF_FACTS
$facts
EOF_FACTS
      [ "$c_running" = true ] || continue
      if [ "$c_project" = "$project" ] && [ "$c_oneoff" = False ]; then
        case "$c_service" in
          db | proxy | backup) continue ;;
        esac
      fi
      printf '%s\n' "${c_name#/}"
    done
  done | sort -u
}

# From the lines of backup_facts ($1), the last migration that backup $2 records.
migration_of() {
  printf '%s\n' "$1" | while IFS='|' read -r fact_name _ fact_migration; do
    [ "$fact_name" = "$2" ] || continue
    printf '%s' "$fact_migration"
  done
}

# From the lines of backup_facts ($1), the newest backup made by version $2 that carries no
# migration later than $3. The names carry the date, so they are in order.
backup_of_version() {
  printf '%s\n' "$1" | sort | while IFS='|' read -r fact_name fact_version fact_migration; do
    [ "$fact_version" = "$2" ] || continue
    case "$fact_migration" in
      '' | *[!0-9]*) continue ;;
    esac
    [ "$fact_migration" -le "$3" ] || continue
    printf '%s\n' "$fact_name"
  done | tail -n 1
}

# Changes (or adds) a variable in .env without touching the others.
set_env() {
  if grep -q "^$1=" .env; then
    tmp="$(mktemp)"
    grep -v "^$1=" .env >"$tmp"
    printf "%s='%s'\n" "$1" "$2" >>"$tmp"
    cat "$tmp" >.env
    rm -f "$tmp"
  else
    printf "%s='%s'\n" "$1" "$2" >>.env
  fi
}

first_install=false
# The backup this run takes before changing anything, if it takes one.
taken=""
if [ ! -f .env ]; then
  first_install=true
  site="${1:-${SITE_ADDRESS:-}}"
  [ -n "$site" ] || die "Give the address of the app the first time: ./install.sh bi.example.test"
  case "$site" in
    *[!A-Za-z0-9.-]*) die "The address may only have letters, digits, dots and hyphens. A port other than 443 goes in HTTPS_PORT." ;;
  esac

  # What can be given the first time is checked before writing it: a badly set value is
  # reported here, with its name, and does not stay in .env.
  tls_mode="${TLS_MODE:-auto}"
  http_port="${HTTP_PORT:-80}"
  https_port="${HTTPS_PORT:-443}"
  instance_count="${INSTANCE_COUNT:-2}"
  backup_time="${BACKUP_TIME:-03:00}"
  backup_timezone="${BACKUP_TIMEZONE:-UTC}"
  backup_keep_days="${BACKUP_KEEP_DAYS:-14}"
  whole_number() {
    case "$2" in
      '' | *[!0-9]* | 0*) die "$1 must be a whole number from $3 to $4." ;;
    esac
    { [ "${#2}" -le 5 ] && [ "$2" -ge "$3" ] && [ "$2" -le "$4" ]; } ||
      die "$1 must be a whole number from $3 to $4."
  }
  case "$tls_mode" in
    auto | internal) ;;
    *) die "TLS_MODE must be auto or internal." ;;
  esac
  whole_number HTTP_PORT "$http_port" 1 65535
  whole_number HTTPS_PORT "$https_port" 1 65535
  whole_number INSTANCE_COUNT "$instance_count" 1 99
  whole_number BACKUP_KEEP_DAYS "$backup_keep_days" 1 9999
  case "$backup_time" in
    [0-1][0-9]:[0-5][0-9] | 2[0-3]:[0-5][0-9]) ;;
    *) die "BACKUP_TIME must be HH:MM." ;;
  esac
  case "$backup_timezone" in
    '' | *[!A-Za-z0-9_+/-]*) die "BACKUP_TIMEZONE must be a time zone name." ;;
  esac
  # The key brought from another installation: here we only look at whether it has the shape
  # identifier:key. Whether the key itself works is said by the app on start, without showing it.
  case "${MASTER_KEY:-}" in
    '') ;;
    *[!A-Za-z0-9+/=_:-]* | *:*:* | :* | *:) die "MASTER_KEY must look like <id>:<base64 key>, as it was in the .env of the other installation." ;;
    *:*) ;;
    *) die "MASTER_KEY must look like <id>:<base64 key>, as it was in the .env of the other installation." ;;
  esac

  if [ "$https_port" = "443" ]; then app_url="https://$site"; else app_url="https://$site:$https_port"; fi
  master_key="${MASTER_KEY:-k1:$(random_base64 32)}"

  umask 077
  cat >.env <<EOF
# Configuration of this Mixto Lab installation. install.sh created it on $(date -u +%Y-%m-%d).
# It has secrets: do not upload it to any repository or copy it into the database backup.
SITE_ADDRESS='$site'
APP_URL='$app_url'
TLS_MODE='$tls_mode'
HTTP_PORT='$http_port'
HTTPS_PORT='$https_port'
INSTANCE_COUNT='$instance_count'
POSTGRES_PASSWORD='$(random_hex 24)'
AUTH_SECRET='$(random_base64 48)'
TICK_SECRET='$(random_base64 48)'
# Master key: encrypts the secrets stored in the database. Keep a copy OUTSIDE this
# machine and outside the backups: without it, a restored backup does not open those secrets.
MASTER_KEY='$master_key'
BACKUP_TIME='$backup_time'
BACKUP_TIMEZONE='$backup_timezone'
BACKUP_KEEP_DAYS='$backup_keep_days'
LOG_LEVEL='info'
EOF
  umask 022
  say "Created .env with new secrets."
else
  [ -z "${1:-}" ] || die ".env already exists: to change the address, edit SITE_ADDRESS and APP_URL in .env."
  # Before stopping anything: the new version says whether it would start with this configuration. It
  # is built with another tag, so the running image does not change if something fails.
  say "Checking the configuration with the new version (this can take a few minutes)..."
  MIXTO_IMAGE=mixto:check docker compose build app ||
    die "The new version could not be built: nothing was changed and the app keeps running."
  MIXTO_IMAGE=mixto:check docker compose run --rm --no-deps -T app node ops/check-config.mjs ||
    die "The new version does not accept this configuration (see above): nothing was changed and the app keeps running."
  # Updating: the app stops writing, the running version is backed up and only then is it changed.
  # We check whether the database exists, running or not: a stopped installation is backed up too.
  if [ -n "$(docker compose ps -a -q db 2>/dev/null)" ]; then
    say "Stopping the app and taking a backup before updating..."
    docker compose stop app scheduler
    docker compose up -d --wait db ||
      die "The database did not start, so there is no backup: nothing was changed."
    # No instance of the version that was running can stay alive: the new version takes it for granted
    # that none is left (docs/deployment/server.md, "Upgrading"; ADR 0064). This
    # installation's have just been stopped. First we look at which other containers reach the database:
    # an instance brought up by hand shows up there even if right now it has no open
    # connection. It is not stopped from here: it is named and whoever updates decides.
    others="$(other_containers)"
    case "$others" in
      "") ;;
      *"?"*)
        die "Could not check which containers can reach the database: nothing was changed. Start the app again with: docker compose up -d"
        ;;
      *)
        say "Error: another container can still reach the database: $(printf '%s' "$others" | tr '\n' ' ')" >&2
        say "If it is an instance of the app, it must not be running while this version starts." >&2
        say "Stop each one (docker stop <name>) and run ./install.sh again. Nothing was changed." >&2
        die "To keep the version that was running instead, start it again with: docker compose up -d"
        ;;
    esac
    # Then, the open sessions on the database: what is not a container of its networks (someone
    # who came in another way) and the query in progress that a stopped instance leaves. If any is
    # left, it does not go on and says which. It is not cut: a live instance would connect again.
    sessions="$(open_sessions)"
    case "${sessions%%|*}" in
      "" | *[!0-9]*)
        die "Could not check that nothing else is connected to the database: nothing was changed. Start the app again with: docker compose up -d"
        ;;
      0) ;;
      *)
        say "Error: something is still connected to the database: ${sessions#*|}" >&2
        say "Stop every instance of the app that is still running, also any started outside this" >&2
        say "installation, and run ./install.sh again. If they are all stopped, a session running a" >&2
        say "query is one they left: the database closes it when that query ends, so wait and run" >&2
        say "./install.sh again. Nothing was changed. To keep the version that was running instead," >&2
        die "start it again with: docker compose up -d"
        ;;
    esac
    already="$(ls -d backups/mixto-*-antes-de-actualizar 2>/dev/null || true)"
    docker compose run --rm --no-deps backup now antes-de-actualizar ||
      die "The backup before updating failed: nothing was changed. Start the app again with: docker compose up -d"
    # The one that was not there before. It is not looked for by order: we look at which one appeared.
    for candidate in backups/mixto-*-antes-de-actualizar; do
      [ -d "$candidate" ] || continue
      case "
$already
" in
        *"
$candidate
"*) ;;
        *) taken="$candidate" ;;
      esac
    done
  fi
fi

# The running version is noted in .env (and in each backup). If the new one does not start, the
# previous one is left: it is the one that is still in the database.
previous_version="$(sed -n "s/^MIXTO_VERSION='\(.*\)'$/\1/p" .env)"
new_version="$(version)"
set_env MIXTO_VERSION "$new_version"
# Backups carry the whole database, unencrypted: the folder is only for whoever administers.
mkdir -p backups
chmod 700 backups

say "Building and starting Mixto Lab (this can take a few minutes)..."
# Building and starting go separately to know, if something fails, whether the image of this version
# was built.
built=false
started=false
if docker compose build; then
  built=true
  if docker compose up -d --remove-orphans --wait; then started=true; fi
fi
if [ "$started" = false ]; then
  say "" >&2
  say "Mixto Lab did not start. Look at: docker compose logs" >&2
  if [ "$first_install" = false ]; then
    # Going back to the previous version (docs/deployment/restore.md): the database that was just
    # backed up carries a migration later than all of this code's, so the migration
    # refuses (ADR 0061). We look at the data, not at what the log says.
    going_back=false
    code_last="$(code_migration)"
    facts=""
    base_last=""
    if [ -n "$taken" ]; then
      facts="$(backup_facts)"
      base_last="$(migration_of "$facts" "${taken#backups/}")"
    fi
    case "$code_last:$base_last" in
      : | :* | *: | *[!0-9:]*) ;;
      *) [ "$base_last" -le "$code_last" ] || going_back=true ;;
    esac

    if [ -n "$taken" ] && [ -z "$base_last" ]; then
      # Without the record of the backup just taken there is no knowing whether this is going back: no
      # backup is named, rather than naming one that may not be it.
      [ -z "$previous_version" ] || set_env MIXTO_VERSION "$previous_version"
      say "The backups in deploy/server/backups could not be read to tell which one to restore." >&2
      say "Look at \"mixtoVersion\" in the manifest.json of each one (docs/deployment/restore.md)." >&2
    elif [ "$going_back" = true ] && [ "$built" = true ]; then
      # The image of this version was built and it is the one that will run on restoring: its version
      # stays noted, so that later backups say the version that is running.
      newer="a newer version"
      # If this was already run without restoring, the noted version is this same one: it is not named.
      if [ -n "$previous_version" ] && [ "$previous_version" != "$new_version" ]; then
        newer="a newer version ($previous_version)"
      fi
      say "That is expected when going back to an earlier version: the database was migrated by" >&2
      say "$newer, and this one ($new_version) refuses to run on it." >&2
      before="$(backup_of_version "$facts" "$new_version" "$code_last")"
      if [ -n "$before" ]; then
        say "To finish going back, restore the backup taken before that update:" >&2
        say "  ./restore.sh --replace backups/$before" >&2
      else
        say "No backup taken before an update was made by this version: none is named here." >&2
        say "Look at \"mixtoVersion\" in the manifest.json of each backup in deploy/server/backups," >&2
        say "check out that version and run ./install.sh again (docs/deployment/restore.md)." >&2
        say "To keep the newer version instead, check out that one and run ./install.sh." >&2
      fi
    else
      [ -z "$previous_version" ] || set_env MIXTO_VERSION "$previous_version"
      before="$(ls -d backups/mixto-*-antes-de-actualizar 2>/dev/null | tail -n 1)"
      say "To go back to the version that was running, follow docs/deployment/restore.md" >&2
      say "with the backup taken before this update: deploy/server/$before" >&2
    fi
  fi
  exit 1
fi

# shellcheck disable=SC1091
. ./.env
say ""
say "Mixto Lab is running at $APP_URL"
if [ "$first_install" = true ]; then
  say "Open $APP_URL/setup to create the owner and the first workspace."
  say ""
  say "IMPORTANT: copy MASTER_KEY from $(pwd)/.env to a safe place outside this machine."
  say "Backups do not include it, and without it they cannot open the stored secrets."
fi
