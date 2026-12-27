#!/bin/sh
# Lanza la compuerta de pruebas desde la copia de main (ADR 0119).
#
# Este archivo es el texto de `~/.mixto/compuerta.sh` (fuera del repo): lo usan el control local y
# el constructor. La compuerta se saca de los objetos de git de main con `git archive`, nunca del
# árbol que se prueba, así que un PR no puede cambiar la que lo revisa.
#
# Uso: compuerta.sh <árbol ya juntado con main> <revisión de main> [--pr N | --cuerpo archivo]
#                   [--declaracion archivo] [--guardar-en carpeta]
set -eu
arbol=${1:?Falta la carpeta del árbol que se prueba}
main=${2:?Falta la revisión de main (por ejemplo origin/main)}
shift 2

sha=$(git -C "$arbol" rev-parse --verify "$main^{commit}")
# Mientras main no traiga la compuerta no hay con qué probar. En cuanto la trae, es obligatoria: un
# PR no puede quitarla porque lo que cuenta es lo que hay en main, no en su árbol.
# La pregunta se le hace al árbol de main: si git no lo puede leer, `set -e` corta aquí en rojo, en
# vez de tomar una falla de lectura por «main no la trae».
trae=$(git -C "$arbol" ls-tree --name-only "$sha" -- scripts/compuerta/index.mjs)
if [ -z "$trae" ]; then
  echo "main todavía no trae la compuerta de pruebas: no corre."
  exit 0
fi

copia=$(mktemp -d "${TMPDIR:-/tmp}/compuerta-main.XXXXXX")
trap 'rm -rf "$copia"' EXIT
git -C "$arbol" archive "$sha" scripts/compuerta | tar -x -C "$copia"

# La compuerta corre de fondo y aquí se la espera: así una señal a este guion (el control que se
# corta) llega de inmediato y se le pasa a ella, que mata lo que lanzó y borra sus árboles. Con la
# compuerta en primer plano, `sh` no atiende la señal hasta que ella termina sola. `$compuerta` es
# un hijo de este guion que todavía no se esperó: su número no pudo pasar a otro proceso.
node "$copia/scripts/compuerta/index.mjs" --arbol "$arbol" --main "$sha" "$@" &
compuerta=$!
cortar() {
  trap - INT TERM HUP
  kill -TERM "$compuerta" 2>/dev/null || true
  wait "$compuerta" 2>/dev/null || true
  exit 130
}
trap cortar INT TERM HUP
# Sin `set -e` en esta espera: si la corta una señal, tiene que correr `cortar` antes de salir.
codigo=0
wait "$compuerta" || codigo=$?
exit "$codigo"
