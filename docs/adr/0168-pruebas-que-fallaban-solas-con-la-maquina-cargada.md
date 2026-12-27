# 0168. Las pruebas que fallaban solas con la máquina cargada

Fecha: 2026-11-26. Estado: aceptada, revisada. Arreglo (N3). Relacionado: otro cambio
([ADR 0158](0158-el-plazo-de-la-cola-con-una-conexion-llena-solo-ataja-un-cuelgue.md)), otro cambio
([ADR 0153](0153-el-plazo-se-mide-con-el-reloj-que-lo-cuenta.md)) y el
[ADR 0130](0130-los-que-esperan-reciben-el-calculo-que-esperaban.md). Toca rutas sensibles: pruebas
y, desde el relevo del tren 638-666-672, una opción nueva de la caché de resultados (`waitClock`,
en `packages/platform/src/result-cache/`). No cambia `pnpm-lock.yaml` ni migraciones.

## Contexto

Seis pruebas de main dieron rojo en los controles de PR que no las tocaban (`gh issue view 642
--comments`). La pregunta fue primero si tenían una causa común.

## No se encontró una causa común

- **La espera de conexiones de prueba** (ADR 0086) se hace con un `await` de nivel superior en un
  `setupFiles` (`packages/db/src/test-gate-setup.ts`): termina antes de que el archivo declare sus
  pruebas, así que no entra en los 5 s de ninguna.
- **El arranque de los servicios**: la base de cada archivo se crea en `beforeAll` (plazo de 30 s) y
  Redis ya está arriba.
- **El equipo durmiéndose** (`pmset -g log`) cruza solo el segundo control: durmió a las
  12:01:43, 12:02:35 y 12:03:27, y «Pruebas» había partido hacia las 12:00:40
  (`pr-638-a2758a0.20261126-121746.log`). No cruza el control ni el tercero de otro cambio
  (plataforma de 12:24:35 a unas 12:25:51; el reposo siguiente fue a las 12:31:15).

Son causas distintas. Por eso no se agrega una regla nueva: las pruebas que una rama suma o cambia
ya corren con la máquina cargada y las líneas de espera ya se marcan (ADR 0139).

## Cada prueba, su causa y su arreglo

1. **`query-cache`, «esperar a otra petición cuenta en el tiempo de la consulta».** Dormía 50 ms
   para que una petición ganara el reclamo, la cortaba a los 800 ms contra una fuente de 1000 ms y
   exigía que la otra acabara antes de 1900 ms. Con carga medía la máquina (2008,9 ms en el control). **Arreglo:** el orden sale de hechos (la primera llegó a la fuente; la segunda perdió
   el reclamo) y `performance.now`, con que el motor cuenta el tiempo de la consulta, lo mueve la
   prueba. Afirma dos cosas exactas: quien gasta todo su límite esperando se corta sin ir a la
   fuente, y quien toma el turno después de esperar 4000 ms pide a la fuente `límite − 4000`.
2. **`security-events`, «cientos de intentos fallidos…».** Hacía 306 entradas de verdad dentro de
   los 5 s. Los topes que ese camino toca son de 10 por ventana, así que del intento 11 en adelante
   todos recorren la misma rama. **Arreglo:** 25 intentos, y el nombre deja de decir «cientos»:
   ahora es «intentos fallidos muy por encima de los topes…». Los topes de producción no cambian.
   Lo mismo en **«una rociada no tapa a los demás»** (250 entradas; no estaba en el issue y cayó
   junto con la 2): el tope global de 200 se llena llamando al registro que usa el servicio, y 10
   entradas de verdad lo cruzan.
3. **`security-events`, «una sola cuenta martillada…» (13 líneas en vez de 10). No es un defecto de
   la app.** Cuando Vitest corta una prueba por plazo no detiene su bucle. La 2 seguía entrando y
   escribía en `lines`, una lista del módulo que la 3 ya estaba contando. **Arreglo:** cada prueba
   abre su registro (`openLog`): líneas, reloj y servicio son suyos, y una prueba cortada no tiene
   cómo escribir en lo de otra. **La duda del atacante lento** quedó en la prueba: entre un intento
   y el siguiente avanza un segundo el reloj del producto (49 s, dentro de la ventana de un minuto) y
   las líneas son las mismas. Los topes son **por ventana de tiempo** (ADR 0122): quien va más lento
   que la ventana deja a lo más sus topes en cada una. Lo que acotan es el ritmo del registro, no el
   total de la vida de un ataque.
