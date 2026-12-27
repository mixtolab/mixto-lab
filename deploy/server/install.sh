#!/bin/sh
# Instala o actualiza Mixto Lab en modo servidor, en una máquina con Docker. Un solo comando:
#
#   ./install.sh bi.ejemplo.test        primera vez: crea .env con secretos nuevos y levanta todo
#   ./install.sh                        después: actualiza a la versión de esta copia del código
#
# La primera vez, si ya tienes la llave maestra de una instalación anterior (para restaurar un
# respaldo), pásala así:  MASTER_KEY='k1:...' ./install.sh bi.ejemplo.test
#
# Variables que se pueden dar la primera vez (después se cambian en .env):
#   TLS_MODE=internal       certificado de una autoridad propia, para redes internas o pruebas
#   HTTP_PORT, HTTPS_PORT   puertos de esta máquina (80 y 443 por defecto)
#   INSTANCE_COUNT          instancias de la app (2 por defecto)
#   BACKUP_TIME             hora del respaldo diario, HH:MM (03:00 por defecto)
#   BACKUP_TIMEZONE         zona de esa hora (UTC por defecto)
#
# Al actualizar, primero arma la versión nueva y le pregunta si arrancaría con esta configuración.
# Recién entonces detiene la app, comprueba que ningún otro contenedor alcance la base y
# que nada más siga conectado a ella, respalda con la etiqueta "antes-de-actualizar" y recién
# después cambia la versión. Si la versión nueva falla, docs/despliegue/restaurar.md dice cómo
# volver a la anterior. Volver es correr esto mismo con el código anterior: la migración se niega
# sobre la base que dejó la versión nueva, y el guion dice qué respaldo restaurar.
set -eu

cd "$(dirname "$0")"

say() { printf '%s\n' "$*"; }
die() {
  say "Error: $*" >&2
  exit 1
}

command -v docker >/dev/null 2>&1 || die "Docker is not installed."
docker compose version >/dev/null 2>&1 || die "Docker Compose (docker compose) is not available."

# Valores al azar. Solo se usan /dev/urandom y herramientas básicas del sistema.
random_base64() { head -c "$1" /dev/urandom | base64 | tr -d '\n'; }
random_hex() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }

version() {
  if command -v git >/dev/null 2>&1 && git rev-parse --verify -q HEAD >/dev/null 2>&1; then
    git rev-parse --short=12 HEAD
  else
    echo unknown
  fi
}

# La fecha de la última migración que trae esta copia del código, leída de su diario. Solo con
# herramientas básicas: en la máquina no tiene por qué haber node.
code_migration() {
  tr ',{' '\n\n' <../../packages/db/drizzle/meta/_journal.json 2>/dev/null |
    sed -n 's/.*"when"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' | sort -n | tail -n 1
}

# Lo que anota la ficha (manifest.json) de cada respaldo de antes de actualizar, una línea por
# respaldo: carpeta|versión que lo hizo|última migración. Se lee por el servicio de respaldo, que
# es quien los escribe: en una máquina Linux esas carpetas son de su usuario y quien corre este
# guion puede no tener permiso para abrirlas.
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

# Quién sigue conectado a la base, fuera de esta consulta y de los respaldos (pg_dump y psql):
# una línea "cuántas|cuáles". Vacía si no se pudo preguntar. Una sesión con una consulta en curso
# puede ser de una instancia ya detenida: la base no nota que el cliente se fue hasta que la
# consulta termina.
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

# Los contenedores que están en las redes de la base y no son de esta instalación: uno por línea.
# La base no abre ningún puerto hacia afuera (compose.yaml): le llega quien está en una de sus
# redes de Docker. Ahí pueden estar la base, el proxy y el respaldo de esta instalación; cualquier
# otro contenedor andando cuenta: una instancia de la app levantada a mano (`docker compose run`,
# `docker run --network`), tenga o no una conexión abierta en este momento. No depende del
# instante en que se mira, que es lo que le falta a open_sessions: una instancia sin tráfico suelta
# sus conexiones a los diez segundos. Si no se pudo preguntar, contesta "?".
#
# Lo que no lista: lo que corre en la máquina misma fuera de esas redes (un proceso del anfitrión,
# o un contenedor con `--network host`), que en Linux también llega a la dirección interna de la
# base. Para eso queda open_sessions, que solo ve a quien tiene una conexión abierta.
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

# De las líneas de backup_facts ($1), la última migración que anota el respaldo $2.
migration_of() {
  printf '%s\n' "$1" | while IFS='|' read -r fact_name _ fact_migration; do
    [ "$fact_name" = "$2" ] || continue
    printf '%s' "$fact_migration"
  done
}

# De las líneas de backup_facts ($1), el respaldo más nuevo que hizo la versión $2 y que no trae
# ninguna migración posterior a $3. Los nombres llevan la fecha, así que van en orden.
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

