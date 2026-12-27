# 0102. El aviso de la espera y los casos que se arman

Fecha: 2026-11-22. Estado: en main, sin revisar. Arreglo (N2, lo que dejó abierto otro
cambio). Es mantención de las pruebas: toca `packages/db/src/test-gate*.ts`, que no está en
[la lista de rutas sensibles](../plantillas/rutas-sensibles.md). Completa el
[ADR 0098](0098-la-compuerta-suelta-sola-la-admision-de-quien-se-detiene.md) (que sigue valiendo) y
sigue el [ADR 0042](0042-plazos-de-las-pruebas.md) y el
[ADR 0092](0092-pruebas-que-no-dependen-de-cuanto-tarda-la-maquina.md): ninguna prueba nueva depende
de cuánto tarda la máquina. Lo marcado como propuesta no estaba pedido.

## Qué pasaba

1. En una corrida real, `test-gate-setup.ts` no pasaba `onWait`: quien esperaba en la compuerta no
   decía nada hasta el error final, a los 15 minutos. Quien mira la terminal no sabía si el archivo
   esperaba, a quién ni desde cuándo.
2. Las pruebas de un proceso detenido armaban su caso esperando un hecho (el hijo tiene la admisión)
   y deteniéndolo, y daban por armado lo que no habían mirado: si la máquina congelaba al hijo más
   que el plazo justo en ese instante, la base le quitaba la admisión antes del `SIGSTOP`, el caso
   quedaba vacío y la prueba podía pasar sin haber probado nada.
3. Un proceso detenido que ya tiene lugares (un archivo de pruebas adentro) los sigue teniendo y
   nada lo hace visible.

## Decisión

### 1. El aviso mientras se espera

`test-gate-notice.ts` (nuevo). `waitNotifier` recibe cada intento que no entró (`onWait`) y escribe
**un aviso** que nombra al archivo, cuánto lleva esperando, el motivo, **quién tiene los lugares**
(con cuánto lleva sin hablar su conexión) y **quién tiene la admisión**. No es un registro:

- el primero sale apenas el archivo empieza a esperar;
- los siguientes se espacian el doble cada vez: 30 s, 60 s, 120 s… hasta 5 minutos
  (`DEFAULT_NOTICE_MS`, `MAX_NOTICE_MS`). En los 15 minutos de espera de fábrica salen 6 avisos por
  archivo. El primero se cambia con `MIXTO_TEST_GATE_NOTICE_MS` (propuesta);
- solo sale uno a la vez por archivo: si leer quién tiene qué tarda más que el espacio, no se apilan.

`acquireLeaseWithNotices` pone el aviso y es lo que llama **cada archivo de pruebas**
(`test-gate-setup.ts`, por la salida de errores) y el proceso hijo de las pruebas de la compuerta
(por su salida): lo que ve una prueba es lo que ve una corrida real. Leer quién tiene qué
(`describeGateHolders`, que ya usaba el error final) abre una conexión de la compuerta de unos
milisegundos, como cada intento: sale del margen, no del tope. Si no se puede leer, el aviso sale
igual con "no se pudo leer".

El reloj y la salida entran por parámetro, así que la prueba de la regla (uno al empezar, ninguno
entre medio, el doble después, el tope) corre con un reloj de mentira y no depende de la máquina.

### 2. Los casos que se arman

Cada prueba que detiene un proceso (`stoppedHead`) **comprueba, después de detenerlo**, que el caso
es el que dice ser (`unarmedReason`): el hijo tiene la admisión **y** el "primero" (la base lo dice,
`pg_locks`), todavía no entró, y quien llena el tope sigue teniendo sus lugares. Se mira después del
`SIGSTOP` y no antes: un hijo detenido no puede perder nada por sí mismo, así que lo que la base
muestra entonces es lo que tenía al detenerse.

- Si la base le quitó la admisión antes del `SIGSTOP` (la máquina lo congeló más que el plazo), lo
  despierta (`SIGCONT`) y lo arma de nuevo, hasta 5 veces. Cada vuelta se comprueba.
- Si no se arma, la prueba **falla** con "el caso no se armó: …" y el motivo (qué faltaba y quién lo
  tenía). Nunca pasa vacía.
