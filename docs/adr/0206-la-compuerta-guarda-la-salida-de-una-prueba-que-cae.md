# 0206. La compuerta guarda la salida de una prueba que cae

Fecha: 2026-11-29. Estado: aceptada. Toca la compuerta de pruebas (ADR 0119): `scripts/compuerta/`.

## Qué faltaba

La compuerta corre todo en una carpeta temporal y la borra entera al terminar, con verde o con rojo.
Ahí vivían el informe (`.json`) y el reporte (`.reporte`) de cada paquete, y la salida cruda de cada
comando se borraba apenas se leía. De una prueba que cae solo quedaba la primera línea del motivo.
Así se perdió la caída de `query-slots-person.test.ts` del 29-nov a las 11:14: no se pudo
saber qué pasó. De node:test pasaba lo mismo: solo quedaba el nombre de la prueba, y así se perdió
el mensaje de un rojo de `scripts/compuerta-lectura.test.mjs` en el control.

## Decisión

1. **Argumento nuevo, `--guardar-en <carpeta>`.** Lo pasa quien lanza la compuerta. La compuerta no
   sabe dónde deja su registro el control local (`~/.mixto/ci-local/`), así que no lo adivina.
   Sin el argumento, la deja en una carpeta nueva `compuerta-caidas-*` junto a `--cuerpo`, que el
   control ya le pasa. Sin ninguno de los dos no se guarda nada, y el motivo lo dice.
   Si la carpeta de `--guardar-en` ya tiene algo, se guarda en una nueva dentro de ella
   (`corrida-*`): no se mezclan corridas ni se pisa nada.
2. **Cuándo.** Solo si el resultado es rojo. Una prueba de main que falla en A y el PR declara no
   deja nada si al final todo da verde.
3. **Qué.** De cada paquete que cayó en P, A, C o con carga: su `.json`, su `.reporte` y su salida
   cruda (`.salida.txt`), en una carpeta por fase (`P/`, `A/`, `C/`, `carga/`). De cada archivo de
   node:test que cayó, su salida cruda (`<archivo con _ por />.salida.txt`), en la carpeta de la
   misma fase: node corre un proceso por archivo y no deja informe aparte, así que el mensaje de la
   falla está ahí. Cayó quiere decir que
   no terminó, no dejó informe, no se pudo leer, su configuración apaga reglas, no dejó ninguna
   prueba o, salvo en C, tuvo una prueba que no pasó o un archivo que no cargó. En C, que una prueba
   nueva falle con el código de main es lo esperado, así que eso solo no cuenta. Los paquetes que
   pasaron no se guardan.
4. **La salida cruda queda junto a su informe.** `correr` acepta `salidaEn`: la salida va a ese
   archivo y no se borra. `correrVitest` la pone en la carpeta de su fase, junto al `.json`, y
   `correrNode` en la carpeta que se le pase (`carpetaSalida`). Antes
   iba a `compuerta-salidas-*/salida-N.txt` y se borraba apenas se leía.
5. **Dónde se ve.** Una línea al final de «Motivos del rojo»: «La salida de las pruebas que cayeron
   (P: packages/x, P: scripts/y.test.mjs, …) quedó en <ruta>». Una prueba que ya cayó sin carga y
   vuelve a caer con carga aparece en las dos fases.

## Por qué así

- Lo demás se sigue borrando: los árboles de trabajo pesan cientos de megas y no dicen nada de la
  caída. Lo que la explica es el informe, el reporte y lo que imprimió vitest.
- Copiar antes de borrar, y no dejar de borrar: una compuerta cortada por una señal sigue sin
  dejar nada atrás (ADR 0119).
- El rastro de un paquete que no terminó (ADR 0129) no cambia: sigue en su carpeta y con su poda.

## Lo que no hace

- No toma una muestra de la carga ni de `pg_stat_activity` en el momento de la caída: eso lo
  sabe tomar el vigía, que todavía no está en main.
- No poda lo guardado: lo borra quien lo pidió (el control, con su registro).