4. **`result-cache-delivery`, «con una entrega que vive menos…», segunda instancia lenta.** La
   segunda instancia dormía 30 ms de verdad en cada operación, y esta prueba, con ocho cálculos en
   fila, gastaba así entre 3113 y 3345 ms de sus 5000 (6 corridas con carga). **Arreglo:** la
   instancia va atrás 50 vueltas del ciclo de eventos por operación, no 30 ms.
   **Lo que se pierde:** el ADR 0130 dejó esa variante «para que una pausa nueva falle siempre».
   Con vueltas ya no pasa. **Lo que lo reemplaza:** una prueba lee la suite y exige que sus líneas
   con reloj sean solo las declaradas: la función `sleep`, la del plazo de cinco cálculos, una
   ventana de 60 ms para que pase lo que no debe pasar y la vuelta de una espera por condición (las
   dos últimas ya estaban en main). Mira el texto de ese archivo: una espera escrita en otro archivo,
   o con otro nombre, no la ve; a esa la marca la compuerta (ADR 0139).
5. **`query-jobs`, «con la conexión llena espera su turno…».** Comparaba `run_after`, que pone
   Postgres con `now() + 3 s`, con `Date.now()` del proceso, después de leer la fila. Son dos
   relojes (el ADR 0153 midió hasta 102 ms de diferencia, y aquí Postgres corre en una máquina
   virtual que el reposo del equipo puede atrasar) y además contaba lo que tardara la lectura. No
   se sabe cuál de las dos cosas pasó en el control. **Arreglo:** un disparador de la prueba anota
   `run_after − now()` en la misma transacción que aparta la consulta. Tiene que ser exactamente
   `NO_SLOT_RETRY_MS`, cada vez.
6. **`result-cache-delivery-redis`, «va a un archivo propio de la entrega…»: sin explicación y sin
   tocar.** En el tercer control su archivo tardó 6,6 s con esa prueba cortada a los 5 s; en
   el segundo, 1,8 s entero. En 6 corridas con carga la prueba tardó de 52 a 142 ms. Queda para un
   issue aparte.

Y una **séptima**, que no estaba en el issue y apareció al medir este arreglo:

7. **`query-cache`, «sin la espera compartida serían veinte».** Veinte consultas contra la fuente
   lenta: en tandas de a 3, que es lo que la conexión le deja a una persona (ADR 0114), con 400 ms de
   pausa cada una. Se cortó a los 5 s en una corrida con carga. **Arreglo:** usa la fuente sin
   pausa, y que van a la vez lo prueba una barrera: las primeras no pasan hasta que hay en la fuente
   tantas como `personShareOnConnection` deja. **Es la que queda con menos margen:** sin carga tarda
   137 ms, y en las 10 corridas con carga Vitest la informó entre 900 y 4473 ms (con la preparación
   adentro, que no cuenta para el plazo). **No se da por resuelta:** pasó las 10, con menos aire que
   las demás, y no se midió de qué es lo que le queda. Las veinte consultas pasan de verdad por la
   cola de lugares; subir el tope de la conexión en la prueba no se hizo.

## Una prueba cortada no deja nada corriendo

A una prueba que Vitest corta por plazo **no le corre el `finally`**, y `onTestFinished` sí (se
comprobó con un archivo temporal de dos pruebas: tras el corte, solo había corrido
`onTestFinished`). Por eso:

- el reloj falso de la 1 y el disparador de la 5 se quitan en `onTestFinished`;
- la 1 y la 7, que dejan peticiones esperando algo que solo ellas sueltan, al terminar las sueltan y
  **esperan a que acaben** (`drainedAtEnd`). Sin esto, con la 1 cortada la prueba siguiente fallaba
  («expected 1 to be +0»: la petición heredera guardaba en la caché que esa prueba cuenta), y con la
  7 cortada, «un solo lugar» contaba 21 consultas. Con esto, la 1 cortada a 10, 20 y 35 ms y la 7
  cortada a 40 y 90 ms fallan solas: las otras 50 del archivo pasan.

## Lo medido

Todo con la carga de la compuerta (`arrancarCarga`, un proceso por núcleo, `sysctl -n hw.ncpu` = 12),
un `lockf` por corrida. Las corridas iban con prioridad baja (`ps -o nice=` = 10) y el Postgres de
la copia con un tope de 2 CPU (`docker inspect -f '{{.HostConfig.NanoCpus}}'` = 2000000000). Los
guiones están en «Cómo repetir».

**Antes** (código de main):

