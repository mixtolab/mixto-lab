# Rutas sensibles

Un PR que toca una de estas rutas no entra a main sin su revisión propia
(el registro interno), diga lo que diga el nivel de su issue. Son las piezas
que el plan llama críticas: contratos, permisos, secretos, SQL escrito por el usuario y salida de
datos.

Tocar una ruta sensible cambia **cuándo se revisa**, no quién construye. Quién construye lo decide
el nivel de la tarea en el plan (el registro interno, "Cómo se construye").

## Cómo se mira

Se corre cuando llega cada PR, antes del control local:

```sh
git fetch -q origin
git diff --name-status origin/main...origin/<RAMA> \
  | grep -v -E '^A[[:space:]].*(\.test\.tsx?$|/testing/)' \
  | cut -f2- \
  | grep -E -f docs/templates/sensitive-routes.txt
```

Si sale alguna línea, el PR pasa por su revisión propia. Una prueba **agregada** no cuenta: una
prueba nueva sobre una pieza sensible no la cambia. Una prueba **cambiada o borrada** sí cuenta,
porque puede ser una comprobación que se aflojó.

## La lista

| Qué protege                                  | Rutas                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| El contrato del conector y su suite          | `packages/connectors/src/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Permisos y acceso a datos                    | `packages/core/src/permissions*`, `packages/core/src/data-access*`, `packages/core/src/agent-output*`, `packages/core/src/data-model*`                                                                                                                                                                                                                                                                                                                                                                                      |
| Secretos                                     | `packages/core/src/secrets*`, `packages/platform/src/secrets/`                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Documentos guardados y su versión            | `packages/core/src/documents*`, `packages/core/schemas/`, `packages/core/factory-themes/`                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Los contratos de página y de widget          | `packages/core/src/page-document*`, `packages/core/src/widget-option-patterns*` y `packages/widgets/src/`: deciden qué página vale, qué patrón puede declarar una opción y cómo se declara y registra un widget                                                                                                                                                                                                                                                                                                             |
| El contrato de herramienta de los agentes    | `packages/tools/src/`: decide qué puede pedir un agente, con qué permisos corre y qué recibe (ADR 0258)                                                                                                                                                                                                                                                                                                                                                                                                                     |
| La puerta de los agentes externos            | `apps/web/src/server/agent-door/`, `apps/web/src/server/agent-tools/` y `apps/web/src/app/api/mcp/`: quién entra por la puerta, con qué límites y qué herramientas se ofrecen (ADR 0262)                                                                                                                                                                                                                                                                                                                                    |
| SQL escrito por el usuario                   | `packages/query/src/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Los adaptadores de cada conector             | `packages/connector-*/src/`: corren el SQL en la fuente, guardan credenciales y abren conexiones                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Lo que comparten los conectores              | `packages/source-kit/src/`: lo cargan los conectores igual que su src/, y lee la llave de una credencial                                                                                                                                                                                                                                                                                                                                                                                                                    |
| El almacén con rol aislado                   | `packages/platform/src/materialization/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Las migraciones y su candado                 | `packages/db/src/migrate*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| El motor y la salida de datos en la app      | `apps/web/src/server/query-run*.ts`, `apps/web/src/server/data-access.ts`, `apps/web/src/server/access.ts`, `apps/web/src/server/agent-data.ts`                                                                                                                                                                                                                                                                                                                                                                             |
| Sesión, miembros y guardas de la app         | `apps/web/src/server/auth/`, `apps/web/src/server/members.ts`, `apps/web/src/server/invitations.ts`, `apps/web/src/server/request-guard.ts`, `apps/web/src/proxy.ts`                                                                                                                                                                                                                                                                                                                                                        |
| Secretos y red de las conexiones             | `apps/web/src/server/connections.ts`, `apps/web/src/server/secrets.ts`, `apps/web/src/server/connection-vault.ts`, `apps/web/src/server/connector-network.ts`                                                                                                                                                                                                                                                                                                                                                               |
| Qué conectores lleva la app y su imagen      | `.pnpmfile.cjs`, `scripts/connectors-installed.cjs`, `scripts/generar-conectores.mjs`, `scripts/imagen-*.mjs`                                                                                                                                                                                                                                                                                                                                                                                                               |
| La compuerta de pruebas y lo que la sostiene | `scripts/compuerta/`, `scripts/compuerta.test.mjs`, `scripts/compuerta-*.test.mjs`, `.github/workflows/`, `biome.json`, `turbo.json`, cada `*/*/playwright.config.*`, `packages/db/src/test-gate*`, `packages/platform/src/testing/`, `packages/connectors/src/testing/services*` (ADR 0119) y `deploy/llamado-directo*`, que decide si cada control corre. Cada `*/*/vitest.config.ts` **no** está aquí: la compuerta lo mira por su cuenta (cambiar algo más que la tabla de reservas de conexiones pide una declaración) |
| Cómo resuelve la app sus imports             | `apps/web/tsconfig.json`, `tsconfig.base.json`, `apps/web/next.config.ts`: un alias ahí puede cargar el código de un conector desde fuera de su src/                                                                                                                                                                                                                                                                                                                                                                        |
| El motor, la caché y la cola                 | `apps/web/src/server/query-*.ts`, `apps/web/src/server/cache-*.ts` y `apps/web/src/server/prewarm*.ts`; `packages/platform/src/result-cache/` y `packages/platform/src/cache/` (el equipo, 24-nov-2026). Los datasets guardados: `apps/web/src/server/saved-*.ts` (propuesta, ADR 0269), y los que leen de otros: `apps/web/src/server/dataset-chain*.ts` y `apps/web/src/server/chain-view*.ts` (propuesta, ADR 0275)                                                                                                      |
| Publicar páginas y el motor de forma         | `apps/web/src/server/pages*.ts`, `apps/web/src/server/page-references*.ts`, `apps/web/src/server/page-shape-check*.ts`, `apps/web/src/server/page-viewer*.ts`, `apps/web/src/server/page-data*.ts`, `apps/web/src/server/shape-*.ts` y `apps/web/src/app/api/w/[slug]/pages/`: deciden qué página se guarda y se publica, qué ve quien la abre, y dónde corre el motor de forma                                                                                                                                             |
| Modelos de datos guardados                   | `apps/web/src/server/data-model*.ts`, `apps/web/src/server/model-query*.ts`, `apps/web/src/server/page-models*.ts` y `apps/web/src/app/api/w/[slug]/models/`: deciden quién publica un modelo, quién abre tablas sin restricción, quién marca una medida como verificada y quién le pregunta (ADR 0239 y 0246)                                                                                                                                                                                                              |
| Las imágenes de otro origen                  | `apps/web/src/server/image-fetch*.ts`, `apps/web/src/server/page-images*.ts`, `scripts/widgets-de-prueba-en-armado.mjs`, `apps/web/e2e/origen-de-imagenes.ts` y `apps/web/e2e/serve.ts`: la puerta que trae imágenes por la app sin llegar a la red propia, la red de prueba que sí llega a esta máquina, dónde se carga y la revisión que la deja fuera de un armado (ADR 0212)                                                                                                                                            |

