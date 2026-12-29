# 0048. Una migración que ya está en main no se edita

Fecha: 2026-11-19. Estado: aceptada, revisada (frontera F1-1). Lo decidió el equipo el 19-nov-2026, a partir de la
comprobación de los hallazgos de Codex (hilos 4 y 5, otro cambio; ver
el registro interno).

## Qué pasaba

Drizzle aplica las migraciones según la fecha que anota el diario (`packages/db/drizzle/meta/_journal.json`).
Lee la última fila de `__drizzle_migrations` y aplica cada migración con fecha posterior: es la
función `migrate` de `drizzle-orm/pg-core/dialect.js`, que usa `packages/db/src/migrate.ts`. Guarda
el hash de cada archivo, pero no lo compara. Si alguien edita una migración que ya se aplicó:

- una base que ya la aplicó no ve el cambio, y no hay error;
- una base nueva aplica la versión editada;
- las dos quedan con esquemas distintos, y nada lo avisa.

Ya pasó una vez: la revisión de la tarea 9 corrigió la migración 0011 en su lugar (el registro interno,
"Cuidados al fusionar"). Otro cambio también reescribió la 0006, pero en una rama que todavía no
estaba en main, así que nunca llegó a una base. No había ninguna regla escrita.

Con la revisión por frontera, lo de nivel N1 a N3 entra a main antes de que nadie lo revise
(el registro interno, "Cómo se construye"). Si la revisión de frontera encuentra una migración mal
hecha, esa migración ya está en main.

## Decisión

1. **Una migración que ya está en main no se edita, no se borra y no se renombra.** Si está mal,
   el arreglo va en una migración nueva, con su número y su entrada al final del diario.
2. **Antes de entrar a main, una migración sí se puede corregir en su rama.** Por ejemplo, en la
   revisión propia, que fusiona en la rama y no en main. También se puede renumerar si choca con
   otra (el registro interno, "Cómo se trabaja", paso 5).
3. **El diario solo crece al final.** Las entradas que ya están en main no cambian ni se mueven.
   Las fotos del esquema de migraciones viejas (`meta/NNNN_snapshot.json`) no se tocan a mano;
   una versión nueva de drizzle-kit puede reescribirlas, y eso no cambia lo que se aplica.
4. **La regla se escribe donde la leen todos:** `CLAUDE.md`, el encargo del constructor y las dos
   plantillas de revisión.
5. **La comprobación vive en el repo**: `scripts/check-migrations-fixed.mjs <commit base>`, con su
   prueba en `scripts/check-migrations-fixed.test.mjs`. La corre el trabajo de migraciones de
   `.github/workflows/ci.yml` y el control local antes de fusionar. A mano, desde cualquier
   carpeta del repo: `node scripts/check-migrations-fixed.mjs origin/main`. Falla si:
   - un `.sql` de `packages/db/drizzle/` se cambió, se borró o se renombró;
   - cambió o se movió una entrada del diario que ya estaba en la base.

   Dice qué archivo o qué entrada rompió la regla. Si el commit base no existe en la copia, falla
   y lo dice: nunca pasa en silencio. Compara contra el árbol de trabajo, no solo contra `HEAD`.
   Que las fechas del diario crezcan ya lo miraba `scripts/check-migrations.mjs`.
6. **El commit base en CI.** En un PR es `github.event.pull_request.base.sha`, la punta de main
   contra la que se calcula la fusión. En un push a main es `github.event.before`. El primer push
   de una ref nueva no tiene commit anterior (`before` son ceros): se compara contra el árbol
   vacío, donde todo cuenta como agregado. Un `before` que ya no existe (push forzado) hace
   fallar el paso con su mensaje. El `actions/checkout` del trabajo usa `fetch-depth: 0`, porque
   la copia de un solo commit no trae la base.

Cómo se prueba el paso, sobre un repo de git armado en un directorio temporal, con un commit por
caso (`scripts/check-migrations-fixed.test.mjs`, que suma el commit base que no existe, la falta de
base y los cambios sin guardar):

| Caso                                        | Resultado         |
| ------------------------------------------- | ----------------- |
| Sin cambios                                 | Pasa              |
| Editar un `.sql`                            | Falla             |
| Borrar un `.sql`                            | Falla             |
| Renombrar un `.sql`                         | Falla             |
| Cambiar la fecha de una entrada del diario  | Falla             |
| Meter una entrada a mitad del diario        | Falla             |
| Quitar la última entrada del diario         | Falla             |
| Borrar el diario                            | Falla             |
| Migración nueva, su foto y entrada al final | Pasa              |
| Tocar la foto de una migración vieja        | Pasa, a propósito |

## Lo que cuesta

- Arreglar una migración mal hecha deja dos archivos en vez de uno.
- El trabajo de migraciones de CI baja toda la historia (`fetch-depth: 0`).
- Si una migración de main falla al aplicarse en alguna base, esta regla no lo resuelve: se le
  lleva al equipo.

## Para las tareas que siguen

- El control local (`~/.mixto/ci-local.sh`) llama a `scripts/check-migrations-fixed.mjs` en vez
  de a `~/.mixto/migraciones-fijas.sh`.
- Toda tarea que cambie el esquema agrega una migración nueva con
  `pnpm --filter @mixto/db db:generate` y no toca las anteriores.
- Otro cambio (el candado de las migraciones), y cualquier cambio a cómo se aplican las migraciones
  (`packages/db/src/migrate*`, ruta sensible), leen este ADR antes de partir.
