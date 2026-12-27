# 0189. El motor de forma trabaja por columnas

Fecha: 2026-11-27. Estado: aceptada, revisada. Arreglo (lo dejó escrito otro cambio, ADR
0175, «Cuarta ronda»). Lo marcado como propuesta no lo pedía el issue.

## Contexto

La forma más pesada que el documento admite, sobre el resultado más grande de fábrica (100.000
filas, 49,8 MiB de JSON, cada texto suyo), llevaba al proceso a unos 765 MiB: unas 15 veces sus
filas. Eso obligó a darle a la app 1.152 MiB en la talla chica. El issue pide medir cada etapa,
bajar la causa y dejar una regla.

## Cuánto pesa cada etapa, medido

`shape-measure.ts` suma `--etapas`: corre cada etapa en su propio proceso (la memoria residente
máxima es de toda la vida del proceso), cada una con las anteriores, tres veces, y la diferencia es
lo que suma la etapa. Después mide en el mismo proceso, con el recolector a mano, lo que queda vivo,
corre las variantes del peor caso y busca el tope de hilo más chico con el que cabe (de 8 en 8 MiB).

```
pnpm exec tsx packages/query/src/measure/shape-measure.ts Etc/GMT+3 --etapas --talla=small --relleno=430
```

M1 Pro, Node 24.22.3, tope del hilo 384 MiB (el de entonces), mediana de 3 corridas. «Por byte» es
MiB del proceso por MiB de JSON de las filas. Lo de main se midió con este mismo guion sobre el
motor de main (una copia de main con solo el guion nuevo).

| Etapa                                            | Main: suma (por byte) | Columnas: suma (por byte) |
| ------------------------------------------------ | --------------------- | ------------------------- |
| `filas`: armarlas y pesarlas en el proceso       | 240 (4,8)             | 243 (4,9)                 |
| `hilo`: arrancar el hilo, sin mandarle filas     | 40 (0,8)              | 35 (0,7)                  |
| `copia`: el clon al hilo, que responde sin forma | 119 (2,4)             | 119 (2,4)                 |
| `motor`: aplicar la forma, sin devolver filas    | 363 (7,3)             | 304 (6,1)                 |
| `salida`: devolver las filas de salida           | 9 (0,2)               | 5 (0,1)                   |
| **El proceso entero**                            | **771 (15,5)**        | **706 (14,2)**            |

Por qué pesa cada una:

- **`filas`** (4,8 veces): las filas viven 70,5 MiB en el montón (`vivo en el montón`), pero el
  montón del proceso llega a 216 MiB: V8 no limpia mientras tiene lugar, y lo que sobra de armarlas
  queda reservado. No es del motor: en la app es lo que trae la consulta o la caché, y pasa antes de
  pedir la forma.
- **`hilo`** (0,7): el hilo con Node, el cargador y el motor ya cargados; su montón, 33 MiB.
- **`copia`** (2,4): el clon que viaja pesa 49,7 MiB (está a la vez en el proceso y en el hilo
  mientras se copia) y la copia vive 70,2 MiB en el hilo, cuyo montón llega a 197 MiB.
- **`motor`** (7,3 en main): lo que el motor arma por dentro. Con el motor de main, el peor caso
  necesitaba un hilo de 312 MiB (con 304 no cabe): 100.000 filas de trabajo de 103 valores cada una
  (las 50 medidas y las 50 participaciones, cada número en su caja), un texto JSON por grupo que
  repetía los valores de la fila (el `producto` largo, unos 490 bytes por grupo) y la copia de
  cada fila del resultado en el camino sin agrupar. Las variantes lo confirman: con una sola medida
  y una participación, el proceso suma 603 MiB en vez de 766; sin participaciones, 648; sin el texto
  largo en los grupos, 763 (en main la llave larga pesaba poco frente a las columnas).