- Esperar el armado ya no depende del plazo de la prueba: `untilArmed` espera un hecho y, pasados
  50 s (`ARM_LIMIT_MS`), se rinde con su motivo en vez de agotar los 60 s de la prueba con un "timed
  out" sin explicación. Ese límite no mide nada: solo decide cuándo una prueba que no puede armarse
  falla con palabras. En una máquina que tarde más de 50 s en arrancar un proceso la prueba falla
  diciéndolo; nunca pasa sin haber probado.
- Hay pruebas de las pruebas: un hijo que nunca pasa al frente hace fallar a `stoppedHead` con el
  motivo, y `unarmedReason` dice cuál de las tres cosas faltaba. Romper a propósito cada paso del
  armado hace fallar su prueba (ver "Lo medido").

### 3. El proceso detenido que ya tiene lugares: no hay salida robusta, y queda abierto

Lo que se estudió:

- **Un plazo de silencio sobre la reserva** (`idle_session_timeout` o
  `idle_in_transaction_session_timeout`): la conexión de una reserva está callada todo el archivo,
  porque el archivo corre en otro lugar del proceso. Un plazo cortaría archivos sanos. Descartado.
- **Que los lugares de un proceso muerto se suelten solos:** ya pasa (candados de sesión de Postgres,
  ADR 0053). No sirve para el detenido: sigue vivo, y el sistema operativo sigue respondiendo por él
  a la red, así que ni el `tcp_keepalives_*` de la conexión lo ve caído.
- **Un latido desde un hilo aparte** (un `worker_thread` con su conexión dueña de los lugares, que
  `SIGSTOP` detiene junto con todo el proceso, pero un archivo ocupado en CPU no): distinguiría al
  detenido del ocupado. Pero obliga a mover la conexión de la reserva a otro hilo, a sumar una
  conexión por archivo (el tope se calculó con una), y a decidir qué pasa con un archivo que se
  despierta sin lugares a mitad de una prueba. Es un rediseño de la reserva, no un arreglo, y por
  la regla del repo (la solución robusta, no el parche) no se entrega a medias aquí.

Lo que sí se hace es que **se vea**: el aviso y el error final dicen qué lugares tiene cada proceso
y cuánto lleva su conexión sin hablar (`mixto-test-gate:<archivo>: 4 (sin hablar hace 312,0 s)`).
Ojo con la lectura: una reserva sana también está callada, así que el dato dice de quién se trata y
desde cuándo, **no** si está detenido; quien ve un archivo con lugares y 40 minutos de silencio puede
mirar su proceso (`ps`, estado `T`). Queda abierto en el PR.

## Qué supone, y qué pasa si falla

- **Supone que quien espera puede abrir una conexión corta para leer quién tiene qué.** Si no hay
  lugar en el servidor, el aviso dice "no se pudo leer" y sale igual: no cuelga ni suma conexiones.
- **Supone que el aviso no entra en lo medido** (salida de errores de un archivo). Si la salida está
  cerrada, `console.error` no tira al archivo: la espera sigue.
- **Supone que el hijo detenido, visto después del `SIGSTOP`, mantiene lo que la base dice que tiene.**
  Si la base se lo quita justo entre el `SIGSTOP` y la lectura (la máquina congeló a quien prueba
  más que el plazo), el caso se desarma, se vuelve a armar y, si no se puede en 5 vueltas, falla
  diciendo por qué. Nunca pasa vacío.
- Nada de esto pierde ni corrompe datos: son pruebas y mensajes.

## Para las tareas que siguen

- Una espera que puede durar avisa por `acquireLeaseWithNotices` o por `waitNotifier` (con el reloj
  y la salida por parámetro, para probar la regla sin esperar), no con un `console` suelto.
- Una prueba que arma un caso con un proceso detenido comprueba que el caso se armó **antes** de
  comprobar lo demás, con un motivo escrito, y se rinde con un motivo y no con el plazo de la prueba.
- El proceso detenido que ya tiene lugares sigue abierto. Quien lo retome parte del tercer punto:
  la salida es mover la reserva a una conexión que un hilo aparte mantenga viva, y es un rediseño.
