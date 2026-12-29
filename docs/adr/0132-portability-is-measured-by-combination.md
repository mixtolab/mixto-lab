# 0132. La portabilidad se mide por combinación de modo y adaptador de caché

Fecha: 2026-11-24. Estado: en main, sin revisar. Tarea 21 de F1 (N2), segunda parte: la
medición al cierre. No toca rutas sensibles. Sigue al [ADR 0124](0124-how-each-phase-1-criterion-is-measured.md).

## Qué se decidió

1. **`apps/web/e2e/env.ts` lee `FLOWS_CACHE_DRIVER`** (`memory`, `postgres` o `redis`; Postgres si no
   está) y `FLOWS_REDIS_URL`. Es lo que el ADR 0124 dejó pendiente para cuando entrara otro cambio.
2. **Un valor que no es un adaptador se rechaza**, igual que Redis sin dirección: caer en Postgres
   daría un verde que no dice nada de la combinación pedida.
3. **`memory` no existe en serverless** (la configuración lo rechaza: cada función tendría su propia
   memoria). Ahí la instalación serverless se queda en Postgres. La celda "serverless × memoria" se
   anota "no válida", no "verde".
4. **Con Redis, cada instalación usa su propia base numerada** de `FLOWS_REDIS_URL` (la 1 para la
   primera, la 2 para la segunda...). Las instalaciones corren a la vez; así no comparten llaves ni
   se borran una a otra. La 11 la usa `arranque-redis.spec.ts` y no se pisa.
5. **Lo que llega a la app lo prueba** `scripts/recorridos-por-combinacion.test.mjs` (modo × adaptador,
   la base de Redis de cada instalación, los rechazos), no solo el plan del guion.

## Qué se supone, y qué pasa si falla

- **Que el Redis de las pruebas se pueda usar con bases numeradas.** Si el servidor tuviera menos de 9
  bases, Redis rechaza la selección y la app no arranca: el recorrido da rojo, no un verde falso.
  No se pierde ni se corrompe ningún dato: son llaves de caché de pruebas.
- **Que la corrida con `memory` cuente solo la celda de servidor.** Las instalaciones serverless corren
  igual, con Postgres. El documento de medición lo dice.

## Para las tareas que siguen

- Una instalación nueva en `env.ts` usa `cacheEnvironment(which)`: no escribe `CACHE_DRIVER` a mano.
  Su base de Redis sale de su puerto (puerto − 3100 + 1); si el puerto se sale del rango de las bases
  del servidor, hay que revisarlo.
- Un adaptador de caché nuevo se suma a `CACHE_DRIVERS` (`env.ts`) y a `DRIVERS`
  (`scripts/recorridos-por-combinacion.mjs`), con su celda en el registro interno.