- **`salida`** (0,2): el peor caso devuelve 3 columnas (8,6 MiB vivos, 3,1 de clon). Los casos que
  devuelven las 100.000 filas enteras (`--variante=sin-forma` y `orden-por-dos-textos`) suman 513 y
  516 MiB con el motor de columnas: menos que el peor caso, así que la forma más pesada sigue siendo
  esa.

## Qué se decidió

**1. El motor trabaja con una tabla por columnas** (`packages/query/src/shape.ts`):

- Una fila de trabajo por grupo, o por fila que pasó el filtro, sin copiar las filas de origen: una
  columna de agrupación o del resultado se lee de su fila de origen.
- Cada medida y cada calculado se guarda en su columna (`StoredColumn`): los números en un arreglo
  solo de números, que V8 guarda sin caja, y un bit por fila para el nulo. Pasa a una lista de
  valores la primera vez que recibe otra cosa (el texto de una suma exacta, un `min` de textos).
  **Todo vive en el montón de V8**: así el tope del hilo lo cuenta. Un `Float64Array` quedaría
  fuera del tope (`resourceLimits` no cuenta los `ArrayBuffer`), y el tope dejaría de acotar al
  motor.
- Los grupos se buscan por números: cada llave (`valueKey`) se cambia por su número dentro de su
  columna, y el grupo, por esos números. Las filas de cada grupo van en un solo `Int32Array`, cada
  grupo en su trozo (12 bytes por fila, fuera del montón, acotados por las filas).
- Cada columna guardada se suelta después de su último lector (el último calculado que la lee),
  salvo las que se leen después: las del orden, las que viajan y las de los acumulados. La fila del
  resto guarda sus celdas aparte, así soltar una columna no le quita la suya. Leer una columna
  soltada es un error del motor, no un nulo.
- **Se calcula todo, en el mismo orden de antes**: grupo por grupo y medida por medida, y los
  calculados en su orden, también los que nadie lee. Así un resultado con un valor fuera de tipo
  falla con el mismo error. Solo cambia dónde se guarda lo calculado y cuándo se suelta.

**2. El hilo de la chica baja de 384 a 256 MiB** (`SIZE_MACHINES`, `docs/metas-de-tamano.md`). El
tope es lo que acota la memoria del hilo: V8 deja crecer su montón hasta cerca del tope antes de
limpiar (con 384, el montón del hilo llega a 388 MiB aunque la forma necesite 200). El peor caso
necesita ahora un hilo de 200 MiB (con 192 no cabe); un pedido no puede pesar más que los 96 MiB de
`SHAPE_ROWS_MB` (el peor caso pesa 90), y 256 le deja un 28 % de margen. Con el motor de main, 256
no alcanza: el hilo cae por su tope (`antes chica sola 256` abajo). La mediana y la grande quedan en
1.024: no es lo que pide el issue y no se midió más que con su cola llena.

**3. La regla** (`shape-measure.test.ts`, «la memoria por byte de filas no vuelve a subir»):

- El peor caso cabe en un hilo de 4,5 veces los MiB de JSON de sus filas (224 MiB). No depende de
  la carga de la máquina: es lo que el motor necesita vivo, y V8 limpia todo antes de rendirse.
  Necesita 4,0 (200 MiB); el motor de main, 6,3 (312).
- Con los valores de fábrica de la chica y sin cola, el proceso suma a lo más 14,5 veces. Mide
  13,4 a 13,5; el margen, un 7 %, es para la máquina cargada (la tercera ronda del ADR 0175 midió
  hasta un 6 % más con carga).

**La meta, y su porqué.** Lo que el issue llama «las 15 veces» tiene dos partes. La del motor (lo
que arma por dentro) se puede bajar aquí, y bajó: de 312 a 200 MiB de hilo, un 36 % menos, y el
motor tarda 1,5 s en vez de 2,2. La otra parte son las filas: las del proceso (4,9 veces) y su copia
en el hilo (2,4 veces), que este PR no cambia. Por eso la meta se fija en lo que el motor necesita
(4,5 veces) y en lo que suma el proceso con el tope nuevo (14,5), y no en las 15 veces enteras.

