# 0197. Los servidores de prueba del Mac son nativos, no contenedores

Fecha: 2026-11-29. Estado: aceptada. El equipo aprobó el cambio de entorno «en los dos Macs» el
28-nov-2026, con la condición de validarlo antes. No toca código del producto: cambia cómo corren
las pruebas en el Mac donde se orquesta (`~/.mixto`, fuera del repo).

## Qué pasaba

Las pruebas con base de datos caían con la máquina cargada. La causa medida (ADR 0196) es
el proxy de puertos de Docker Desktop: con carga, un `select 1` por `localhost` subía de 0,21 a
6,2 ms, y las pruebas que hacen cientos de consultas seguidas pasaban su plazo de 5 s. Dentro del
contenedor la misma consulta seguía rápida. El problema era el camino, no Postgres.

## Qué se decide

- Las copias y el control local usan Postgres 16 y 17 y Redis nativos, compilados desde sus
  fuentes en `~/.mixto/nativo`, con su suma comprobada y sin brew (para no tocar bibliotecas de
  otro trabajo de la máquina). `~/.mixto/servicios.sh` los sube y baja por nombre de copia, con la
  misma configuración que los contenedores: usuario y contraseña de prueba, scram-sha-256, UTF8,
  zona Etc/UTC, `max_connections` 100. Las versiones son las de las imágenes de prueba (Postgres
  16.16 y 17.12) y la de producción (Redis 7.4.12).
- Postgres se compila con las opciones de la imagen que cambian el SQL: libxml, libxslt, ICU,
  openssl, lz4, zstd y uuid. Quedan fuera, con su razón en `construir.sh`, las de Linux, las de
  autenticación, los lenguajes que el repo no usa, JIT (solo cambia el tiempo), los mensajes
  traducidos (la imagen responde en inglés igual) y dtrace.
- El control local decide con nativos (`SERVICIOS_DEFECTO=nativo` en `ci-local.sh`).
  `MIXTO_SERVICIOS=docker` corre una comparación aparte: deja su registro con sufijo y no toca lo
  que `fusionar.sh` sube a main.
- La prioridad baja de los hilos pasa a ser `nice 10` al subir sus servidores (`servicios.sh subir
  --baja`). El tope de 2 CPU de `ceder.sh` queda solo para los contenedores que todavía existan.
- Las copias que hoy usan contenedores pasan a nativo en su próximo relevo. `entorno-base.sh`
  acepta los dos, nunca a la vez en una copia.

## Cómo se validó

- **Primera comparación (28-nov):** Docker verde, nativo rojo en una prueba de seguridad:
  `table_to_xml` cortaba con «unsupported XML feature» antes de revisar el permiso. El primer
  nativo se había compilado sin libxml. Se recompiló con las opciones de arriba y la prueba pasó
  76 de 76.
- **Segunda comparación (29-nov), mismo commit sobre el mismo main:** los dos verdes y con
  lo mismo: 9053 pruebas en vitest, 178 recorridos, ninguno saltado.
- **Con carga (ADR 0196):** con el nativo nuevo, 0 caídas en 344 pruebas, 10 vueltas de 10
  con 8 procesos quemando CPU.
- Una corrida con nativo a carga 31 perdió una prueba por plazo (codificaciones); contra un nativo
  sin carga pasó 3 de 3 en menos de medio segundo. Es carga, no el servidor.

## Lo que no es igual

- El orden de los textos con signos sale de la biblioteca de macOS: Docker ignora `_` y `-` al
  ordenar y macOS los pone primero. Producción, sobre alpine, ordena distinto de los dos.
- Las zonas horarias son las que trae Postgres, no las de Debian; las pruebas fijan UTC.
- ICU, lz4 y zstd no son las versiones de Debian. ICU puede ordenar distinto en casos raros: no
  se midió.
- `~/.mixto/nativo/deps/openssl-*` no se puede borrar: los dos Postgres cargan su `libssl` de ahí.

## Qué pasa si falla

Si una prueba cae solo con nativo, se corre la misma con `MIXTO_SERVICIOS=docker` y se compara
antes de culpar al PR. Volver a Docker es cambiar una línea de `ci-local.sh`; ninguna prueba del
repo depende de que el servidor sea nativo.