La lista que usa el comando está en [sensitive-routes.txt](sensitive-routes.txt), una expresión por
línea. Las dos se cambian juntas.

Lo que la lista deja fuera a propósito: las rutas de API de la app (`apps/web/src/app/api/`) y los
servicios de `apps/web/src/server/` que no están en la tabla (datasets, archivos, catálogo,
espacios, ajustes de caché, trabajos de consulta y otros). Cada uno llama a `can()` o revisa el
acceso a la conexión, y uno que lo olvide es un permiso saltado; pero casi toda tarea toca alguno,
y ponerlos aquí dejaría a todas con revisión propia. La lista guarda las piezas que deciden los
permisos y el acceso a los datos (`access.ts`, `data-access.ts`, el motor), no a cada servicio que
las llama. Lo demás lo mira la revisión de frontera, que tiene el encargo de comprobar que cada
ruta y cada servicio nuevo o cambiado pide su permiso.

Codex propuso el 19-nov-2026 sumar `datasets.ts` y `files.ts`. Se descartó por esto: los
dos llaman a `can()` igual que otros ocho servicios, y sumar solo esos dos dejaría el criterio a
medias.

## Cuándo se cambia

- Cuando una fase agrega una pieza de esa clase (por ejemplo, el libro de créditos de F7 o los
  enlaces de F6b), su primera tarea suma la ruta aquí.
- Si una revisión de frontera encuentra un hallazgo grave en una ruta que no estaba, esa ruta
  entra a la lista.
- Quien agregue una ruta sensible suma su archivo de muestra a `scripts/rutas-sensibles.test.mjs`,
  en la fila de la tabla que le toca. La prueba da rojo si una fila de la tabla no tiene muestras, si
  una muestra ya no existe o no queda marcada, y si a una línea de `sensitive-routes.txt` no la
  necesita ninguna muestra: porque no la tiene, o porque otra expresión ya marca lo mismo. También
  da rojo si una ruta escrita entre comillas en la columna «Rutas» no tiene una muestra en su fila,
  aunque ya tenga expresión (por ejemplo, como otra alternativa dentro de un paréntesis), y si un
  archivo del repo que esa ruta nombra no queda marcado. Por eso esa columna pone entre comillas
  solo rutas, y cada una completa desde la raíz: `carpeta/` es todo lo que hay debajo y `*` es
  cualquier trozo de un nombre. Una ruta que la fila nombra para dejarla fuera (como
  `*/*/vitest.config.ts`) va en `NOMBRADAS_FUERA`: la prueba exige que la fila la siga nombrando y
  que ningún archivo suyo se marque. Lo que no ve es una ruta escrita sin comillas.