## Medido después del arreglo (primera ronda; la segunda, más abajo)

Con la cola llena (`… --hilo --talla=<talla> --relleno=430 --cola`, `--memoria=256` antes de cambiar
`SIZE_MACHINES`; es el mismo valor):

| Caso                                    | Suman las formas     | Presupuesto |
| --------------------------------------- | -------------------- | ----------- |
| Chica, tope 256, cola llena, 3 corridas | 691, 671 y 673       | 896         |
| Chica, tope 256, sin cola, 3 corridas   | 665, 667 y 673       | 896         |
| Chica, tope 224, cola llena             | 674                  | 896         |
| Mediana, cola llena                     | 1.745                | 2.816       |
| Main, chica, tope 384, cola llena       | 766                  | 896         |
| Main, chica, tope 256, sin cola         | el hilo cae por tope | 896         |

Antes, en el ADR 0175: chica con la cola llena, 775 a 780; mediana, 1.995 y 2.019.

**La hipótesis de 1.152 MiB para la app en la chica se sostiene**: con la cola llena, la app suma
671 a 691 MiB contra 896, 205 MiB de margen. **Podría bajar a 1.024** (768 para las formas), pero el
margen quedaría en 77 MiB sin carga, tan corto como el de la tercera ronda del ADR 0175. No se baja
hasta medir con la máquina cargada y el lado de Postgres, en la medición de cierre de F2.

**No todo resultado de fábrica admite formas en la chica.** 100.000 filas de 50 números ocupan 37,2
MiB de JSON y pesan 151,4 MiB según `resultMemoryBytes` (cada número cuenta su caja):

```
pnpm exec tsx -e 'import { resultMemoryBytes } from "./packages/query/src/result-memory.ts"; const rows = Array.from({ length: 100000 }, (_, i) => Array.from({ length: 50 }, (_, j) => ((i * 50 + j) % 1000000) / 100)); const json = rows.reduce((s, r) => s + JSON.stringify(r).length + 1, 1); console.log((json / 2 ** 20).toFixed(1), (resultMemoryBytes({ rows }) / 2 ** 20).toFixed(1))'
```

Pasan los 96 MiB de `SHAPE_ROWS_MB`: sus formas salen con `shape_too_heavy` (`limit: "rows"`). En
la chica entran unas 63.000 filas de ese ancho. `docs/instalacion.md` lo dice.

## Cómo se comprobó que ninguna forma cambia lo que entrega

- La suite del motor (`shape.test.ts`, `shape-page.test.ts`, `shape-cost.test.ts`,
  `compare.test.ts`) y la prueba que ata la revisión al publicar (`page-shape-check.test.ts`, ADR
  0177) pasan sin tocarlas.
- Una comparación al azar del motor nuevo con el de main (un guion fuera del repo, en el cuerpo del
  PR): 240.000 casos (semillas 5 a 16, 20.000 cada una) con filas, formas y ranuras al azar,
  valores nulos y fuera de tipo; 61.696 dan un resultado y el resto un error. Los dos motores dan lo
  mismo en todos, también el mismo error.

## Lo que se supone, y qué pasa si falla

- Que V8 guarde sin caja un arreglo armado con `push` que solo tiene números. Si no, la columna
  ocupa más (una caja de 16 bytes por número), dentro del montón: el tope la cuenta y la forma que no
  cabe sale con `shape_too_heavy`. La regla de 4,5 veces daría rojo.
- Que cada columna se suelte solo después de su último lector. Si una se leyera después, el motor
  falla con un error interno (el pedido sale con `shape_worker_failed`), nunca con un número a medias.
  La comparación al azar con ranuras parciales no encontró ninguno.
- Que el tope de 256 alcance para cualquier pedido que entra en los 96 MiB de filas. Uno que no
  cabe sale con `shape_too_heavy` (`limit: "memory"`), como antes con 384.

## Segunda ronda: las filas viajan al hilo en una tabla por columnas

