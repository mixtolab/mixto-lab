# 0075. El reclamo de la caché tiene dueño: renovar y soltar solo si es mío

Fecha: 2026-11-20. Estado: aceptada, revisada (ver "Cambios de la revisión", al final). Arreglo (N3, decisión 5 del equipo en otro cambio). Lleva revisión propia por pedido del issue: toca la caché de resultados y el contrato
de la caché. Ninguna ruta de `docs/plantillas/rutas-sensibles.txt` cambia. Lo marcado como
propuesta no estaba pedido.

## Qué pasaba

La caché de resultados (ADR 0041) reclama una consulta con `setIfAbsent`, y quien gana la
renueva mientras calcula y la suelta al terminar. Renovaba con un `set` sin condición, que además
cambiaba el valor del reclamo por `"renewed"`, y soltaba con un `delete` sin condición. Si el
proceso A se quedaba más de 15 segundos sin renovar, su reclamo vencía y B lo tomaba. Al volver, A
renovaba encima del reclamo de B (y lo dejaba a nombre de nadie) y, al terminar, lo borraba. Un
tercero C entraba y calculaba lo mismo otra vez. El ADR 0041 lo aceptó ("una consulta de más,
nunca un resultado ajeno") porque el contrato de la caché no tenía "renovar o borrar si es mío".

## Decisión

El contrato `Cache` suma dos operaciones. Las dos comparan y escriben en un solo paso atómico,
igual que `setIfAbsent`:

- `renewIfOwner(key, owner, { ttlMs })`: si la clave existe, está vigente y su valor es `owner`,
  le da `ttlMs` más desde ahora, **sin cambiarle el valor**, y devuelve `true`. En cualquier otro
  caso no toca nada y devuelve `false`.
- `releaseIfOwner(key, owner)`: borra la clave solo si está vigente y su valor es `owner`, y dice
  si la borró.

**El dueño** es un texto que `setIfAbsent` guardó como valor del reclamo. La caché de resultados
usa un `randomUUID()` por intento de reclamo (ya era así): no se repite entre procesos ni entre
reclamos del mismo proceso, y no es un número de proceso ni un nombre fijo.

**Qué hace la caché de resultados** (`result-cache.ts`):

- Quien gana el reclamo pasa su dueño a `leader`, que renueva y suelta solo con él.
- Si renovar devuelve `false`, el reclamo venció sin que alcanzara a renovarlo. Hay dos casos
  (desde la revisión):
  - **Está libre.** Lo vuelve a reclamar con su mismo dueño, con `setIfAbsent` (atómico: si otro
    llega a la vez, gana uno solo), lo anota (`result_cache.lease_retaken`) y sigue renovando.
    Así quien llegue después espera, en vez de calcular lo mismo a la par.
  - **Otro lo tomó** (ese `setIfAbsent` pierde). No lo toca, lo anota una vez
    (`result_cache.lease_lost`) y **sigue calculando y guarda el resultado igual**: la llave dice
    que es la misma consulta. Cada latido vuelve a mirar, y si el reclamo queda libre (el otro
    terminó o murió) lo retoma. Si al terminar no es suyo, soltar devuelve `false` y no toca
    nada: lo que hay en la caché es de otro. Qué fecha lleva lo que guarda está en "Cambios de la
    revisión", punto 3.
- Si renovar **falla** (error del adaptador), no es haber perdido el reclamo: se anota
  (`result_cache.renew_failed`) y el siguiente latido lo vuelve a intentar.
- Las renovaciones **no se esperan entre sí**: una que no termina no frena a las siguientes. Y
  quien calcula **tampoco las espera al terminar** (cambió con otro cambio, ADR 0083): cierra el latido
  y suelta, y la renovación que quedó en vuelo suelta ella misma lo que gane. Desde la revisión tienen tope: con tres sin respuesta no se lanza otra hasta que una vuelva (ADR 0083,
  "Cambios de la revisión", 2).

## Qué tiene que cumplir un adaptador de la caché (Redis, tarea 29, y los que lleguen)

La suite de conformidad (`describeCacheConformance`) prueba todo esto con la caché en memoria y la
de Postgres. Un adaptador nuevo la pasa completa, y además cumple:

1. **Atómico.** Comparar el dueño y escribir o borrar es una sola operación del servicio. Nunca
   leer y después escribir: entre las dos, otro pudo tomar el reclamo. En Postgres es una sola
   sentencia (`update … where key = $ and value = $ and vigente`, y el `delete` igual); si otra
   llamada cambia la fila a la vez, la base hace esperar a esta hasta que la otra termina y vuelve
   a evaluar la condición sobre la fila ya cambiada. En memoria no hay nada entre comparar y
   escribir. **En Redis** va como un script Lua, que Redis corre sin interrupción:
   `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`
   para renovar, y el mismo `if` con `del` para soltar. Un `GET` seguido de un `SET` o un `DEL`
   desde el cliente **no** cumple, y tampoco `WATCH` si se deja sin reintentar.
2. **Vencido cuenta como ausente.** Renovar o soltar una entrada vencida devuelve `false` y no la
   revive, aunque el servicio todavía la guarde (en Postgres la fila sigue hasta la limpieza; en
   Redis ya no existe). Si no, los adaptadores se separarían justo en el reclamo que venció.
3. **La renovación no cambia el valor**, solo el vencimiento, que cuenta desde ahora (no suma al
   anterior).
4. **Igualdad por texto.** El dueño se compara con el valor tal como lo guardó `setIfAbsent`, es
   decir, el texto JSON de un string (`"abc"`, con comillas). Por eso el dueño es solo un string:
   no hay orden de claves ni números que comparar. Un valor guardado que no es un string (el
   número 1) no es de nadie: `"1"` no lo renueva ni lo suelta.
5. **Valida igual que `set`.** Clave de 1 a 512 caracteres sin control, `ttlMs` entero positivo
   (en `renewIfOwner` es obligatorio) y dueño de tipo texto; si no, `validation_failed`.
6. **Devuelve si lo logró.** `true` solo si renovó o borró; `false` sin lanzar si no era suyo.
   Lanzar queda para fallos del servicio.

## Lo guardado y las versiones

- **No hay migración ni cambia la forma de lo guardado.** El valor del reclamo ya era un string
  en `cache_entry.value`; solo cambia cuál: antes `"renewed"` después de la primera renovación,
  ahora siempre el dueño.
- Una caché se puede vaciar sin perder datos: se guardan resultados que se vuelven a calcular.
- **Una instancia vieja y una nueva no se cruzan** porque, por la decisión del equipo del 20-nov-2026, para actualizar se detienen antes todas las instancias viejas: no se construye
  convivencia entre versiones sobre la misma base. Si igual pasara, el peor caso es el que el ADR
  0041 aceptaba: un reclamo con `"renewed"` (de una instancia vieja) no es de ningún dueño nuevo,
  así que el nuevo ve `lease_lost`, sigue calculando y guarda su resultado; y una instancia vieja
  puede renovar o borrar el reclamo de una nueva. En los dos casos, una consulta de más, nunca un
  resultado ajeno, y el reclamo vence solo a los 15 segundos.

## Supuestos

- **El dueño no se repite.** `randomUUID()` por reclamo. Si se repitiera (no pasa), dos procesos
  se creerían dueños del mismo reclamo y el efecto sería el de antes: una consulta de más.
- **El reclamo sigue venciendo en 15 segundos.** Un proceso detenido más tiempo lo pierde si otro
  lo tomó entretanto; si está libre cuando vuelve, lo retoma. En ningún caso pierde ni daña el
  reclamo de otro; lo que pasa con su propio cálculo se dijo arriba. Si falla lo supuesto, lo que
  pasa es una consulta de más, nunca un dato perdido.

## Para las tareas que siguen

- **Tarea 29 (Redis).** Implementa `renewIfOwner` y `releaseIfOwner` con scripts Lua como se
  dice arriba y corre `describeCacheConformance`. La prueba de `cache.test.ts` que fuerza el
  cruce con conexiones de verdad es solo de Postgres, porque se apoya en el candado de fila de
  esa base. En Redis la garantía es el script único; la suite comprueba el resultado, y conviene
  sumar una prueba con dos clientes reales.
- Quien use `setIfAbsent` para reclamar algo (la cola de consultas, otro servicio) usa un dueño
  que no se repite y renueva y suelta con estas dos operaciones, nunca con `set` y `delete`.
- Quien guarde algo en una clave de reclamo con `set` o `delete` pisa al dueño sin preguntar: esas
  dos siguen existiendo para entradas que no son reclamos.

## Cambios de la revisión

Revisión propia (Fable 5.2, esfuerzo alto, 2026-11-20), contra Postgres 16.16. Un
hallazgo grave, arreglado con sus pruebas, en otro cambio hacia `claude/arreglo-155`. El
contrato y los dos adaptadores aguantaron; lo que cambió está en la caché de resultados.

### Lo que aguantó

- **Atómico de verdad en Postgres.** Se forzó el cruce con dos grupos de conexiones y el reloj de
  la base, sin reloj de prueba. A reclama con un plazo real de 20 a 26 ms. Justo en el borde del
  vencimiento salen a la vez, en orden rotado: B reclama, A renueva, A suelta y B renueva. Fueron
  12 000 vueltas en tres corridas. En las dos que se contaron (8000 vueltas), B ganó 3431 y 3567
  veces y A renovó a tiempo 416 y 319, así que el borde se pisó por los dos lados. Nunca hubo dos
  dueños: en ninguna vuelta A renovó y B reclamó sin que A soltara entre medio, y cada vez que B
  reclamó la fila quedó suya y con su plazo. En 9 y 11 vueltas no ganó nadie (B llegó un instante
  antes del vencimiento y A un instante después): es lo correcto, ninguno se cree dueño.
- **El vencimiento lo decide el reloj de la base.** La instalación arma la caché sin reloj propio
  (`createCacheFromConfig`), así que renovar, soltar y reclamar comparan contra `now()` de
  Postgres. Dos instancias con relojes distintos ven vencer el reclamo en el mismo instante.
- **Las pruebas del PR, con las piezas quitadas de a una** (19 cambios, sin dejarlos en el repo).
  Cayeron 16: sin comparar el dueño, sin la condición de vigencia, leyendo y después escribiendo,
  cambiando el valor al renovar o sumando al plazo anterior, en cada adaptador; y en la caché de
  resultados, renovar con `set`, soltar con `delete`, un dueño fijo por proceso y no anotar el
  reclamo perdido. Las tres que sobrevivían eran de la caché de resultados (seguir renovando
  después de perder, tratar un fallo al renovar como pérdida y no esperar las renovaciones antes
  de soltar); con el punto 1 ya no sobrevive ninguna.
- **Ninguna prueba se aflojó.** La del proceso caído rompe ahora `renewIfOwner` en vez de `set`,
  que es por donde se renueva; lo que comprueba es lo mismo.

### 1. Grave, arreglado: si el reclamo vencía y nadie lo tomaba, quien calculaba lo abandonaba

El PR dejaba de renovar apenas `renewIfOwner` decía `false`, también cuando el reclamo estaba
libre. Antes el `set` sin condición lo volvía a poner, así que el arreglo quitó algo que
funcionaba: en ese caso, quien llegaba después encontraba el reclamo libre y calculaba lo mismo a
la par. Es lo que el issue pide evitar ("un tercero entra y calcula lo mismo otra vez"), ahora en
el caso vecino. No cruza ni pierde datos: es una consulta de más que antes no había. Tratarlo
como grave es criterio del revisor, por ser una regresión en lo mismo que el issue arregla.

- **Reproducción.** A reclama y sus renovaciones quedan retenidas. Su reclamo vence y nadie lo
  toma. A vuelve y sigue calculando. Llega D. Con el código de main: D espera y recibe lo de A, un
  cálculo. Con el PR: A anota `lease_lost`, D reclama y calcula, dos cálculos a la vez.
- **Arreglo** (`result-cache.ts`, `leader`). Cuando renovar dice `false`, se vuelve a reclamar
  con el mismo dueño, con `setIfAbsent`. Si gana, sigue de dueño. Si pierde, otro lo tomó: no lo
  toca y lo anota una vez. No hay nada entre leer y escribir: cada paso es una operación atómica
  del contrato, y si otro reclama a la vez gana uno solo.
- **No se decide una sola vez.** El PR dejaba de renovar para siempre al perder. Ahora cada latido
  vuelve a preguntar: si el otro termina o muere y el reclamo queda libre, lo retoma. Así nada
  depende de cuánto tarde un paso.
- **Dos renovaciones tardías a la vez.** Una retoma el reclamo y la otra lo ve ocupado, por su
  propio dueño. Antes de darlo por ajeno, pregunta otra vez si es suyo. Una primera versión de
  este arreglo lo resolvía con una renovación a la vez, y se descartó: una renovación que no
  termina habría frenado a las siguientes y el reclamo habría vencido, que es la misma falla.
- **La espera antes de soltar ahora importa.** Una renovación que terminara después de soltar
  vería el reclamo libre y lo retomaría, sin nadie que calcule: quedaría puesto hasta vencer. Ya
  se esperaba; no tenía prueba, y ahora la tiene. _(Esa espera se quitó en otro cambio: una renovación
  que nunca responde dejaba a `serve` sin volver. Ver "Cambios de otro cambio".)_
- **Pruebas** (`result-cache.test.ts`, cinco nuevas). Las que dependen del vencimiento usan un
  reloj que mueve la prueba: el reclamo vence cuando la prueba lo dice, no por el tiempo real.
  1. Vencido y libre: dos renovaciones de A vuelven tarde y a la vez; A retoma con su mismo
     dueño, no anota pérdida, sigue renovando, y D intenta tres veces, no gana y no calcula. Sin
     el arreglo falla.
  2. Otro lo tomó: A lo anota una sola vez aunque siga mirando, y lo retoma cuando el otro suelta.
  3. Una renovación que no termina no frena a las siguientes.
  4. Una renovación que termina después del cálculo no deja el reclamo puesto.
  5. Un fallo al renovar se anota y el latido siguiente renueva.

  Catorce cambios al `leader`, de a uno y sin dejarlos en el repo, hacen caer alguna prueba.

### 2. Para quien escriba el adaptador de Redis (tarea 29)

El contrato se puede cumplir en Redis sin suponer nada de Postgres ni de la memoria. Lo que este
ADR no decía claro:

- **El reloj es el del servicio.** Vencido o vigente lo decide el reloj de Redis (el plazo de la
  clave), nunca el del proceso que llama. En Postgres es `now()`.
- **Qué se compara.** `ARGV[1]` es el texto JSON del dueño, con sus comillas (`"abc"`), que es lo
  que `setIfAbsent` dejó guardado. `ARGV[2]` son milisegundos.
- **Retomar no pide nada nuevo:** es `setIfAbsent`, que en Redis es `SET clave valor NX PX plazo`.
- **La suite vence las entradas con `clock.advance`**, desde antes de este PR (todos los casos de
  vencimiento, no solo los nuevos). Un adaptador que deja el plazo a Redis tiene que resolver
  cómo corre esos casos. Si para eso guarda el vencimiento junto al valor, el script de arriba
  cambia: la comparación del dueño y la de la vigencia se hacen sobre lo guardado, dentro del
  mismo script. Lo que no cambia es la regla: un solo paso, en el servicio.
- **Un reclamo sin plazo** (`setIfAbsent` sin `ttlMs`): renovarlo le pone plazo y soltarlo lo
  borra. Se corrió con los dos adaptadores y lo hacen así; la suite no tiene ese caso (lista de
  menores).

### 3. Lo que no era de este PR: la fecha de lo que guarda quien calcula

**Nota del 27-dic-2026:** ya está arreglado: el camino directo fecha al empezar a calcular, como `put`.
Lo que sigue describe cómo era entonces.

Este ADR decía que quien pierde el reclamo guarda su resultado "igual que con `put`". No es
igual: `put` fecha lo guardado desde que empezó el cálculo, y el camino directo
(`computeAndStore`) lo fecha al terminar. Reproducción, con política de 60 segundos: A lee la
fuente en t0 y se detiene 100 s; B toma el reclamo, calcula y guarda lo nuevo; A vuelve y guarda
encima lo que leyó en t0, fechado después que lo de B. A los 156 s de t0 se entrega desde la caché
lo que A leyó en t0: un resultado más viejo de lo que permite su política.

- Pasa **igual con el código de main**, y pasa **igual sin perder ningún reclamo** (A sola,
  detenida el mismo rato). No lo trae ni lo empeora otro cambio: la causa es fechar al terminar.
- Ya estaba anotado en el ADR 0041 ("El camino directo también fecha al terminar", acotado por el
  tiempo de la consulta) y es una pregunta abierta para el equipo, sin issue: ¿el camino directo
  debería fechar al empezar, como `put`?
- No se arregló aquí. No guardar cuando se perdió el reclamo sería un parche: quien calcula se
  entera de la pérdida hasta un latido tarde, no cubre el caso sin pérdida, y deja la causa.
  Lo robusto es fechar al empezar y no guardar lo que ya venció, que es lo que hace `put`.

### 4. Lo ya guardado

La forma no cambia y no hay conversión. Un reclamo escrito por la versión anterior (con el valor
`"renewed"`) no es de ningún dueño nuevo: nadie lo renueva ni lo suelta, y vence solo en 15
segundos o menos. Con la decisión del equipo de otro cambio no hay instancias viejas vivas al arrancar las
nuevas, así que ese reclamo queda huérfano: quien pida esa misma consulta en esos segundos espera
a que venza (o su propio plazo, si es más corto) y después calcula. No se pierde nada.

## Cambios de otro cambio (menores de la revisión)

### Grave, de antes: una renovación que nunca responde dejaba a `serve` sin volver (punto 10)

La revisión lo dejó sin comprobar ("ya era así en main"). Se reprodujo con una caché de prueba
cuya renovación no responde: `serve` no vuelve, con el resultado ya calculado. Es una espera que
se cuelga, así que salió de la cola de menores. Se arregla en el [ADR 0083](0083-quien-calcula-no-espera-renovaciones-que-no-responden.md):
quien calcula no espera sus renovaciones; cierra el latido y suelta, y la que quede en vuelo
suelta ella misma lo que gane, con su dueño. Supone que el reclamo vence en `leaseMs` si la
respuesta de esa renovación nunca vuelve; lo que sigue abierto (el pool de Postgres sin plazo por
operación) está en el 0083.

### Para la tarea 29 y propuestas

- **Cómo vence un adaptador que deja el plazo a Redis** (punto 6). La suite de conformidad vence
  las entradas con `clock.advance`, también la de reclamos con dueño (los casos "vence justo",
  "borde del vencimiento" y "sin plazo" de este PR incluidos). Redis no tiene reloj que mueva la
  prueba. Tres salidas, a decidir en la tarea 29: (a) que el adaptador guarde el vencimiento junto
  al valor y compare contra el reloj de la prueba, y corra los scripts sobre eso; (b) que la suite
  pida al adaptador una función `advance` (Redis: esperar de verdad con plazos de milisegundos, o
  `DEBUG SLEEP`/un reloj simulado de la prueba); (c) una suite de vencimiento aparte para los
  adaptadores con plazo del servicio, con plazos reales cortos y sin comprobar el borde exacto.
  Sea cual sea, el borde (un instante antes gana quien renueva, en el instante gana quien
  reclama) se tiene que poder comprobar.
- **El evento `result_cache.lease_retaken` es propuesta, no pedida.** Lo anota quien
  retoma un reclamo vencido y libre. Si la tarea 29 lo quiere
  de otro modo o sin él, se cambia sin tocar el contrato `Cache`.
- **Reclamo sin plazo** (punto 5): ahora está en la suite (renovarlo le pone plazo; soltarlo lo
  borra). Un adaptador de Redis tiene que cumplirlo: `SET NX` sin `PX` y renovar con `PEXPIRE`.

### Las pruebas que no probaban lo que decían (puntos 1 a 5)

1. "Si A suelta justo cuando B reclama" pasaba aunque `releaseIfOwner` no comparara el dueño:
   A recibía `false` solo porque su reclamo estaba vencido. Ahora fuerza el cruce con el candado
   de fila: la suelta de A se evalúa contra la fila de B, que está vigente; lo único que impide
   que la borre es comparar el dueño. Lo mismo para la renovación.
2. Las treinta renovaciones a la vez: B nunca era dueño. Ahora B reclama antes de la ráfaga
   (el reclamo de A venció, con el reloj de la prueba), y las de A dan `false` y las de B `true`,
   y el plazo final es el de B.
3. El cruce en el borde del vencimiento está en la suite de conformidad, con los dos adaptadores y
   el reloj de la prueba: un instante antes gana quien renueva; en el instante, quien reclama; nunca
   los dos. La reproducción con el reloj de la base (12 000 vueltas, arriba) se hizo a mano y no
   quedó en el repo: depende de cuánto tarda la base en cada paso, y una prueba así no es
   determinista.
4. La prueba usaba `leaseMs: 300` con tiempo real: si los latidos de B se atrasaban más
   de 300 ms, un tercero reclamaba y la prueba caía. Ahora el vencimiento lo marca el reloj de la
   prueba.
5. El reclamo sin plazo está en la suite.
