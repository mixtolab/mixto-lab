# 0051. `esbuild` sin la falla bajo `drizzle-kit`

Fecha: 2026-11-19. Estado: aceptada, revisada (frontera F1-1). Arreglo. Sigue la política de
dependencias del ADR 0049. Lo marcado como propuesta no estaba pedido por el plan.

## Qué pasaba

`pnpm check:supply` avisaba de una falla moderada, `GHSA-67mh-4wv8-2f99`, en `esbuild@0.18.20`
(el servidor de desarrollo de `esbuild` deja que cualquier sitio le haga pedidos y lea la
respuesta). Entraba solo en desarrollo, por `drizzle-kit@0.31.11` → `@esbuild-kit/esm-loader` →
`@esbuild-kit/core-utils` → `esbuild@0.18.20`. Plazo del aviso: 19-dic-2026.

## Qué se probó

1. **Subir `drizzle-kit`.** `0.31.11` es la última versión estable (`latest`) y todavía depende de
   `@esbuild-kit/esm-loader`. Lo único más nuevo son las `1.0.0-beta.*` y `1.0.0-rc.*`: son
   prerrelease, van atadas a `drizzle-orm` 1.0 (otra versión mayor del motor de consultas) y
   cambian el formato de la carpeta de migraciones, lo que choca con el ADR 0048 (las migraciones
   de main no se tocan). No se usa una prerrelease para quitar un aviso moderado de desarrollo.
   Este camino no se puede hoy.
2. **`override` de `pnpm`** (el elegido). `package.json` raíz declara
   `"pnpm": { "overrides": { "@esbuild-kit/core-utils>esbuild": "0.25.12" } }`. Lleva solo el
   `esbuild` de ese paquete a `0.25.12`, la misma versión que ya fija `@mixto/db` y que ya está
   en el lockfile, sin la falla (corregida desde `0.25.0`). El `override` está acotado a esa
   dependencia: no toca el `esbuild` de nadie más. `@esbuild-kit/core-utils` solo usa la API de
   transformación de `esbuild`, que no cambió entre esas versiones.
3. La excepción con fecha no hizo falta.

## Qué se comprobó con el override

- `pnpm check:supply`: 0 avisos en la auditoría; `esbuild@0.18.20` ya no está en el lockfile.
- `pnpm --filter @mixto/db db:generate`: «No schema changes»; no genera migración.
- `node scripts/check-migrations.mjs` y `~/.mixto/migraciones-fijas.sh origin/main`: en verde;
  ningún `.sql` ni entrada del diario cambió.
- `db:migrate` dos veces seguidas sobre una base vacía: sin error las dos.

## Lo que cuesta

- Mientras `drizzle-kit` dependa de `@esbuild-kit/*`, el `override` sigue haciendo falta. Si una
  versión nueva de `@esbuild-kit/core-utils` o de `drizzle-kit` cambiara lo que pide de `esbuild`,
  `pnpm install` lo dejaría ver al fijar el lockfile.

## Para las tareas que siguen

- Cuando salga una versión estable de `drizzle-kit` que ya no traiga `@esbuild-kit/*`, subirla y
  quitar el `override` (revisar `pnpm.overrides` en el `package.json` raíz).
- Si una subida mayor de `drizzle-kit` reescribe las fotos de `packages/db/drizzle/meta`, eso se
  permite (ADR 0048), pero ningún `.sql` ni entrada del diario de main puede cambiar.

## Nota: dónde quedó el `override`

Fecha: 2026-11-20. El `override` ya no está en el campo `pnpm` del `package.json` raíz: pnpm
10.28.0 (la versión de `packageManager`) avisa que ese campo «ya no se lee» e ignora
`pnpm.overrides`. Pasó a `overrides:` en `pnpm-workspace.yaml`, que es donde pnpm lo lee (ver
[la documentación de ajustes](https://pnpm.io/settings)). Mismo valor
(`"@esbuild-kit/core-utils>esbuild": 0.25.12`). `pnpm install --frozen-lockfile` ya no avisa y el
lockfile no cambió. Una regeneración desde cero, en una copia sin lockfile, sigue resolviendo
`esbuild@0.25.12` bajo `@esbuild-kit/core-utils`. Donde dice «revisar `pnpm.overrides` en el
`package.json` raíz», léase `overrides` en `pnpm-workspace.yaml`. No hace falta un ADR nuevo.