Después de la primera ronda, lo que más pesaba eran las filas: las del proceso y su clon en el
hilo. Esta ronda cambia cómo viajan, no cómo se leen.

### Las filas se miden como las lee la app

`shape-measure.ts` arma ahora las filas como las lee `result-cache.ts` (`--generador=json`, por
omisión). El archivo de la caché se arma comprimido antes de medir, y se lee con `gunzipSync`,
`toString` y `JSON.parse`. Así cada texto es suyo y el montón queda como en la app. `--generador=guion`
es el de la primera ronda.

### Qué se decidió

**1. Las filas viajan en una tabla por columnas** (`packages/query/src/packed-rows.ts`):

- Es un solo `ArrayBuffer`. Cada columna guarda, por fila, una marca del valor (nulo, falso,
  verdadero, número, texto u otro) y el número en un `Float64Array`, que conserva `-0` y `NaN`.
- Cada texto distinto se guarda una vez (un diccionario), en latin1 si cabe en un byte por letra y si
  no en UTF-16 tal cual, con sus sustitutos sueltos.
- Una columna cuyos textos distintos pasan de `max(256, filas / 4)` deja el diccionario y guarda cada
  texto en el orden de las filas. Con textos casi todos distintos, el `Map` del diccionario pesaría
  tanto como los textos.
- Lo que no es texto, número, booleano ni nulo (un objeto o una lista de una columna `json`) va
  aparte, en `others`, y viaja con el clon estructurado.
- El motor lee la tabla celda por celda (`shapePacked`) por el mismo camino que las filas
  (`shapeResult`): comparten `shapeOf`.

**2. El hilo recibe en cada tramo una copia de la tabla, transferida, y la desprende al terminar**
(`copyForTurn`, `releasePacked`, `worker-serve.ts`). Un búfer desprendido (`transfer(0)`) se libera
en el acto, sin esperar al recolector del hilo. El pedido se arma recién cuando le toca el hilo
(`TurnRequest`, `worker-pool.ts`); si no se llega a mandar, el grupo desprende sus búferes.

No se usó un `SharedArrayBuffer` (una sola tabla para todos los tramos): un hilo ocioso no limpia, y
la memoria de un búfer compartido vuelve recién cuando todos los que lo tienen lo sueltan. Se probó en
la segunda ronda con un guion suelto que no quedó en el repo, así que sus cifras no van aquí.
`worker-pool.test.ts` prueba que la copia se desprende, también cuando el tramo falla o no llega a
mandarse.

**3. La tabla se arma por tandas que ceden el turno** (`packRowsInTurns`). Armarla de una vez tardaba
145 a 152 ms y pasaba el tope de 150 ms del temporizador. Cada tanda corre a lo más `PACK_SLICE_MS`
(8 ms) más un bloque de 512 filas. Todos los armados del proceso comparten un turno (`SharedTurns`):
en cada vuelta del bucle corre la tanda de uno solo. Si cada armado cediera con su propio
`setImmediate`, Node correría en la misma vuelta las tandas de todos los que esperan. Una sonda con 20
armados de 30.000 filas a la vez y un temporizador de 10 ms (`zz-turnos.mts`, en el cuerpo del PR) lo
muestra: sin el turno compartido, el temporizador esperó 151 ms de más; con él, 6. Con la máquina
ocupada por un control local, 153 a 297 ms contra 23 a 60 (tres corridas de cada una). Esa sonda no
quedó guardada; la del cuerpo del PR se rehizo en la tercera ronda con `yieldTurn` (`pnpm exec tsx
zz-turnos.mts <compartido|propio>`, fuera del turno, con una carga de 12 a 15): 142 a 154 ms de más
con un `setImmediate` propio, 8 a 19 con el turno compartido.

