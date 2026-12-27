# 0076. El `override` vuelve a estar vigilado: `pnpm-workspace.yaml` se lee con cierre

Fecha: 2026-11-20. Estado: aceptada, revisada (frontera F1-1).

Otros pendientes (graves de la revisión de frontera F1-1). Toca `scripts/check-supply.mjs`, que
vigila la cadena de dependencias (ADR 0049, regla 1).

## Qué estaba mal

1. Otro cambio movió el `override` de `package.json` a `pnpm-workspace.yaml`, que es
   donde pnpm 10.28 lo lee. `check:supply` seguía mirando solo `package.json`: un `override` con
   rango (`^0.25.0`) en el archivo nuevo pasaba en verde. La regla 1 del ADR 0049 quedaba sin
   cubrir justo en el sitio donde pnpm aplica el valor.
2. En `package.json`, `pkg.pnpm?.overrides ?? pkg.overrides` miraba solo el primero de los dos
   sitios que existieran, y no miraba `resolutions`, que pnpm también lee.
3. La entrada de la tarea 16 en el registro interno había perdido el encabezado
   `### Revisión` y la primera línea del párrafo. Se restauró copiándolos de `b70324b`.

## Decisión

`check:supply` revisa `pnpm-workspace.yaml` con un lector propio, sin dependencia nueva (una
dependencia nueva cambia `pnpm-lock.yaml`, y el lector necesario es chico).

**Cómo se lee.** `parseWorkspaceYaml` entiende solo lo que ese archivo usa: mapas por sangría,
listas con guion, claves y valores con comillas simples o dobles o sin ellas, y comentarios (de
línea o al final). **Lo que no entiende lo rechaza con un error y el control falla**: llaves o
corchetes en línea, anclas y alias, bloques `|` y `>`, etiquetas, tabuladores, valores en varias
líneas, claves repetidas, comillas sin cerrar, elementos de lista anidados. Por eso es robusto
ante un cambio de forma del YAML: nunca interpreta mal en silencio. Una forma nueva rompe el
control (rojo, con el número de línea), no lo deja ciego. Los comentarios y las comillas no
cambian lo que se lee.

**Qué se exige.**

- `overrides`, `catalog` y cada catálogo de `catalogs`: toda versión debe ser exacta (la misma
  regla de siempre, `EXACT_SEMVER`). El mensaje dice el archivo, el campo, el paquete y lo que
  encontró.
- Cualquier otro campo de primer nivel falla con "no está revisado por check:supply", salvo
  `packages` y las listas de compilaciones (`onlyBuiltDependencies`, `ignoredBuiltDependencies`,
  `neverBuiltDependencies`), que no fijan versiones. Así un campo nuevo que pnpm aplique
  (`patchedDependencies`, `packageExtensions`, etc.) no pasa sin que alguien lo revise y lo
  agregue al control.
- En `package.json` se miran los tres sitios que pnpm lee: `pnpm.overrides`, `overrides` y
  `resolutions`, todos, no el primero que exista.

## Qué se supone y qué pasa si falla

Se supone que `pnpm-workspace.yaml` seguirá siendo simple. Si deja de serlo, el control se pone
rojo y pide revisarlo; no pierde ni corrompe datos. El costo es que un campo legítimo nuevo
exige tocar `check-supply.mjs`: es el propósito.

## Para las tareas que siguen

- Quien agregue un campo a `pnpm-workspace.yaml` lo agrega también a `check-supply.mjs` (a
  `WORKSPACE_PLAIN_KEYS` si no fija versiones, o con su regla si las fija) y a su prueba.
- Si la forma del archivo crece mucho (anclas, listas anidadas), conviene pasar a una biblioteca
  de YAML fijada en el lock, con aviso al equipo por el cambio de `pnpm-lock.yaml`.