El 26-nov-2026 entró la fila "Los contratos de página y de widget", por el menor M2 de la frontera
F2-1: otro cambio cambió `page-document.ts` y el comando no lo marcó. `packages/widgets/src/`
entra entero, también `testing/`: `grep -E` no tiene cómo excluir una carpeta de una expresión sin
escribir una ilegible. Y no hace falta: el comando ya descarta lo agregado bajo `/testing/`, y un
archivo cambiado o borrado ahí (por ejemplo, una copia congelada de un esquema) puede ser una
comprobación que se aflojó. Las dos expresiones de `core` van sin final, como la de `documents`, para
que un cambio solo a la prueba del contrato (`page-document.test.ts`) también marque.

El mismo día entró la prueba de la lista, `scripts/rutas-sensibles.test.mjs` (ADR 0167). Corre
el comando de «Cómo se mira» tal como está escrito arriba, y salieron dos expresiones que no
cambiaban nada: la de `scripts/compuerta.test.mjs`, que ya marca `^scripts/compuerta`, y la de
`packages/connectors/src/testing/services`, que ya marca `^packages/connectors/src/`. Se quitaron.
Las dos rutas siguen en la tabla y marcadas, y su muestra da rojo si la expresión que las cubre se
estrecha.

El 27-nov-2026 entró la fila "Publicar páginas y el motor de forma", por el menor K14 de la
revisión (grave otro cambio): el PR cambió la revisión al publicar, las cuatro rutas de páginas y
el grupo de hilos del motor de forma, y el comando no marcó nada. Los encargos ya trataban esas
rutas como sensibles; la lista no. `page-viewer.ts` entra porque decide qué ve quien abre una
página publicada. La ruta de datos de la página (`page-data.ts`, tarea 8) entró el mismo día, al llegar la tarea 8 a main:
decide con qué permisos se leen los datos de cada widget de una página abierta.

El 24-nov-2026 entró la fila "El motor, la caché y la cola", por decisión del equipo: todo arreglo
que toque el motor, la caché o la cola lleva revisión propia, aunque no toque otra ruta de la lista.
Los dos graves de la frontera F1-3 salieron de arreglos así que entraron sin ella: otro cambio (la caché) y otro cambio (el historial). Con la fila nueva, el comando marca los dos: otro cambio
con 4 archivos, y otro cambio con 3 (ya tocaba `query-run-cache.ts`, de la lista de antes, y entró sin
revisión propia: un error al repartirlos). No marca la portada ni otro cambio ni otro cambio. La
fila cubre también las pruebas cambiadas de esos archivos, que pueden ser una comprobación
aflojada.

El 21-nov-2026 entró la fila "Qué conectores lleva la app y su imagen", por la regla de arriba: la
revisión de la frontera F1-2 encontró un grave en `scripts/imagen-afectada.mjs`, y un
camino para meter código en la app por fuera de `packages/connector-*/src/`. Esos archivos
deciden qué código de conectores lleva la app y cuándo se prueba la imagen.

El 27-dic-2026 `deploy/llamado-directo.mjs` entró a la fila de la compuerta (revisión): los controles le preguntan si los llamaron, así que un cambio que le haga responder que no
los deja a todos en verde sin revisar.

## Cómo se probó

El 19-nov-2026, contra PR ya fusionados y contra los issues abiertos:

- Marca las tareas N4 de F1 que se miraron: la 1, la 3, la 9 y la 16.
- Marca dos PR cuyo issue no era N4 y tocaron una pieza crítica: otro cambio (tarea 19, N2, tocó el
  motor) y otro cambio (arreglo N2, tocó el almacén).
- Marca otro cambio (tarea 20), que creó la plantilla de conectores: es el adaptador que copia cada
  conector nuevo, y Codex encontró ahí una opción sin validar.
- Deja pasar otro cambio (pestañas del editor en teléfono) y otro cambio (atajos del recorrido de
  datasets).
- Marca los archivos que nombran los issues N4 abiertos: otro cambio (`session.ts` del conector) y otro cambio
  (`migrate.ts`).

Los adaptadores entraron completos el mismo día, por un hallazgo de Codex en otro cambio: la lista
solo tenía la sesión del conector de Postgres, y la de BigQuery, sus credenciales o las de un
conector nuevo pasaban sin revisión propia.

El 21-nov-2026 entró la fila "Lo que comparten los conectores", con la revisión de la tarea 23 de
F1 (ADR 0095): `packages/source-kit` nació para que ningún conector dependa de otro, y su código
corre dentro de los conectores, con sus credenciales.