**4. Lo que pesa un pedido** (`packedWeight`) es lo más entre lo que pesan sus filas
(`resultMemoryBytes`, la cuenta de siempre) y su tabla más `others`. Nunca cuenta menos que antes,
así que los topes de la talla siguen valiendo. El pedido se abre con el peso de sus filas en el acto
(`rate_limited` sigue saliendo sin esperar). Si la tabla pesa más, crece (`grow`, `worker-pool.ts`):
lanza `shape_rows_full` si no cabe ahora, y si no cabría ni solo, sus formas salen con
`shape_too_heavy` (`limit: "rows"`).

**5. El pedido no guarda las filas.** `ShapeRunner.run` arma la tabla y ninguna función que espera
nombra el pedido. `runShapedQuery` devuelve las formas sin `await`, así no guarda las filas mientras
esperan. La prueba «no quedan guardadas mientras el pedido espera su hilo» (`shape-runner.test.ts`)
lo comprueba con una referencia débil y el recolector, y da rojo si `run` nombra el pedido en la
clausura que sigue al armado.

### Medido

M1 Pro, Node 24.22.3, talla chica (un hilo de 256 MiB), commit `2b2a9f29`. Etapas, con tres corridas
por etapa, mediana:

```
pnpm exec tsx packages/query/src/measure/shape-measure.ts Etc/GMT+3 --hilo --talla=small --relleno=430 --etapas --viaje=<tabla|filas> [--variante=textos-distintos]
```

| Etapa (suma del proceso, por byte) | Filas, como antes | Tabla          | Tabla, textos distintos |
| ---------------------------------- | ----------------- | -------------- | ----------------------- |
| `filas`                            | 206 (4,1)         | 224 (4,5)      | 267 (5,4)               |
| `hilo`                             | 244 (4,9)         | 262 (5,3)      | 303 (6,1)               |
| `copia`                            | 365 (7,3)         | 271 (5,4)      | 325 (6,5)               |
| `motor`                            | 641 (12,9)        | 574 (11,5)     | 622 (12,5)              |
| `salida`: el proceso entero        | **654 (13,1)**    | **582 (11,7)** | **619 (12,4)**          |
| Montón del hilo en `copia`         | 196               | 32             | 33                      |
| Tope de hilo más chico que alcanza | 208               | 136            | 184                     |

Por qué cambia cada una:

- **`filas`** sube 18 MiB con la tabla: mientras se arma conviven las filas y la tabla (10,7 MiB, o
  51,4 con textos distintos, fuera del montón). Las filas viven 68 MiB en el montón.
- **`copia`** baja de 121 MiB (2,4 por byte) a 9 (0,2), o 22 con textos distintos. El hilo ya no
  arma 70 MiB de filas en su montón: recibe la tabla fuera de él.
- **`motor`** pesa lo mismo (unos 300 MiB): el hilo deja crecer su montón hasta cerca del tope antes
  de limpiar. Pero necesita menos tope, porque las filas no están en su montón.

Cada caso, tres corridas sueltas (`… --hilo --talla=small --relleno=430 --viaje=<tabla|filas>
--variante=<completo|textos-distintos> [--cola]`):

| Caso (suman las formas)      | Filas, como antes | Tabla      | Presupuesto |
| ---------------------------- | ----------------- | ---------- | ----------- |
| Sin cola                     | 654 a 656         | 572 a 575  | 896         |
| Sin cola, textos distintos   | 656 a 676         | 611 a 636  | 896         |
| Cola llena                   | 645 a 677         | 568 a 600  | 896         |
| Cola llena, textos distintos | 674 a 689         | 630 a 638  | 896         |
| Temporizador, de más         | 22 a 41 ms        | 15 a 25 ms | 150 ms      |

Con textos distintos, el pedido pesa lo mismo (90,0 MiB contra 89,9): su tabla de 51,4 MiB pesa menos
que sus filas, y el pedido cuenta lo que pesan ellas.

### La meta, y su porqué

La regla (`shape-measure.test.ts`, «la memoria por byte de filas no vuelve a subir») corre las dos
variantes con la talla chica:

| Meta                                         | Textos repetidos | Textos distintos | Filas, como antes |
| -------------------------------------------- | ---------------- | ---------------- | ----------------- |
| El hilo cabe en un tope de N veces sus filas | 3 (necesita 2,7) | 4 (necesita 3,7) | necesita 4,2      |
| Montón del hilo y tabla, recién copiados     | 2 (mide 0,9)     | 2 (mide 1,7)     | 3,9               |
| El proceso entero, sin cola                  | 12,5 (mide 11,5) | 13,5 (mide 12,8) | 12,7 a 13,6       |

- **El hilo y la copia** son lo que esta ronda bajó, y no dependen de la carga de la máquina: V8 limpia
  todo antes de rendirse, y la copia es lo que el hilo tiene vivo. Las dos dan rojo con
  `--viaje=filas`.
- **El proceso** baja de 13,1 a 11,7 veces con textos repetidos, y de 13,2 a 12,4 con distintos. La
  meta deja un 8 % de margen para la máquina cargada (la tercera ronda del ADR 0175 midió hasta un 6 %
  más). Con textos repetidos da rojo con `--viaje=filas`, pero por poco: en la corrida de la regla,
  las filas de antes midieron 12,7 contra 12,5. Con textos distintos, no da rojo: el margen se come
  la diferencia. Esa meta solo cuida que no suba de lo de hoy.
- La meta no es lo que pedía el issue entero («unas 15 veces» a «bastante menos»). Lo medido queda
  en 11,7 veces; la regla que lo cuida (`VARIANT_RULES` en `shape-measure.test.ts`) da rojo desde
  12,5 (13,5 con textos distintos), con margen para el ruido de la medición.
  Lo que falta es leer las filas, que esta ronda no toca (abajo).

La tabla vive fuera del montón del hilo, así que `resourceLimits` no la cuenta. La acota el peso del
pedido: la tabla es a lo más lo que pesa el pedido, y los pedidos en curso suman a lo más
`SHAPE_ROWS_MB`.

### Cuánto bajaría el proceso si las filas se leyeran directo a columnas

`--viaje=directo` arma la tabla antes de empezar a medir, suelta las filas y suma a mano los bytes de
la tabla. Es como si el archivo de la caché se leyera directo a la tabla, sin filas:

| `--viaje=directo`, tres corridas | Suman las formas | Por byte |
| -------------------------------- | ---------------- | -------- |
| Textos repetidos                 | 318 a 325        | 6,5      |
| Textos distintos                 | 422 a 428        | 8,5      |

Bajaría unos 250 MiB con textos repetidos y unos 200 con distintos. Es un piso: no cuenta lo que gaste
leer el archivo (en la app, el archivo descomprimido y su texto, unos 100 MiB que hoy también están).
Pide cambiar `result-cache.ts` (`packages/platform`) y, para lo que llega de la fuente, el contrato
del conector (`rows: Row[]`). Es una decisión del equipo: no se hizo aquí.

### La talla chica, con la cola llena

Suma 568 a 600 MiB, o 630 a 638 con textos distintos, contra 896. **La hipótesis de 1.152 MiB para
la app se sostiene**, con 258 MiB de margen en el peor caso. **Podría bajar a 1.024** (768 para las
formas): el margen quedaría en 130 MiB, un 17 %. No se baja aquí: la medición de cierre de F2 mide
con la máquina cargada y el lado de Postgres, y es la que decide.

La mediana, con la cola llena, suma 1.397 MiB contra 2.816 (en la primera ronda, 1.745):
`… --hilo --talla=medium --relleno=430 --cola`, una corrida.

### Lo que se supone, y qué pasa si falla

- **Lo que dura solo un rato no se cuenta en el peso del pedido**, como no se contaba el clon de las
  filas antes. Mientras se arma la tabla conviven las filas y la tabla; mientras corre un tramo, la
  tabla y su copia en el hilo. Cada una es a lo más lo que el pedido ya reserva. Así que lo de los
  pedidos en curso es a lo más el doble de lo reservado. La medida con la cola llena muestra que cabe:
  638 MiB contra 896. Si no cupiera, el proceso pasaría la memoria de su talla y el sistema lo
  terminaría. Se pierden los pedidos en curso, que quien pide reintenta; no se pierde ni se corrompe
  ningún dato guardado.