# Cambia (o agrega) una variable en .env sin tocar las demás.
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
# El respaldo que toma esta corrida antes de cambiar nada, si toma uno.
taken=""
if [ ! -f .env ]; then
  first_install=true
  site="${1:-${SITE_ADDRESS:-}}"
  [ -n "$site" ] || die "Give the address of the app the first time: ./install.sh bi.example.test"
  case "$site" in
    *[!A-Za-z0-9.-]*) die "The address may only have letters, digits, dots and hyphens. A port other than 443 goes in HTTPS_PORT." ;;
  esac

  # Lo que se puede dar la primera vez se revisa antes de escribirlo: un valor mal puesto se
  # dice aquí, con su nombre, y no queda en .env.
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
  # La llave que se trae de otra instalación: aquí solo se mira que tenga la forma
  # identificador:llave. Si la llave misma sirve lo dice la app al arrancar, sin mostrarla.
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
# Configuración de esta instalación de Mixto Lab. La creó install.sh el $(date -u +%Y-%m-%d).
# Tiene secretos: no la subas a ningún repositorio ni la copies al respaldo de la base.
SITE_ADDRESS='$site'
APP_URL='$app_url'
TLS_MODE='$tls_mode'
HTTP_PORT='$http_port'
HTTPS_PORT='$https_port'
INSTANCE_COUNT='$instance_count'
POSTGRES_PASSWORD='$(random_hex 24)'
AUTH_SECRET='$(random_base64 48)'
TICK_SECRET='$(random_base64 48)'
# Llave maestra: cifra los secretos guardados en la base. Guarda una copia FUERA de esta
# máquina y fuera de los respaldos: sin ella, un respaldo restaurado no abre esos secretos.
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
  # Antes de detener nada: la versión nueva dice si arrancaría con esta configuración. Se
  # arma con otra etiqueta, así que la imagen que corre no cambia si algo falla.
  say "Checking the configuration with the new version (this can take a few minutes)..."
  MIXTO_IMAGE=mixto:check docker compose build app ||
    die "The new version could not be built: nothing was changed and the app keeps running."
  MIXTO_IMAGE=mixto:check docker compose run --rm --no-deps -T app node ops/check-config.mjs ||
    die "The new version does not accept this configuration (see above): nothing was changed and the app keeps running."
  # Actualizar: la app deja de escribir, se respalda la versión que corre y recién se cambia.
  # Se mira si la base existe, corra o no: una instalación detenida también se respalda.
  if [ -n "$(docker compose ps -a -q db 2>/dev/null)" ]; then
    say "Stopping the app and taking a backup before updating..."
    docker compose stop app scheduler
    docker compose up -d --wait db ||
      die "The database did not start, so there is no backup: nothing was changed."
    # Ninguna instancia de la versión que corría puede seguir viva: la versión nueva da por hecho
    # que no queda ninguna (docs/despliegue/servidor.md, "Actualizar"; ADR 0064). Las de esta
    # instalación se acaban de detener. Primero se mira qué otros contenedores alcanzan la base:
    # una instancia levantada a mano aparece ahí aunque en este momento no tenga ninguna conexión
    # abierta. No se detiene desde aquí: se dice cuál es y lo decide quien actualiza.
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
    # Después, las sesiones abiertas en la base: lo que no es un contenedor de sus redes (alguien
    # que entró por otro lado) y la consulta en curso que deja una instancia ya detenida. Si queda
    # alguna, no se sigue y se dice cuál. No se corta: una instancia viva se volvería a conectar.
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
    # El que no estaba antes. No se busca por orden: se mira cuál apareció.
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

# La versión que corre queda anotada en .env (y en cada respaldo). Si la nueva no arranca, se
# deja la anterior: es la que sigue en la base.
previous_version="$(sed -n "s/^MIXTO_VERSION='\(.*\)'$/\1/p" .env)"
new_version="$(version)"
set_env MIXTO_VERSION "$new_version"
# Los respaldos traen la base entera, sin cifrar: la carpeta es solo para quien administra.
mkdir -p backups
chmod 700 backups

say "Building and starting Mixto Lab (this can take a few minutes)..."
# Construir y levantar van por separado para saber, si algo falla, si la imagen de esta versión
# quedó hecha.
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
    # Volver a la versión anterior (docs/despliegue/restaurar.md): la base que se acaba de
    # respaldar trae una migración posterior a todas las de este código, así que la migración
    # se niega (ADR 0061). Se mira en los datos, no en lo que diga el registro.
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
      # Sin la ficha del respaldo recién tomado no se sabe si esto es una vuelta atrás: no se
      # nombra ningún respaldo, antes que nombrar uno que puede no ser.
      [ -z "$previous_version" ] || set_env MIXTO_VERSION "$previous_version"
      say "The backups in deploy/server/backups could not be read to tell which one to restore." >&2
      say "Look at \"mixtoVersion\" in the manifest.json of each one (docs/despliegue/restaurar.md)." >&2
    elif [ "$going_back" = true ] && [ "$built" = true ]; then
      # La imagen de esta versión quedó hecha y es la que va a correr al restaurar: su versión
      # se queda anotada, para que los respaldos de después digan la versión que corre.
      newer="a newer version"
      # Si ya se corrió esto sin restaurar, la versión anotada es esta misma: no se nombra.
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
        say "check out that version and run ./install.sh again (docs/despliegue/restaurar.md)." >&2
        say "To keep the newer version instead, check out that one and run ./install.sh." >&2
      fi
    else
      [ -z "$previous_version" ] || set_env MIXTO_VERSION "$previous_version"
      before="$(ls -d backups/mixto-*-antes-de-actualizar 2>/dev/null | tail -n 1)"
      say "To go back to the version that was running, follow docs/despliegue/restaurar.md" >&2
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
