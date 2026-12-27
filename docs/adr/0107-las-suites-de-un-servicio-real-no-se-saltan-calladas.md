# 0107. Las suites de un servicio real no se saltan calladas

Fecha: 2026-11-22. Estado: aceptada, revisada (frontera F1-3). Salió de la tarea 29 (Redis, otro pendiente, ADR 0097)
y vale para toda suite que necesite un servicio de verdad. Decisión nueva, no pedida por el plan;
lo marcado como propuesta no estaba pedido.

## Qué pasaba

Las suites de Redis corren contra un Redis de verdad (`TEST_REDIS_URL`) y, sin la variable, se
saltan para poder correr todo en una máquina sin Docker. El control local y el CI exportaban la
variable, pero **turbo la filtraba**: `turbo.json` solo deja pasar `TEST_DATABASE_URL`,
`TEST_S3_*` y `MIXTO_TEST_*` (`passThroughEnv`). Resultado, medido: con turbo
`redis.test.ts (3 tests | 1 skipped)` y `result-cache-redis.test.ts (1 test | 1 skipped)`; sin
turbo, 49 y 1. El control salió verde con 4611 pruebas y la caché sin probar contra ningún Redis,
y lo mismo habría pasado en GitHub. Un salto callado en el CI es una suite que dejó de probar sin
que nadie lo vea. Hoy nada lo impedía: Postgres falla fuerte si falta `TEST_DATABASE_URL`, pero
S3 y Redis se saltan. Los `MIXTO_TEST_*` que había eran solo perillas de la compuerta de
conexiones.

## Decisión

1. **`turbo.json` deja pasar `TEST_REDIS_URL`**, como las de S3. (Como las otras, no entra en el
   hash de turbo: una corrida con caché de turbo puede devolver un resultado hecho sin Redis. El
   control local y el CI corren sin caché.)

   **Nota del 26-nov-2026:** la tarea `test` ya no usa la caché de turbo, así que un
   resultado hecho sin el servicio no se repite ([ADR 0165](0165-las-pruebas-van-sin-cache-de-turbo.md)).
2. **`MIXTO_TEST_REQUIRE_SERVICES`** (propuesta): una lista de servicios, separados por comas
   (`redis`, `s3`), que la corrida **exige**. Si un servicio está en la lista y falta una de sus
   variables, su suite falla diciendo cuál falta; si no está en la lista, se salta como siempre.
   Los nombres válidos son una lista cerrada (`KNOWN_TEST_SERVICES`): un nombre que no existe
   (`rdis`) es un error, no un servicio que nadie exige. Una variable en blanco cuenta como
   faltante. Pasa por turbo con `MIXTO_TEST_*`.
3. **Una regla, dos herramientas.** La regla (`checkService`: `ready`, `fail` o `skip`) está en
   `packages/platform/src/testing/services-env.ts`, que no importa vitest ni Playwright
   (`@mixto/platform/testing/services`). Para vitest, `serviceSuite(servicio, variables, título,
   cuerpo)` (`testing/services.ts`) registra el cuerpo, o una prueba que falla, o la suite
   saltada. Los recorridos de Playwright usan `checkService` y registran su propia prueba que
   falla (`e2e/arranque-redis.spec.ts`).
4. **Aplicado a Redis** (`redis.test.ts`, `result-cache-redis.test.ts`, la variante de Redis de
   `query-cache.test.ts` y el recorrido `arranque-redis`). **Queda listo para S3**
   (`files.test.ts`, la parte S3 de `result-cache.test.ts` y los recorridos con `FLOWS_S3`), que
   no se tocó aquí porque otra tarea trabaja en esos archivos; va en un issue aparte.
5. **`ci.yml`** pone `MIXTO_TEST_REQUIRE_SERVICES: redis` en los trabajos `test` y `flows`, junto a
   su servicio de Redis. Por ahora solo `redis`.
6. **El control local** tiene que exportar, para que corran todas las de Redis (también el
   recorrido): `TEST_REDIS_URL` (sin clave, `redis://localhost:6450` sirve; las pruebas usan un
   prefijo propio, el recorrido la base 11 y hace `SCRIPT FLUSH`, así que el Redis necesita al
   menos 12 bases, 16 de fábrica, y no puede restringir `CLIENT LIST`, `KEYS` ni `SCRIPT`) y
   `MIXTO_TEST_REQUIRE_SERVICES=redis`. Para los recorridos además `FLOWS_ADMIN_DATABASE_URL`, como
   siempre; el modo serverless del recorrido de Redis pide también `TEST_S3_*` (se salta sin
   ellas mientras S3 no se exija).

## Qué supone, y qué pasa si falla

- **Que quien pone la variable en la lista tiene su servicio levantado.** Si no, la corrida falla
  a la vista, nunca pasa en silencio: es el punto. Quien corra en local sin Docker no la pone y
  se salta como siempre.
- **Que el nombre del servicio está bien escrito**: la lista cerrada lo comprueba.
- Una suite que no use el ayudante sigue pudiendo saltarse callada. No hay cómo obligarlo desde
  fuera; la regla es que toda suite de servicio real lo use (ver abajo).

## Pruebas

`packages/platform/src/testing/services.test.ts`, **sin depender de Docker**: la lectura de la
lista, el nombre inválido, `ready`/`fail`/`skip`, y `serviceSuite` con un registro de mentira que
anota qué se registró: con las variables registra la suite; sin ellas y sin exigirlo la salta; sin
ellas y exigiéndolo registra una prueba cuyo cuerpo lanza diciendo cuál falta. Comprobado además
corriendo las suites reales: sin la variable y sin exigirla se saltan; sin la variable y exigiéndola
fallan con `The redis service is required … TEST_REDIS_URL is missing`; con Redis pasan. El
recorrido de Playwright, igual (los tres casos).

## Para las tareas que siguen

- **Toda suite nueva que necesite un servicio real** usa `serviceSuite` (vitest) o `checkService`
  (Playwright), y el servicio se suma a `KNOWN_TEST_SERVICES`.
- **S3** (issue aparte): aplicar el ayudante a `files.test.ts`, a la parte S3 de
  `result-cache.test.ts` y a los recorridos con `FLOWS_S3`, y sumar `s3` a la lista del `ci.yml`.
- Postgres ya falla fuerte sin su variable; no necesita la lista.
