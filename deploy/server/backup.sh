#!/bin/sh
# Respaldo de una instalación de Mixto Lab en modo servidor. Corre dentro del servicio `backup` del
# compose, sobre la imagen de Postgres (trae pg_dump de la misma versión que la base).
#
#   mixto-backup loop             respalda una vez al día, desde la hora BACKUP_TIME
#   mixto-backup now [etiqueta]   respalda ya y termina (la etiqueta va en el nombre)
#
# Cada respaldo es una carpeta /backups/mixto-<fecha UTC>[-etiqueta] con:
#   database.dump   la base completa (pg_dump, formato propio de Postgres)
#   files.tar.gz    la carpeta de archivos de la instalación, sin restos de escrituras cortadas
#   manifest.json   versión de la app, última migración aplicada y fecha
#   SHA256SUMS      huellas de los tres archivos, para comprobar la copia antes de restaurar
#
# La carpeta se arma con otro nombre y se renombra al final: o está completa o no está.
# La llave maestra NO va en el respaldo: se guarda aparte (ver docs/despliegue/restaurar.md).
#
# El respaldo no va cifrado y trae la base entera (correos, huellas de contraseñas, sesiones):
# sus carpetas y archivos quedan con permiso solo para quien administra la máquina.
set -eu
umask 077

BACKUP_DIR="${BACKUP_DIR:-/backups}"
FILES_DIR="${FILES_DIR:-/data/files}"
BACKUP_TIME="${BACKUP_TIME:-03:00}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
# Cada cuánto mira la hora y cuánto espera para reintentar un respaldo diario que falló.
BACKUP_CHECK_SECONDS=20
BACKUP_RETRY_SECONDS=600
MIXTO_VERSION="${MIXTO_VERSION:-unknown}"

log() {
  # Una línea JSON por evento, como el resto de la instalación. Los valores son fijos o vienen
  # de este script: no llevan comillas que haya que escapar.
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

# Cualquier orden que falle detiene el respaldo (`set -e`) y la carpeta a medias no se publica.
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

  # Una sola foto de la base, aunque la app siga escribiendo.
  pg_dump --format=custom --no-owner --no-privileges --file="$work/database.dump"
  # Una base recién creada, antes de su primera migración, todavía no tiene esa tabla.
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

# Borra los respaldos diarios más viejos que BACKUP_KEEP_DAYS. Los que llevan etiqueta (por
# ejemplo, los de antes de actualizar) se quedan: los borra quien los pidió.
prune() {
  find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name 'mixto-*Z' \
    -mtime "+$((BACKUP_KEEP_DAYS - 1))" | while read -r old; do
    rm -rf "$old"
    log info backup.pruned ",\"backup\":\"$(basename "$old")\""
  done
  # Restos de un respaldo que se cortó (el contenedor se detuvo a mitad).
  find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '.partial-*' -mmin +60 \
    -exec rm -rf {} +
}

mkdir -p "$BACKUP_DIR"

case "${1:-loop}" in
  now)
    shift
    # Corre directo, no dentro de un `if`: ahí el intérprete deja de detenerse ante una orden
    # que falla (aunque esté `set -e`) y un respaldo con la base a medias quedaría como bueno.
    # Si falla, se borra la carpeta a medias y se anota.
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
    # El respaldo del día se hace en la primera mirada desde la hora BACKUP_TIME en adelante,
    # no solo en ese minuto exacto: si la máquina o el servicio estaban detenidos a esa hora,
    # se hace al volver. El día queda anotado recién cuando el respaldo sale bien; si falla
    # (la base se estaba reiniciando, el disco se llenó), se reintenta a los diez minutos.
    marker="$BACKUP_DIR/.last-daily"
    due_from="1${BACKUP_TIME%:*}${BACKUP_TIME#*:}"
    while true; do
      today="$(date +%Y-%m-%d)"
      if [ "1$(date +%H%M)" -ge "$due_from" ] && [ "$(cat "$marker" 2>/dev/null || true)" != "$today" ]; then
        # En un proceso aparte, por lo mismo que arriba: que una falla lo detenga.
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
