# 0165. Las pruebas van sin caché de turbo

Fecha: 2026-11-26. Estado: aceptada, revisada. Arreglo (G1 de la revisión de la frontera
F2-1). Reemplaza la entrada que otro cambio puso en `packages/core/turbo.json` (ADR 0149).

## Contexto

Turbo guarda el resultado de una tarea y lo repite mientras no cambien sus entradas declaradas. Una
prueba puede leer cualquier archivo del repo. Cuando lee uno que no está entre sus entradas, un
cambio en ese archivo sale verde desde la caché sin que la prueba corra. Pasaba con
`apps/chart-gallery/src/apart.test.ts` (lee el código de los paquetes) y con
`apps/web/src/verificar-mixto.test.ts` (lee `.claude/skills/verificar-mixto/`). Otro cambio había
declarado a mano su archivo, y las otras dos siguieron.

## Decisión

`"cache": false` en la tarea `test` del `turbo.json` de la raíz. La revisión lo extendió a `typecheck`
y `build` (ver «Cambios de la revisión»). Se sacan las dos declaraciones por paquete que ya no hacen falta:
`packages/core/turbo.json` (la de otro cambio) y `packages/connector-plantilla/turbo.json` (propuesta:
también apagaba a mano la caché de sus pruebas).

`scripts/turbo-pruebas.test.mjs` (propuesta) lo comprueba con turbo de verdad
(`turbo run test --dry=json`): cada paquete con script `test` está en el plan y su tarea resuelve
`cache: false`. Así da rojo si se quita la línea, si el `turbo.json` de un paquete la vuelve a
encender o si el de la raíz suma un `paquete#test` sin ella. También exige que `pnpm test` le pida
a turbo solo la tarea `test`. Corre con `node --test`, que no pasa por la caché.

## Por qué no una comprobación de entradas

La otra forma era un guion en `pnpm lint` que exigiera declarar cada lectura de fuera del paquete.
No quita la clase, porque mirando el texto no ve:

- una ruta que se arma en marcha: `apart.test.ts` recorre `packages/` con `readdirSync` y lee lo que
  encuentra;
- lo que lee un ayudante fuera de las pruebas, o un proceso hijo: `huellaDeFuentes`
  (`apps/web/e2e/verificar/instancia.ts`) pide a `git ls-files` la lista de lo que lee;
- lo que no es un archivo: las variables de `passThroughEnv` no entran al hash, así que un resultado
  hecho sin un servicio se podía repetir con él puesto (ADR 0107).

Con las pruebas sin caché las tres dejan de importar, así que no se suma además la comprobación.

## Lo que cuesta

Medido el 26-nov-2026 sobre main en `044fe039` (antes de juntar la tarea 25, otro cambio, que suma
`packages/ui`), en un Mac de 12 núcleos compartido con otros hilos, **una corrida de cada
una**, dentro del turno (`lockf -k ~/.mixto/ci-local.turno /usr/bin/time -p <comando>`, así que la
espera del turno no cuenta), con `TURBO_CACHE_DIR` en una carpeta propia y vacía al empezar. La
carga de la máquina varió mucho entre corridas (`uptime`, de 6 a 65): sirven para el tamaño de la
diferencia, no para el segundo exacto. «Total» es el `real` de `time`; «turbo», su línea `Time:`;
«de la caché», su línea `Cached:` (cuenta también `typecheck`).

| Caso                       | Comando                                                                                   | Con caché (main)                      | Pruebas sin caché                  |
| -------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------- |
| En frío                    | `pnpm test` con `TURBO_FORCE=true`; sin caché, `pnpm turbo run test` con la carpeta vacía | total 261,5 s; turbo 2m4s; 0 de 29    | turbo 2m17s; 0 de 29               |
| Repetida sin cambios       | `pnpm test`                                                                               | total 154,9 s; turbo 20,0 s; 27 de 29 | total 276,8 s; turbo 2m8s; 9 de 29 |
| Cambio en `packages/core`  | `pnpm turbo run test`                                                                     | turbo 2m10s; 0 de 29                  | turbo 2m10s; 0 de 29               |
| Cambio en `packages/agent` | `pnpm turbo run test --continue`                                                          | turbo 1m28s; 25 de 29                 | no se midió                        |

El resto de `pnpm test` son las pruebas de guiones (`node --test`), que nunca tuvieron caché: 137 s y
148 s según su línea `duration_ms` en la corrida en frío y en la repetida sin caché de pruebas.

En resumen: repetir `pnpm test` sin cambios cuesta unos dos minutos más (154,9 s contra 276,8 s).
Al cambiar `core` no cambia nada. Un cambio que toca pocos paquetes pierde menos: con el de `agent`
la caché dejaba la parte de turbo en 1m28s, y sin ella correr todas las pruebas tomó entre 2m8s y
2m17s en las otras corridas (ese caso no se midió). El control local ya corre sin caché
(`TURBO_FORCE=true` en `~/.mixto/ci-local.sh`).

## Comprobado

Con la caché caliente, también sobre `044fe039`:

- Con el `turbo.json` de main, el comentario `// chart-gallery` en `packages/agent/src/index.ts` deja
  `chart-gallery:test` en `cache hit` y `pnpm turbo run test --continue` termina en 0. Con
  `.claude/skills/verificar-mixto/SKILL.md` vacío, `web:test` queda en `cache hit` y también termina
  en 0.
- Una tercera prueba de mentira en `packages/reference-data`, que arma en marcha la ruta de un
  archivo de `docs/`: con el `turbo.json` de main, al cambiar el archivo da `cache hit` y verde.
