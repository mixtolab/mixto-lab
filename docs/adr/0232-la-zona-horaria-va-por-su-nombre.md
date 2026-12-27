# 0232. La zona horaria de un espacio va por su nombre

Fecha: 2026-12-26. Estado: aceptada.

## Contexto

Los ajustes aceptaban una zona escrita como desfase (`+05:30`): `Intl` la lee. La zona del espacio
llega a las consultas como `{{workspace.timezone}}`, y Postgres entiende un desfase con el signo al
revés (la regla de POSIX): una consulta corría dos veces el desfase sin avisar. Un desfase, además,
no sabe de cambios de hora. El modelo de datos ya lo rechaza (ADR 0227).

## Decisión

- Lo que se guarda empieza con una letra (`isZoneName` en `@mixto/core`): un nombre IANA o un alias
  como `UTC`. Pedir la letra deja fuera los dos signos menos y cualquier otra forma de desfase.
- El lector de zonas sigue leyendo desfases, para no perder lo que ya esté guardado.
- Una migración pasa los desfases de horas enteras al nombre `Etc/GMT` que dice la misma hora (en
  esos nombres el signo va al revés).
- Los desfases con minutos no tienen un nombre que diga lo mismo, y elegir uno sería suponer un
  país. Quedan como están, la pantalla de ajustes lo avisa y no deja guardar hasta elegir un nombre.

## Lo que se supone

Que casi nadie tiene un desfase guardado: la lista de la pantalla solo ofrece nombres. Quien tenga
uno con minutos sigue con las consultas corridas hasta que elija una zona; no se pierde nada.