- **Las filas no cambian mientras se arma la tabla** (las de un resultado no se tocan después de
  leerlas). Si cambiaran, el llenado lo nota y el pedido falla con «The rows changed while they were
  being packed», en vez de escribir fuera de su lugar (`packed-rows.test.ts`).
- **Un bloque de 512 filas arma en mucho menos que 150 ms.** Con 100.000 filas, todo el armado tarda
  65 a 152 ms repartido en tandas (lo dice cada corrida). Si un bloque tardara más, el temporizador lo
  mostraría en `shape-measure.ts`, y el proceso tardaría más en atender; no se pierde nada.
- `tsconfig.base.json` y `apps/web/tsconfig.json` suman `ES2024.ArrayBuffer` al `lib`, para
  `ArrayBuffer.prototype.transfer`. Node 24 lo tiene: lo usan `releasePacked` y sus pruebas, que
  corren con el Node del repo.

## Tercera ronda: la revisión de una página, tan rápida como antes

La compuerta de la segunda ronda dio rojo por una prueba que el PR no toca:
`page-review-pool.test.ts`, «mientras revisa, el proceso sigue atendiendo». No era la carga: era el
motor.

### Lo medido

La revisión de la página de esa prueba (60 widgets de 11 formas, 50 candidatos por variable, 400
columnas, sin filas) llama a `shapeResult` unas 33.000 veces. En cada llamada, `shapeOf` armaba una
columna de trabajo por columna de origen, cada una con su propio cierre. Con tsx, que es como corren
las pruebas y el hilo de las pruebas, cada cierre pasa además por `__name`, el ayudante que conserva
los nombres de las funciones (lo mostró el perfil de CPU).

Dentro del turno, con una copia de main (19d7f792), la rama antes del arreglo (a1965954) y la rama
después (0b5c0e12), alternadas. El guion (`todo.sh`), la revisión sin hilos (`zz-bench-683.ts`) y la
sonda de la prueba están en el cuerpo del PR:

| Revisión de esa página                    | main                | Antes               | Después             |
| ----------------------------------------- | ------------------- | ------------------- | ------------------- |
| Sin hilos, con tsx (5 corridas de 3)      | 1,34 a 1,76 s       | 4,06 a 4,65 s       | 1,47 a 1,98 s       |
| Sin hilos, compilada sin nombres (3 de 3) | 1,31 a 1,54 s       | 1,54 a 1,75 s       | 1,39 a 1,56 s       |
| La prueba, sin carga (8 corridas)         | 8 de 8, 1,7 a 1,8 s | 8 de 8, 4,4 a 4,6 s | 8 de 8, 1,8 a 2,0 s |
| La prueba, un quemador por núcleo (6)     | 6 de 6, 2,4 a 2,8 s | 0 de 6              | 6 de 6, 2,7 a 2,9 s |
| La prueba, dos quemadores por núcleo (6)  | 1 de 6              | 0 de 6              | 1 de 6              |

La prueba cae por el plazo de 5 s de vitest, no por su aserción: cuenta cientos de miles de vueltas
del bucle, y pide más de 100. Compilada como en producción, la rama antes era un 12 a 17 % más lenta
que main; con tsx, casi tres veces.

### Qué se decidió

Sin agrupar, las columnas de origen no tienen columna de trabajo: `cellOf` las lee de su fila de
origen (`kept`) cuando se piden. En `cells` quedan, desde la posición `fromRows`, las de agrupación
(`SourceColumn`, una clase con `get` en el prototipo), las medidas y los calculados. Una llamada sin
filas ya no arma nada por columna, como el motor de antes. La suite del motor, `page-shape-check` y
`packed-rows` pasan sin tocarlas.