| Pruebas                    | Corridas | Rojo                             |
| -------------------------- | -------- | -------------------------------- |
| 2, 3 y «una rociada»       | 7        | 4 de 7, las tres juntas cada vez |
| 1                          | 7        | 0 de 7                           |
| 4 (3113 a 3345 ms de 5000) | 6        | 0 de 6                           |
| 5 (283 a 1761 ms)          | 6        | 0 de 6                           |
| 6 (52 a 142 ms)            | 6        | 0 de 6                           |

La primera serie iba a ser de 10 y se cortó en 7 al cumplir una hora, casi toda esperando turno.

Provocadas sin carga:

- La 3, cortando la 2 a 150, 250 y 400 ms: **la 3 cae 3 de 3**; sin tocar nada, pasa. Con el
  arreglo, cortando la 2 a 15, 30 y 60 ms, **la 3 pasa 3 de 3**.
- La 5, con una pausa de 3100 ms antes de la aserción: rojo con el mismo mensaje del control. Con el
  arreglo, la misma pausa da verde.

La 1 y la 4 no se reprodujeron en estas series: lo que se sabe de su falla es el registro del
control y lo que dice el código.

**Después: 10 de 10 en verde**, los archivos enteros de las cinco arregladas y de la 6 en cada
corrida (170 pruebas de web y 105 de plataforma). Lo que Vitest informó de cada una, con la
preparación incluida:

| Prueba            | 10 corridas con carga | Verdes |
| ----------------- | --------------------- | ------ |
| 1                 | de 485 a 2142 ms      | 10     |
| 2                 | de 460 a 2399 ms      | 10     |
| 3                 | de 856 a 2054 ms      | 10     |
| «una rociada»     | de 117 a 666 ms       | 10     |
| 4                 | de 634 a 1075 ms      | 10     |
| 5                 | de 300 a 988 ms       | 10     |
| 7                 | de 900 a 4473 ms      | 10     |
| la guarda de la 4 | de 6 a 19 ms          | 10     |
| 6 (sin tocar)     | de 47 a 200 ms        | 10     |

Esa serie corrió antes de mover las limpiezas a `onTestFinished` y de agregar `drainedAtEnd`, que
cambian qué pasa al terminar una prueba, así que **se repitió sobre el commit con el código final**
(`400ba1ea`): **10 de 10 en verde**, las mismas 170 y 105 pruebas por corrida. Ahí Vitest informó la
1 de 274 a 2292 ms, la 2 de 323 a 1952, la 3 de 365 a 1955, «una rociada» de 200 a 1216, la 4 de
585 a 915, la 5 de 225 a 1680, la 7 de 722 a 3913 y la 6 de 40 a 92. Las corridas 1 a 5 salieron con
un `lockf` cada una; la tarea de fondo se cortó a las 2 horas, con el equipo dormido a ratos y la 6
esperando turno sin haber arrancado. Las 6 a 10 corrieron juntas fuera de la sesión
(`seis-a-diez.sh`).

**La compuerta** (ADR 0119) corrió dos veces sobre `60e52b02`, antes de los cambios de limpieza, con
la carga de la máquina en 40 a 44 (`uptime`; al empezar la segunda, 40,94): en las dos, las pruebas
de main pasan contra la rama, los 4 archivos tocados pasan con carga y no quedan residuos. Las dos
dieron **rojo en «P»** por pruebas cortadas a los 5 s que este arreglo no cambia: tres en la primera
(de `query-cache`, `query-jobs` y `password-reset`) y **otras cinco** en la segunda (de
`query-cache-stale`, `query-jobs-access` y `session-lifecycle`). La clase es más ancha que este
arreglo y quedó en el **otro cambio**. Sobre el commit final la corre el control local.

**Una serie anterior no vale.** En ella la guarda de la 4 dio rojo en las 9 corridas que
terminaron: se agregó sin correrla y no listaba las dos esperas que la suite ya tenía. Esa serie es
la que mostró la 7. Su corrida 7 salió con 143 (SIGTERM) con el registro vacío; quedó anotada en otro
cambio y no se cuenta. La serie de la tabla son 10 corridas nuevas.

## Cada una da rojo si se rompe lo que cuida

Cada mutación se aplicó sola, sin commit.

