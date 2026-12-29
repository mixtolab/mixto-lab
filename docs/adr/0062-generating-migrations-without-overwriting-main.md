# 0062. Generar migraciones con un número libre y sin pisar las de main

Fecha: 2026-11-20. Estado: aceptada, revisada (frontera F1-1). Arreglo (N2). Lo marcado como
propuesta no estaba pedido.

## Qué pasaba

drizzle-kit 0.31.11 numera la migración nueva con el `idx` de la última entrada del diario más
uno (`writeResult`, `prepareMigrationMetadata`) y escribe el `.sql`, la foto de `meta/` y el
diario con `writeFileSync`, sin mirar si el archivo ya existe. El diario de main tiene saltos en
los nombres (no hay `0022`; la entrada 21 es `0027`), así que el número que sale puede ser:

- uno que ya existe: `0021_<nombre>.sql` junto a `0021_query_jobs.sql`, y se **pisa
  `meta/0021_snapshot.json`** (le pasó a otro cambio); o
- uno libre pero menor que el de la última foto (hoy `0022`, con `0027_snapshot.json` ya hecha):
  drizzle-kit toma como "la anterior" la última foto por orden de nombre, así que la generación
  siguiente compararía contra la foto equivocada y saldría un diff errado.

Ninguna comprobación detenía la foto pisada: el ADR 0048 deja que cambien las fotos viejas, así
que `check-migrations-fixed.mjs` no las mira.

## Decisión

**Un guion del repo que envuelve a drizzle-kit** (`scripts/generate-migration.mjs`, que corre
`pnpm --filter @mixto/db db:generate [--name <nombre>] [--custom]`), no la opción
`migrations.prefix`. Razón: `prefix` solo ofrece prefijos fijos (`index`, `timestamp`, `supabase`,
`unix`, `none`); ninguno es "el siguiente al mayor que existe", y ninguno cambia que drizzle-kit
escribe sin mirar. Ni `index` (el `idx`) ni la fecha resuelven las dos fallas de arriba. Solo
código propio puede asegurar el número y el "no pisar".

Qué hace el guion:

1. Corre drizzle-kit sobre una **copia** de la carpeta de migraciones (en el directorio
   temporal), pasándole la copia por `MIXTO_MIGRATIONS_OUT`, que `drizzle.config.ts` lee. El
   esquema y el dialecto salen de ese archivo, no se repiten en el guion.
2. Toma de la copia lo único nuevo: el `.sql`, la foto y la entrada del diario. Comprueba que las
   entradas viejas del diario quedaron idénticas, que el diario con la nueva pasa
   `journalProblems` (fechas crecientes, un `.sql` por entrada) y que la foto nueva parte de la
   foto de la última entrada (`prevId`).
3. Le pone el número **siguiente al mayor que aparece** en las etiquetas del diario, los `.sql`
   o las fotos. No basta con que esté libre: tiene que ser mayor que todos, por lo de la foto
   anterior. El `idx` del diario sigue siendo el último más uno, porque lo exige
   `journalProblems`.
4. Escribe en la carpeta real solo creando: el `.sql` y la foto con la bandera `wx` (falla si
   existen), y el diario reemplazado por un renombrado, después de ver que sigue siendo el que se
   leyó. Antes de crear nada mira que los dos destinos no existan; si algo falla, quita solo lo
   que creó. Nunca abre un archivo existente para escribirlo.
5. Si el esquema no trae cambios, o drizzle-kit falla (a veces sale con código 0 y un aviso:
   por eso se exige su frase "No schema changes" para dar el caso por vacío), no escribe nada.

Supuestos y qué pasa si fallan:

- Si dos personas generan a la vez en la misma carpeta, la segunda falla en el `.sql` (creación
  exclusiva) sin dejar nada. Sobre una carpeta que no es la de main, nada se pierde.
- Si una versión nueva de drizzle-kit cambia su mensaje de "sin cambios" o sus nombres de
  archivo, el guion falla sin escribir y las pruebas (que corren drizzle-kit de verdad) lo
  muestran al subirla.
- El orden por nombre solo sirve con 4 dígitos; a partir de 9999 el guion se niega.

Lo que no cambia: `runMigrations` y sus huellas (ADR 0061) no se tocan; el nombre de la
migración nueva sigue siendo `NNNN_<nombre>`, el mismo formato de siempre, así que
`check-migrations.mjs` y `check-migrations-fixed.mjs` aceptan lo que ya está en main y lo que
salga nuevo.

## Para las tareas que siguen

- Una migración nueva se genera con `pnpm --filter @mixto/db db:generate --name <nombre>`, nunca
  con `drizzle-kit generate` a mano. Si dos migraciones se cruzan, la segunda se vuelve a generar
  sobre main con el mismo guion: ya no hace falta renumerar ni restaurar fotos.
- La regla del registro interno ("Qué puede ir junto") queda así: se quita la nota de "mientras otro
  cambio siga abierto" y se dice que `db:generate` saca el número siguiente al mayor de main y falla
  sin escribir si hubiera de pisar algo. Lo pone el orquestador.
- (Propuesta) `check-migrations.mjs` aún llama a `drizzle-kit generate` crudo sobre la carpeta
  real y luego restaura con git. Pasarlo por una copia, como este guion, dejaría de depender de
  `git checkout` y de `git clean`.