Con dos quemadores por núcleo, la prueba cae también en main: le quedan 4,6 a 5,0 s contra un plazo
de 5. Eso no es de este PR: es de las pruebas que caen con la máquina cargada.

## Cambios de la revisión (2026-11-28)

La revisión propia (Opus 5.5, esfuerzo alto) no encontró graves y no cambió código. Lo que corrió:

- Una comparación al azar más ancha que la del constructor: el motor de main contra el nuevo, sobre
  las filas y sobre la tabla (`shapePacked(packRows(…))`), con `keep`, `compare`, celdas `json`,
  celdas que faltan, filas cortas y largas, nombres de columna repetidos, textos fuera de latin1 y
  sustitutos sueltos, calculados que leen calculados y tablas de 300 a 1.200 filas (dejan el
  diccionario). Siete semillas de 20.000 casos: 0 distintos, en los resultados y en los errores.
- La suite de `@mixto/query` (714) y `shape-runner`, `worker-pool`, `page-review-pool` y
  `query-shape` (71), en verde dentro del turno.
- La regla nueva de `shape-measure.test.ts` con `--viaje=filas`: 5 de las 6 dan rojo, como dice el
  PR. La del proceso con textos repetidos da rojo por poco (12,7 contra 12,5).
- Esta sección, la cabecera y la línea de la bitácora son lo único que cambió.

«La meta queda en 11,7» decía lo medido como si fuera la regla, que es 12,5 veces: lo corrigió el
orquestador antes del control, en «La meta, y su porqué». Y ninguna prueba compara `shapePacked`
con `shapeResult` sobre las mismas filas: lo cuida que las dos compartan `shapeOf` y que
`packed-rows.test.ts` compare celda por celda.

## Para las tareas que siguen

- **Lo que más pesa ahora es leer las filas**: `filas` es 4,5 de las 11,7 veces. Leerlas directo a la
  tabla bajaría el proceso a unas 6,5 veces (8,5 con textos distintos), según `--viaje=directo`.
  Pide cambiar `result-cache.ts` y el contrato del conector: la decide el equipo.
- Mandar al hilo solo las columnas que las formas nombran (en el peor caso, 4 de 8) achicaría la
  copia. Con la tabla, la copia ya es chica (0,2 a 0,4 veces), así que ayudaría poco.
- El peor caso cabe en un hilo de 184 MiB (textos distintos). El de la chica podría bajar de 256 a
  unos 224: con tope 200, el proceso suma 542 MiB en vez de 582 (`--etapas`, la última línea). Se
  mide con la máquina cargada antes de bajarlo.
- Con menos memoria por pedido, la chica podría subir `SHAPE_ROWS_MB` (entrarían los 151 MiB de 50
  números) o bajar la memoria de la app a 1.024. Las dos cosas se miden con la máquina cargada.
- La mediana y la grande podrían bajar su tope de 1.024 con la misma bisección (`--etapas
  --talla=medium`).
- Pesar las filas (`resultMemoryBytes`) sigue siendo sincrónico, como en main: unos 24 ms por pedido
  de 100.000 filas, antes de abrirlo. Una página con muchos pedidos grandes a la vez los suma. Leer
  las filas directo a la tabla lo quitaría también.

## Corrección de la medida de la copia (27-dic-2026)

La meta de la copia contaba también lo que el hilo ocupa al cargar su código. V8 dobla de un salto la parte
joven del montón (de 16 a 32 MiB), y bastaba 0,1 MiB más de código, de cualquier paquete que el hilo
importe, para que el salto cayera a veces antes de medir: el montón leía 33 o 52 MiB y la meta daba rojo
sin que la copia hubiera cambiado. Apareció con las fórmulas (ADR 0228). Ahora la etapa `copia` cuenta
solo lo que el montón crece desde que el código está cargado. Aun con el salto adentro mide hasta 0,6
y 1,4 veces, y con las filas de antes, 3,7: la meta de 2 sigue separando las dos.