| Prueba    | Mutación                                                                   | Resultado                    |
| --------- | -------------------------------------------------------------------------- | ---------------------------- |
| 1         | `serveFromCache` cuenta desde que se toma el turno, no desde que se espera | `[10000]` en vez de `[6000]` |
| 1         | La caché no corta a quien gastó su plazo esperando                         | rojo (no termina)            |
| 2         | Sin tope por sujeto                                                        | 30 líneas en vez de 15       |
| 3         | Sin tope por sujeto                                                        | 40 en vez de 1               |
| 3         | Cada bloqueo cuenta como otro sujeto                                       | 40 en vez de 1               |
| 3         | Ventana de 10 s en vez de un minuto (la ve el atacante lento)              | 4 en vez de 1                |
| «rociada» | Sin tope global                                                            | 205 en vez de 200            |
| 4         | La entrega vive 60 s aunque se pida 1 ms                                   | rojo en sus cuatro variantes |
| 5         | La consulta sin lugar se aparta 1 s en vez de 3                            | `[1000]` en vez de `[3000]`  |
| 7         | Una política «sin caché» pasa igual por la caché                           | rojo (no termina)            |
| guarda    | Dos esperas de la suite fuera de la lista                                  | rojo (la serie que no vale)  |

La aserción de antes de la 5 (`run_after > Date.now()`) habría pasado con la última si la lectura
llegaba en menos de 1 s.

## Lo que se supone

- **Que la prueba siga cabiendo en los 5 s de Vitest, como cualquiera.** No se subió ningún plazo.
  Lo que se quitó es lo que cada una sumaba por su cuenta. Si una máquina fuera tan lenta que igual
  no cupieran, darían rojo; con el estado propio de la 3, una cortada ya no cambia el resultado de
  las otras de `security-events`. Siguen compartiendo la base.
- **En la 1, el reloj del motor queda quieto, pero los temporizadores son de verdad.** Los plazos
  reales que quedan armados son de 6000 ms o más, más largos que el de la prueba.

## Para las tareas que siguen

- **«P» sigue cortando pruebas con base a los 5 s con la máquina saturada**, cada vez otras. No es de una prueba: conviene mirarlo en conjunto, midiendo en qué gasta el tiempo una de
  esas cortadas (consultas, preparación, espera de CPU), antes de seguir arreglándolas una a una.
- Las mutaciones de la 7 y la de «la caché no corta» dan rojo por plazo, no por lo que afirman, que
  es lo que el ADR 0130 evitó en `crowd`. Un camino para la 7: que la barrera se abra también si una
  petición pierde un reclamo `qflight/`, y que la cuenta de consultas diga el resto.
- **Decisión del equipo, si la quiere:** los topes del registro son por ventana. Quien intenta más
  lento que la ventana deja una línea por intento. Es el diseño del ADR 0122, no un defecto.
- **Propuestas de este arreglo** (el plan no las pedía): la guarda que cierra la lista de esperas
  con reloj, llenar el tope de «una rociada» llamando al registro, el nombre nuevo de la 2 y
  `drainedAtEnd`.
- En `query-cache`, «la fuente recibe exactamente una consulta…» exige que las veinte terminen en
  menos de 2500 ms. No ha fallado: en las 10 corridas de la tabla midió de 636 a 1317 ms. Si falla
  con carga, sobra: que fue una sola consulta ya lo dicen las otras aserciones.
- Una prueba no compara una hora que escribió la base con `Date.now()`: la cuenta la hace la base.
- Lo que una prueba lee para afirmar (líneas, contadores, reloj) es suyo, no del módulo. Quedan
  otros archivos con listas de módulo; en ellos una prueba cortada puede teñir a la siguiente. No se
  revisaron.
- En la misma suite de la entrega, «con un plazo de espera de cinco cálculos» medía un plazo real
  (200 ms de cálculo, 1000 ms de espera). Falló con carga en el tren 638-666-672 y se hizo lo que
  decía aquí: ver «El rojo del tren 638-666-672».
- Un plazo corto de prueba (`operationMs`, `fileOperationMs`) vale para todas las operaciones de
  la instancia. Si la prueba quiere que pase una sola, las demás van a una caché que responda sin
  el ciclo de eventos (la de memoria), y la prueba afirma con `onError` que solo falló la que quería
  (ronda 3, «La tercera…»). Quedan otras de la suite con plazos cortos que no se revisaron.

## Cómo repetir

Los guiones y sus registros están fuera del repo, en `~/.mixto/relevos/642/`: `serie.sh` (antes, la
1 a la 3), `otras.sh` (antes, la 4 a la 6), `final.sh` (después), `forzado.sh` y `forzar.py` (el
arrastre), `rojo5.sh`, `mutar.py` con `mutaciones*.sh`, `post*.sh` (los cortes) y
`compuerta*.log`. Traen rutas de la copia en que se corrieron.

La carga: un guion que llama a `arrancarCarga` de `scripts/compuerta/carga.mjs`, corre el comando y
la detiene. Bajo ella, por corrida y con `lockf -k ~/.mixto/ci-local.turno`:

```sh
(cd apps/web && pnpm exec vitest run src/server/auth/security-events.test.ts src/server/query-cache.test.ts src/server/query-jobs.test.ts --reporter=verbose --expect.requireAssertions=true --allowOnly=false --retry=0)
(cd packages/platform && pnpm exec vitest run src/result-cache/result-cache-delivery --reporter=verbose --expect.requireAssertions=true --allowOnly=false --retry=0)
```

Antes de arreglar, la serie de la 1, 2 y 3 corrió los dos archivos `query-cache.test.ts` y
`security-events.test.ts`; la de la 4, 5 y 6, la entrega entera y la 5 sola con `-t`.

## Cambios de la revisión

Revisó: Opus 5.5, esfuerzo alto (26-nov-2026), sobre `cf2f0ebf`.

**Un grave: la 1 dejó de vigilar el corte del propio motor.** En main, a quien heredaba el turno lo
cortaba el temporizador de `executeQuery` (`packages/query/src/execute.ts`), armado con lo que le
quedaba: la fuente lenta no se corta sola, y la prueba exigía el error de tiempo con `max: 1500`. La
prueba nueva solo mira lo que el motor le pide al conector (`heir.asked`), y la heredera termina
bien. Dos mutaciones lo muestran, cada una sola: que el temporizador use el límite entero en vez de
lo que queda, y que el error diga lo que quedaba en vez del límite. **Con las dos, la 1 del PR sigue
verde y la 1 de main da rojo.** Ninguna otra prueba lo miraba: `execute.test.ts` probaba que el
conector recibe lo que queda y el caso sin tiempo, pero no el temporizador con tiempo ya gastado.

**Arreglo:** una prueba en `packages/query/src/execute.test.ts`, «con tiempo ya gastado, el motor
corta en lo que queda aunque el conector no se corte solo…». Usa un conector que nunca entrega ni
escucha la señal, y temporizadores falsos: a los 999 ms de 1000 sigue abierta, y al llegar a 1000 se
corta con `max: 5000`. Las dos mutaciones dan rojo por aserción, en 5 ms. Va ahí, y no en la 1,
porque el corte del motor es un temporizador real: en la 1 solo daría rojo por plazo. La 1 sigue
cuidando que la espera llegue al motor como `elapsedMs`.

**Lo demás se comprobó y se sostiene** (mutaciones sobre `cf2f0ebf`, cada una sola, con el archivo
entero):

- La 1 da rojo si la espera deja de contar (`fromSource(waiting)`) o si el conector recibe el límite
  entero. Con «la caché no corta» se corta por plazo (5055 ms) y **las otras 50 del archivo pasan**:
  `drainedAtEnd` aguanta también un corte después de mover el reloj.
- La 2, la 3 y «una rociada» dan rojo sin tope por sujeto, sin tope global, con una ventana de
  10 s, con el registro en el reloj real, con cada bloqueo como otro sujeto y con el sujeto sin la
  dirección. Si el servicio deja de pasar la dirección, la ataja la primera prueba del archivo.
- **Las 13 líneas no eran de la app.** Con el archivo de main, cortar la 2 a los 250 ms hace caer la
  3. Con el del PR, cortada a los 30 ms, la 3 pasa. En el control la 2 se cortó en la misma
  corrida.
- La 5 da rojo si se aparta 1 s y también si no se aparta nada. La 4 da rojo en las variantes que
  usan la entrega si esta vive 60 s, y la guarda da rojo con una pausa nueva en la suite. La 7 da
  rojo, por plazo, si «sin caché» pasa por la caché.

**La medida.** Las siete, con sus archivos enteros, 10 veces con la carga de la compuerta y un solo
turno para la serie, sobre `cf2f0ebf`. La prioridad fue `nice` 15 y el Postgres de la copia sin tope
de CPU. La carga promedio del último minuto estuvo entre 38 y 110, más que en las series del
constructor (40 a 44). Salieron **8 de 10 en verde**. De las siete, **seis pasaron 10 de 10**. La 7
se cortó 1 vez, en la corrida 3, con carga 89: 6415 ms. Sus diez tiempos fueron de 1748 a 6415 ms;
las demás no pasaron de 2863 ms. Además cayeron, una vez cada una, dos pruebas que este PR no cambia y
que «Para las tareas que siguen» ya nombraba: «la fuente recibe exactamente una consulta» (2538 ms
contra su tope de 2500) y «con un plazo de espera de cinco cálculos» en Postgres.

