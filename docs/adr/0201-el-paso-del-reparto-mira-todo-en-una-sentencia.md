# 0201. El paso del reparto mira todo en una sola sentencia

Fecha: 2026-11-29. Estado: aceptada, sin revisar. Arreglo. Toca solo
`apps/web/src/server/query-slots.ts` y una prueba de `query-signal.test.ts`. Sin migraciones. No
cambia lo que prometen los ADR 0034, 0114 y 0118: los topes, el orden de los candados, quién recibe
el lugar ni los errores.

## Qué pasaba

Cada paso del reparto (`attempt`) toma la fila de la persona (`query_person_lock`) y la tiene tomada
hasta confirmar. Con ese candado tomado hacía seis idas y vueltas con Node cuando no tomaba lugar, y
siete cuando lo tomaba: tomar la conexión, limpiar lo vencido, leer la señal, leer las filas de la
conexión, leer lo que tienen las personas, escribir y confirmar. Entre una y otra la transacción
queda `idle in transaction` esperando a Node. Todos los pedidos de una persona hacen fila sobre ese
candado. Con la CPU llena, cada ida y vuelta tarda más y la fila entera se alarga.

## Decisión

La limpieza, la señal, las filas vigentes de la conexión y lo de primer plano de las personas
implicadas se leen en **una sola sentencia** (`lookStatement`), después de tomar la conexión. Con el
candado de la persona tomado quedan tres idas y vueltas cuando no toma lugar y cuatro cuando lo toma.

- La sentencia de la señal (`signalStatement`) va adentro sin cambios, como una subconsulta. Sigue
  anotando la versión leída en `mixto.signal_seen`.
- Todo sale de la misma foto. La limpieza no se ve en lo leído y no hace falta: borra filas vencidas,
  y lo leído filtra `expires_at >= now()`.
- Las personas cuyo uso se cuenta son las mismas de antes: quien pide, quienes esperan en la cola
  directa de la conexión y las de la señal en esa conexión.
- La conexión se sigue tomando en su propia sentencia, antes de leer. Si se tomara en la misma, lo
  leído podría ser de una foto de antes de esperar ese candado y no ver lo que escribió quien lo
  tenía.
- Una prueba mira que el costo estimado de la sentencia nueva quede bajo `jit_above_cost`, como ya se
  hacía con la de la señal.

## Lo que se midió

`query-slots-person.test.ts` solo, la prueba «en el borde» (24 pedidos a la vez, 3 rondas), con 8
quemadores de CPU. «Tomado» es el tiempo con el candado de la persona tomado en cada paso.

| Servidores           | Código  | Pasan    | Duración de la prueba | Reintentos | Tomado (mediana) |
| -------------------- | ------- | -------- | --------------------- | ---------- | ---------------- |
| Prioridad normal     | antes   | 10 de 10 | 348 a 450 ms          | 0          | 3,4 a 4,1 ms     |
| Prioridad normal     | después | 10 de 10 | 294 a 405 ms          | 0          | sin medir        |
| `--baja` (`nice` 10) | antes   | 10 de 10 | 2381 a 4370 ms        | 3 a 21     | 21 a 47 ms       |
| `--baja` (`nice` 10) | después | 10 de 10 | 1922 a 3462 ms        | 2 a 17     | 13 a 38 ms       |

Con el tope roto (la fila de la persona leída sin `for no key update`), la prueba cae 10 de 10,
con carga y sin ella: sigue cuidando el tope.

Las pruebas corrieron dentro del turno, con `nice` 5 para la prueba y los quemadores. Con `--baja`,
Postgres quedó en `nice` 15, es decir, 10 por debajo de los dos, como en la medición.

Lo que más pesa es la prioridad de los servidores, no el código. Con `--baja`, Postgres corre detrás
de los quemadores y cada paso tarda unas diez veces más. La sentencia única baja la duración media
de 3,2 s a 2,9 s con `--baja`. Ayuda, pero no lo resuelve sola.

## Lo que queda abierto

- Mientras haya varias idas y vueltas con el candado tomado, la fila depende de cuánto tarda Node en
  mandar la sentencia siguiente. Para que no dependa, el paso entero tendría que correr en la base,
  en una sola llamada. Eso exige escribir `planSeats` en SQL y mantenerlo igual que en TypeScript.
  Es un cambio más largo y no se hizo aquí.
- Los controles que corren las pruebas con servidores `--baja` bajo carga miden sobre todo cómo
  reparte la CPU el sistema.
