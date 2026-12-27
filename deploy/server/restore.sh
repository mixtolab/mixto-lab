#!/bin/sh
# Restaura un respaldo hecho por backup.sh en esta instalación (modo servidor).
#
#   ./restore.sh backups/mixto-20261118T030000Z            en una instalación limpia
#   ./restore.sh --replace backups/mixto-...-antes-de-actualizar
#                                                         reemplaza lo que haya (volver atrás)
#
# Antes: la instalación tiene que existir (./install.sh) y su .env tiene que tener la MISMA
# MASTER_KEY con que se hizo el respaldo. La guía completa está en docs/despliegue/restaurar.md.
#
# Qué hace:
#   1. Comprueba las huellas del respaldo y que no venga de una versión más nueva que esta.
#   2. Sin --replace, se niega si la base ya tiene personas: no pisa una instalación en uso.
#   3. Detiene la app, el programador, el respaldo diario y el proxy: nadie escribe ni entra.
#   4. Carga el respaldo en una base aparte y deja los archivos en una carpeta aparte. Si algo
#      falla hasta aquí, no cambió nada: lo que había sigue intacto.
#   5. Recién entonces cambia la base y los archivos por los del respaldo.
#   6. Arranca solo la app, sin proxy ni programador (la migración lleva la base a esta
#      versión), y comprueba que la llave maestra abre lo guardado. Si abre, levanta todo. Si
#      no abre, deja todo detenido y lo dice: nadie llegó a usar la app con la llave equivocada.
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

[ -f .env ] || die "This installation has no .env. Run ./install.sh first, with the MASTER_KEY of the backup (see docs/despliegue/restaurar.md)."
for file in database.dump files.tar.gz manifest.json SHA256SUMS; do
  [ -f "$source_dir/$file" ] || die "The backup is incomplete: $file is missing."
done

say "Checking the backup..."
(cd "$source_dir" && sha256sum -c --quiet SHA256SUMS) ||
  die "The backup does not match its SHA256SUMS: it is damaged or was changed."

backup_migration="$(sed -n 's/.*"lastMigrationAt":\([0-9]*\).*/\1/p' "$source_dir/manifest.json")"
backup_version="$(sed -n 's/.*"mixtoVersion":"\([^"]*\)".*/\1/p' "$source_dir/manifest.json")"
[ -n "$backup_migration" ] || die "The backup manifest has no lastMigrationAt."

# La última migración que trae esta versión del código, leída de la propia imagen.
code_migration="$(docker compose run --rm --no-deps -T --entrypoint node migrate -e '
  const journal = JSON.parse(require("node:fs").readFileSync("drizzle/meta/_journal.json", "utf8"));
  process.stdout.write(String(Math.max(...journal.entries.map((e) => e.when))));
')"
# Si no se pudo leer, no se sigue: una comparación con algo que no es un número no avisa.
case "$code_migration" in
  '' | *[!0-9]*) die "Could not read the migrations of this version of Mixto Lab. Run ./install.sh first." ;;
esac
if [ "$backup_migration" -gt "$code_migration" ]; then
  die "The backup comes from a newer version of Mixto Lab ($backup_version). Check out that version and run ./install.sh before restoring."
fi

docker compose up -d --wait db
psql_db() { docker compose exec -T db psql -v ON_ERROR_STOP=1 -U mixto "$@"; }
# Corre una orden como administrador sobre el volumen de archivos de la instalación.
in_files() { docker compose run --rm --no-deps -T --user root --entrypoint sh app -c "$1"; }

# La base puede no estar si una restauración anterior se cortó justo al cambiarla.
accounts=0
if [ "$(psql_db -d postgres -Atc "select count(*) from pg_database where datname = 'mixto'")" = "1" ]; then
  accounts="$(psql_db -d mixto -Atc "select case when to_regclass('public.user') is null then 0 else (select count(*) from \"user\") end")"
fi
if [ "$accounts" -gt 0 ] && [ "$replace" = false ]; then
  die "This installation is in use ($accounts accounts). To replace everything with the backup, run again with --replace."
fi

say "Stopping Mixto Lab..."
docker compose stop app scheduler backup proxy

# Hasta el cambio de más abajo, una falla deja la instalación como estaba.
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
# En la carpeta de temporales del almacén: la app no la ve y el respaldo no la copia.
in_files "rm -rf /data/files/$STAGING && mkdir -p /data/files/$STAGING && tar -xzf - -C /data/files/$STAGING" \
  <"$source_dir/files.tar.gz" || give_up "The files of the backup could not be unpacked."

say "Replacing the database and the files..."
psql_db -d postgres -q -c "drop database if exists mixto with (force)" -c "alter database $SCRATCH_DB rename to mixto"
in_files "cd /data/files &&
  find . -mindepth 1 -maxdepth 1 ! -name .tmp -exec rm -rf {} + &&
  find $STAGING -mindepth 1 -maxdepth 1 -exec mv {} . \\; &&
  rm -rf $STAGING && chown -R node:node ." </dev/null

say "Starting the app to check the master key..."
# Solo la app (y antes su migración). Sin proxy no llega nadie de afuera, y sin programador
# nadie sella nada: si la llave no corresponde, no alcanzó a usarse.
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