**El rojo en «P».** «veinte peticiones iguales ocupan un solo lugar» y «si dos llamadas recogen el
mismo trabajo» están en archivos que el PR toca. La primera usa la fuente lenta una vez y la caché,
nada de lo que el PR cambió; la segunda no se leyó. En la serie no cayeron: midieron hasta 2229 y
2494 ms. En los registros de controles anteriores (`~/.mixto/ci-local/`) no aparecen cortadas.
Quedan en otro cambio.

**La declaración `reloj` de `query-cache.test.ts` no se sostiene.** Con una semilla constante
(`let queryClock = 1_000_000_000;`), las 51 pruebas del archivo pasan, así que la línea con reloj se
podía evitar. Queda como menor para la revisión: no cambia lo que la prueba prueba.

**La 7 cortada no hace falsa la medida del PR.** La condición de terminada nombra las tres
del cuerpo del issue (la 1, la 2 y la 3). Esas, la 4 y la 5 pasaron 10 de 10 también en esta serie,
con más carga que la del constructor. La 7 el PR ya la daba por no resuelta. Tampoco es un parche
donde cabía lo robusto: su pausa propia ya no está, y lo que le queda son veinte consultas de verdad
por la cola de lugares, con su base. Es la clase de otro cambio, cuya causa no se conoce. El camino que
nombra «Para las tareas que siguen» (abrir la barrera al perder un reclamo) cambia cómo da rojo su
mutación, no lo que tarda.

## El rojo del tren 638-666-672

Fecha: 2026-11-27. La compuerta del tren (`~/.mixto/ci-local/tren-638-666-672-7080307.log`,
«Motivos del rojo») cortó con carga dos pruebas de archivos que este PR cambia. Las dos medían la
máquina; ninguna es un defecto de la app.

**«con un plazo de espera de cinco cálculos, ninguna falla por tiempo»** (suite de la entrega, en
Postgres). Veinte peticiones esperan un cálculo de 200 ms de verdad con un plazo de 1000 ms de
verdad. El plazo de cada una empieza al llegar, y el cálculo no termina hasta que las demás ya lo
esperan (`crowd`): lo que tarda la ráfaga en estar esperando cuenta dentro de ese plazo. Con la
máquina cargada eso pasa de 800 ms y se cortan casi todas (19 de 20 en el tren y en la corrida 7
de la serie «antes»). **Arreglo:** la caché de resultados recibe el reloj con que cuenta `waitMs`
(`waitClock`, por defecto `performance.now`, el reloj monótono del ADR 0153). En esa prueba lo
mueve el cálculo: 200 ms cada uno. La espera de la ráfaga ya no gasta plazo, y sin la entrega
sigue fallando siempre: cinco cálculos en fila agotan el plazo. **Una prueba nueva** en
`result-cache.test.ts` fija la opción: con el reloj a 1 ms del plazo, quien espera sigue esperando
tres vueltas más; con el reloj en el plazo, se rinde en las vueltas siguientes. Cuenta reclamos
perdidos, no milisegundos. Las pruebas que miden el plazo real con el reloj por defecto siguen ahí
(«quien espera tiene su plazo…», «quien espera y se va…»).

**«muchas consultas enteras en espera no dejan sin turno a las de una fuente que lanza trabajos»**
(`query-jobs.test.ts`). No hay una espera parada: con tiempos temporales en la prueba, con carga
(promedio del último minuto de 8 a 15, tres corridas), los 25 pedidos tardaron 475, 555 y 621 ms
(cada uno de 12 a 114 ms) y la llamada que toma, 67 a 86 ms. Los pedidos son casi todo, y crecen
parejo con la carga: en la serie «antes» la prueba entera midió de 533 a 5332 ms. **Arreglo:** se
pide una consulta por la app y se copia 24 veces en una sola inserción. Cada copia va sellada para
sí: lo que se ejecuta se sella con el espacio y la consulta (`sealContext`, que ahora se exporta
para no repetir la regla), y una copia con el sello de otra falla como `unreadable_request`.
Siguen siendo 25, más que los trabajos de una llamada (`JOBS_PER_TICK`, 10), y la prueba lo exige.

**Visto al armar las copias:** `run_after` pierde los microsegundos al pasar por un `Date`, así que
una copia hecha con la fila leída queda antes que la original en la fila. Aquí no importa (las
copias se pueden correr), pero una prueba que copie filas de la cola y espere un orden tiene que
fijar ella las horas.

**Las dos de «P» que dejó la revisión, en otro cambio.** No tienen la misma causa que estas:

- «la fuente recibe exactamente una consulta…» exige que veinte consultas enteras terminen en menos
  de 2500 ms de verdad. No es un plazo de la app que se pueda inyectar: es lo que tardan las veinte
  con su base. En la serie «antes» no cayó (la prueba entera midió de 1270 a 3469 ms, con la
  preparación). Lo que cuida (que las diecinueve no esperen de más) es tiempo de verdad; cambiarlo
  por un conteo pide decidir qué conteo lo dice, y no se hizo.
- La 7, «sin la espera compartida serían veinte», pasa por la cola de lugares, que mira de nuevo
  cada 25 a 250 ms (`acquireSlot`), en tandas de tres. En la serie «antes» midió de 1266 a 3939 ms y
  no cayó. `runQuery` no deja inyectar esa espera. No se midió en qué se le va el tiempo.

### Lo medido en el relevo

Con `~/.mixto/relevos/642/tren.sh <etiqueta> 1 10 [copia]`: los cinco archivos de prueba que cambia
el PR, enteros, un vitest por paquete y los paquetes a la vez, como los corre K2; la carga de la
compuerta (`arrancarCarga`) y un `lockf` por corrida. Los registros quedan en
`~/.mixto/relevos/642/tren-*.log` y el resumen en `tren-*.txt`.

| Serie                              | Corridas | Promedio de carga (1 min) | Rojo                                                    |
| ---------------------------------- | -------- | ------------------------- | ------------------------------------------------------- |
| «antes» (`f27eadf0`, copia aparte) | 10       | de 5,9 a 72,8             | 1: «cinco cálculos» en Postgres, 19 de 20 rechazadas    |
| «después» (`95f9138b`)             | 10       | de 2,9 a 57,0             | 1: «una entrega que tarda más que su plazo…», ver abajo |

En «antes», «muchas consultas enteras» no cayó: midió de 533 a 5332 ms; en «después», de 149 a 1242 ms.
«cinco cálculos» en Postgres midió de 497 a 1202 ms en «antes» y de 311 a 1455 ms en «después».

**Cada una da rojo si se rompe lo que cuida** (`~/.mixto/relevos/642/mut.sh`, registros en `mut.txt` y `mut2.txt`; cada mutación sola, deshecha al terminar):

- Sin entrega (`readDelivery` no devuelve nada): «cinco cálculos» da rojo en las tres variantes, por
  aserción, 14 rechazadas, en 214 a 366 ms.
- Con el `result-cache.ts` de main (sin `waitClock`): la prueba nueva da rojo por aserción
  (`expected 'esperando' to be 'tiempo'`) en 86 ms. «cinco cálculos» pasa con ese código: es una
  guarda de lo que ya hacía la entrega, y se declara.
- La toma de las fuentes con trabajos sin su filtro de familia (`familyFilter` devuelve nada para
  `async`): «muchas consultas enteras» da rojo por aserción (`claimed: 10`) en 131 ms.

En «después» las corridas 7 a 10 se repitieron: a las 02:00:25 Docker terminó el Postgres de la
copia por memoria (`docker inspect -f '{{.State.OOMKilled}}' mixto-pg-arreglo-642` = `true`, salida
137), como el 26-nov en otro cambio, y esas corridas salieron con `ECONNREFUSED` sin correr nada. Sus
registros quedan en `~/.mixto/relevos/642/sin-base/`.

**Una tercera de la misma suite cayó en «después»** (corrida 4, cortada a los 5 s): «una entrega
que tarda más que su plazo en escribirse y llega después se borra al llegar», en Postgres. En
«antes» no cayó. Se arregló en la ronda 3 (abajo).

### La tercera: la entrega que tarda más que su plazo (ronda 3)

Fecha: 2026-11-27. La prueba arma una instancia con `operationMs: 50` y retiene la escritura de la
entrega hasta después de `serve`: esa escritura pasa el plazo siempre, a propósito. Pero el plazo
vale para **todas** las operaciones de la instancia, y las demás iban al adaptador de verdad.

**Lo medido** (un diagnóstico temporal con el mismo armado, `onError` anotado y la duración de cada
operación; su copia es `~/.mixto/relevos/642/zz-diag-642.test.ts.txt`, y lo corre
`~/.mixto/relevos/642/diag.sh <vueltas>` con la carga de la compuerta y, a la vez, las suites de
`apps/web` y `packages/query`, como K2):

- Sin carga, 30 de 30 vueltas siguen el camino previsto: solo falla la entrega, llega y se borra en
  menos de 100 ms.
