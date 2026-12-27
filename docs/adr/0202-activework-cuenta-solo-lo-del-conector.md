# 0202. `activeWork()` del arnés de Postgres cuenta solo lo que corre el conector

Fecha: 2026-11-29. Estado: propuesta. Toca solo el arnés de pruebas de `connector-postgres`.

## Contexto

`activeWork()` dice cuántas consultas siguen corriendo en la fuente. La suite de conformidad y las
pruebas del conector la usan para comprobar que cancelar soltó el trabajo en el servidor: esperan 0.
Hasta ahora contaba todo proceso `active` de la base de la prueba. En esa base también trabaja el
servidor: un trabajador de autovacuum aparece `active` mientras analiza o limpia una tabla. El control lo midió (de 5 a 17 por corrida) y con eso «cortar una consulta que corre en el servidor…»
puede dar `expected 1 to be +0` sin que el conector tenga nada que ver.

## Decisión

Se cuentan los procesos `active` de la base que cumplen las dos cosas:

- `backend_type = 'client backend'`: una conexión de un cliente, no un proceso del servidor
  (autovacuum, sus trabajadores en paralelo y los de una consulta en paralelo, que son parte de una
  consulta ya contada).
- `usename` es una de las cuatro cuentas que el arnés le crea a la fuente (lectora, editora,
  parcial y sin permisos): las únicas con que se conecta el conector. Lo que una prueba corre con la
  cuenta que administra, y la consulta que cuenta, no son trabajo del conector.

Ninguna de las dos sola alcanza. Con solo la cuenta lectora, como corta `stopLeftovers`, no se verían
las consultas de las otras cuentas de la fuente, que la suite también usa. Con solo `client backend`
se contaría lo que la prueba corre con la cuenta que administra.

## Cómo se prueba

El filtro es `CONNECTOR_WORK`, en `harness.ts`, y se prueba de dos maneras, ninguna de las cuales
espera a que el servidor decida algo:

- `src/testing/harness-filter.test.ts` corre el filtro sobre filas con la forma de
  `pg_stat_activity`: el autovacuum (`autovacuum worker` y `autovacuum launcher`, sin cuenta, como lo
  muestra el Postgres 16 de prueba), un trabajador en paralelo, la cuenta que administra, filas
  `idle` y otra base. Solo cuentan las consultas de las cuentas de la fuente.
- `src/testing/harness.test.ts`, contra el servidor: cuentan las consultas de las cuentas de la
  fuente, y no cuentan las de la cuenta que administra ni el trabajador de una consulta en paralelo.
  Ese trabajador es un proceso del servidor que la prueba sí controla: con
  `debug_parallel_query = on`, `select pg_sleep(30)` corre en un trabajador aparte. La prueba
  comprueba que el trabajador existe antes de contar y que seguía después.

Con el arnés de main, los dos casos que miran el filtro sobre filas fallan, porque el filtro no
existe. También caen los dos casos del servidor que miran lo que no se debe contar: los dos dan
`expected 2 to be 1`.

### Lo que se descartó: forzar un autovacuum de verdad

La primera versión de la prueba creaba una tabla con umbrales en 0 y esperaba a que el autovacuum
la tomara (hasta 150 s). Sola pasaba, de 14 a 60 s. En el control, con la suite entera y
carga 10, no llegó en 150 s. Cuándo visita una base lo decide el lanzador, y con decenas de bases de
prueba compitiendo por pocos trabajadores no hay plazo que alcance siempre. Subir el plazo no la
hacía determinista, y bajar `autovacuum_naptime` cambia la configuración de un servidor compartido.
Por eso el autovacuum queda probado por la forma de sus filas, y el proceso del servidor que se
prueba en vivo es el trabajador en paralelo.

## Lo que se supone

- **La forma del autovacuum.** Se supone que sus filas siguen siendo `autovacuum worker` sin cuenta.
  Si una versión de Postgres le pusiera una cuenta, `backend_type` lo deja fuera igual.
- **Un trabajador en paralelo libre.** El caso en paralelo necesita uno (`max_parallel_workers`, 8
  de fábrica). Si no hay ninguno, la consulta corre sin trabajador y la prueba lo dice
  (`nothing active … matched backend_type = 'parallel worker'`) en vez de pasar sin probar nada.