- Con la decisión, las tres roturas a la vez y `pnpm test --continue`: sale 1 y fallan
  `chart-gallery`, `web` y `reference-data`, una prueba cada uno, por su aserción. La prueba de
  mentira se borró después; nadie la declaró.
- La guarda: sin la línea de la raíz lista las tareas con caché; con `"cache": true` en
  `packages/query/turbo.json`, o con una entrada `@mixto/db#test` sin la línea en la raíz, nombra esa
  tarea; con `pnpm test` pidiendo `turbo run test typecheck` falla; y si su filtro deja de encontrar
  las tareas, falla en vez de pasar con una lista vacía.

## Qué se supone, y qué pasa si falla

- **Que `"cache": false` impide que turbo repita un resultado.** Lo comprueban las roturas de
  arriba contra turbo 2.11.11, la versión del repo.
- **Que `pnpm test` llega a las pruebas por turbo.** La guarda exige que pida solo la tarea `test`.
  Desde la revisión exige además que ninguna tarea de turbo use la caché, también una que corra
  pruebas y llegue por un `dependsOn`.
- Si algo de esto falla, lo peor es un verde de caché en la copia de quien desarrolla; no se pierden
  datos, y el control local sigue corriendo sin caché.

## Para las tareas que siguen

- Una prueba nueva puede leer cualquier archivo del repo sin declarar nada. No se agrega
  `"cache": true` a ninguna tarea en ningún `turbo.json`.
- Las entradas de `apps/web/turbo.json` (ADR 0081) ya no deciden si una tarea corre. Se dejan:
  `scripts/turbo-conectores.test.mjs` exige que el hash de cada tarea cambie con los conectores.
- Si los dos minutos llegan a pesar, lo que corta tiempo sin volver a la clase es filtrar a mano
  mientras se trabaja (`pnpm turbo run test --filter=<paquete>`) y correr todo al final.

## Cambios de la revisión

Revisión (Opus 5.5, 26-nov-2026). Las mediciones son de una corrida cada una, dentro del
turno, con `TURBO_CACHE_DIR` propio, y con la máquina compartida (`uptime`, de 6 a 16).

- **`typecheck` y `build` tenían el mismo hueco, y ahora también van con `"cache": false`.** Todos
  los `tsconfig.json` extienden `tsconfig.base.json` de la raíz, y ningún paquete lo declara. Se
  cambió la base con `"noPropertyAccessFromIndexSignature": true`. Primero se corrió
  `turbo run typecheck --filter=@mixto/core`. La segunda corrida dio `cache hit` y salida 0; con
  `--force` dio rojo (TS4111). Con la base cambiada, ninguna de las 22 tareas `typecheck` y `build`
  cambió de hash (`--dry=json`). Con `build` pasó lo mismo. Con la configuración de otro cambio, `pnpm build`
  repetido con la base cambiada dio `cache hit` en la app y en la galería, y salida 0. Con
  `--force` dio rojo: el `next build` de la app revisa los tipos con esa base (TS4111). A `build` se le quitó `outputs`, que sin caché no se usa. Con el arreglo, la misma
  rotura da rojo en la segunda corrida.
- **La guarda miraba solo la tarea `test`.** Quedaba en verde en dos casos. Uno: una tarea
  `test:unit` con caché que corre las pruebas y llega por `dependsOn` a una `test` sin caché. Otro:
  un `typecheck` con caché que corre `vitest`. Ahora exige que toda tarea que nombra algún
  `turbo.json` resuelva `cache: false` en el plan de turbo. Cuenta el de la raíz, también con
  entradas `paquete#tarea`, y el de cada paquete. Exige además que el plan traiga cada paquete que
  tiene ese script. Contra el `turbo.json` de otro cambio da rojo y lista 22 tareas con caché. También da
  rojo con cada uno de estos cambios:
  - la tarea `test:unit` de arriba;
  - `"cache": true` en el `typecheck` de un paquete;
  - `build` sin la línea;
  - un `turbo.jsonc`, que turbo también lee y que la lista de tareas no miraría.
- **`--cache=local:rw` y `TURBO_CACHE=local:rw` no vuelven a encender la caché** de una tarea con
  `"cache": false`. En turbo 2.11.11 dieron `cache bypass` las dos veces, en dos corridas seguidas.
- **El costo de sumar `typecheck` y `build` es chico:**
  - `pnpm typecheck` completo tarda de 4 a 6 s sin caché.
  - `pnpm build` repetido sin cambios pasa de 0,7 s a 7,0 s. En frío tarda 13,0 s.
  - `pnpm test` repetido sin cambios:
    - con la configuración de otro cambio: 277,0 s (turbo 2m12,8s; 10 de 31 de la caché, todas de
      `typecheck`). Se reproduce lo de arriba.
    - con la de la revisión: 258,0 s (turbo 1m58,3s; 0 de 31).

  La diferencia entre las dos es la carga de la máquina, no el arreglo.
- **La mitad de `pnpm test` son las pruebas de guiones** (`node --test`, de 136 a 144 s), que nunca
  tuvieron caché.
- **Recuperar la caché de `test` sin volver a la clase** pide saber qué lee de verdad cada prueba:
  también los procesos hijos (`git ls-files`) y lo que no es un archivo (`passThroughEnv`). En macOS
  eso pide rastrear el sistema de archivos con permisos de administrador, o envolver `fs` y
  `child_process` en cada suite. No se hace: es una tarea propia, y lo que gana es como mucho la
  parte de turbo (unos dos minutos).