- Con carga, sumando las tres series (200, 300 y 400 vueltas, promedio de carga de 16 a 30; la de
  200, con una versión anterior del guion, sin las otras suites a la vez), el
  reclamo nunca pasó de 50 ms (0 de 900), pero **soltar el reclamo sí**: en la serie de 400 tardó de
  51 a 65 ms en 8 vueltas, y en 5 de ellas contó como fallida (`release_failed`). Otra operación de
  la instancia pasa el plazo con carga, como se suponía; esa no cuelga la prueba.
- **Lo que la cuelga:** con el reclamo retrasado 60 ms (`DIAG_SLOW_CLAIM=60`), 5 de 5 vueltas dan
  `claim_failed`. La petición calcula sin coordinar, **sin entrega**, y la prueba espera para siempre
  `landed`, hasta el corte de vitest a los 5 s, sin aserción. Es la firma de la corrida 4
  (`Test timed out in 5000ms`, 5073 ms, contra 243 a 321 ms de esa prueba en las otras corridas).
- Había un segundo cuelgue posible: si el borrado tardío falla, la app lo calla
  (`.catch(() => undefined)`) y la prueba sondeaba con un tope de `Date.now() + 5000`, igual al corte
  de vitest: también salía como cuelgue.
- **Qué operación pasó el plazo en la corrida 4 no quedó registrado.** El reclamo es el único camino
  medido que cuelga la prueba, pero no se lo vio pasar de 50 ms sin forzarlo.

**`waitClock` no la tocó:** en este caso la petición gana el reclamo a la primera, y `waitClock` se
lee una sola vez, al empezar; nunca para contar lo que queda (con un espía, 20 de 20 vueltas dan una
lectura). El cuerpo de la prueba tampoco había cambiado. Que cayera en «después» y no en «antes» (1
de 10 contra 0 de 10) no muestra que el cambio la volviera más frágil.

**Arreglo (solo en la prueba):** al adaptador de verdad va solo la entrega (escribirla, borrarla y
mirarla). El reclamo, las lecturas y la suelta van a una caché en memoria de la prueba, que responde
sin pasar por el ciclo de eventos: `withDeadline` limpia su temporizador antes de que pueda vencer,
cargue lo que cargue la máquina. El plazo de 50 ms queda como una pausa que siempre vence para la
entrega retenida, no como una carrera. La variante de Postgres sigue probando lo suyo: la escritura
tardía llega y se borra en Postgres. Y la prueba falla por aserción, no por cuelgue:

- Después de `serve` afirma que el único fallo anotado fue `result_cache.delivery_failed`: si el
  escenario no ocurrió, da rojo con la lista de lo que falló.
- En vez de sondear cada 10 ms, el envoltorio anota cada borrado de la entrega. Una vuelta del ciclo
  de eventos después de que la escritura llega, el borrado ya se pidió (todo lo que lo lanza son
  microtareas); la prueba lo afirma, espera esa operación y mira que la entrada no está.
- `await sleep(10);` sale de la lista cerrada de esperas con reloj de la suite
  (`result-cache-delivery.test.ts`).

No se cambió la app. El otro camino era que `createResultCache` recibiera la función del plazo, como
recibe `waitClock`: otra costura en una ruta sensible, para un problema que estaba en cómo la prueba
armaba su instancia.

**Cada mutación, con `~/.mixto/relevos/642/mut-tercera.sh`** (registro en `mut-tercera.log`):

- Sin el borrado tardío en `deliver`: rojo por aserción en sus tres variantes (`expected [] to deeply
  equal [ Array(1) ]`). Con la prueba de antes, la misma mutación salía como cuelgue.
- Con cada operación del adaptador de Postgres 60 ms más lenta (más que el plazo): la prueba nueva
  pasa (255 ms) y la de antes (`869806f5`) se corta a los 5 s (`Test timed out in 5000ms`). Es la
  prueba que separa el arreglo: con una tasa natural tan baja, 10 de 10 sin el arreglo saldría la
  mayoría de las veces.

**La serie, con el arreglo** (`~/.mixto/relevos/642/tren.sh ronda3 1 10`, sobre `784f2b36`, los cinco
archivos de prueba del PR con la carga de la compuerta, como K2; registros en
`~/.mixto/relevos/642/ronda3-*.log`, resumen en `ronda3.txt`): **10 de 10 en verde**, con un promedio
de carga de 2,6 a 46,4. En Postgres, «una entrega que tarda más que su plazo…» midió de 93 a 220 ms,
«cinco cálculos» de 403 a 1044 ms y «muchas consultas enteras» de 184 a 1565 ms.
