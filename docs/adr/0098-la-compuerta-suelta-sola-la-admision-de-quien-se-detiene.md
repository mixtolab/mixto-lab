# 0098. La compuerta suelta sola la admisión de quien se detiene

Fecha: 2026-11-22. Estado: en main, sin revisar. Arreglo (N3, de la revisión de la
frontera F1-2). Es mantención de las pruebas: toca `packages/db/src/test-gate*.ts`, que no está en
[la lista de rutas sensibles](../plantillas/rutas-sensibles.md). Corrige una frase del
[ADR 0086](0086-tope-de-conexiones-para-toda-la-corrida-de-pruebas.md) ("Por qué no se traba").
Sigue el [ADR 0042](0042-plazos-de-las-pruebas.md) y el
[ADR 0092](0092-pruebas-que-no-dependen-de-cuanto-tarda-la-maquina.md): ninguna prueba nueva depende
de cuánto tarda la máquina. Lo marcado como propuesta no estaba pedido.

## Qué pasaba

El ADR 0086 dice que la compuerta no puede trabarse porque quien espera "no tiene lugares tomados".
Era cierto de los lugares, pero no de la **admisión**: el primero de la fila (el que lleva más de 5 s
esperando) toma el candado de admisión y se queda con él mientras junta lugares. Si ese proceso
**se detiene sin morir** (`SIGSTOP`, un proceso colgado, una máquina que se duerme, una red cortada
sin cerrar la conexión), la base no lo ve caído: su conexión sigue abierta y con ella la admisión.
Todos los demás rebotan en la admisión para siempre.

El revisor de la frontera F1-2 lo reprodujo: 70 lugares tomados, un archivo esperando hasta pasar
al frente, `SIGSTOP` sobre él y soltar los 70. Un archivo de pruebas de verdad no entró y falló al
cumplirse su espera con "otra reserva espera primero. Tienen lugares: nadie". Con los 72 lugares
libres, ningún archivo de ningún hilo entraba. Y el mensaje no decía quién tenía la admisión, porque
`describeHolders` miraba solo los lugares. Si el proceso **muere**, no pasa nada de esto: Postgres
suelta todo. Es el mismo caso que otro cambio (el turno de las migraciones) y el del primer arranque: vale la decisión del equipo del 20-nov-2026, **cortarlo solo**.

## Decisión

**La admisión y el "primero" pasan a ser candados de transacción, y la transacción lleva
`idle_in_transaction_session_timeout`.** Si quien los tiene deja de hablar, la base cierra su
conexión, y con la conexión se van sus candados; el siguiente entra. Nadie mata nada y nadie tiene
que dar una respuesta a tiempo para que esto funcione.

1. **El turno es una transacción.** Cada intento hace `begin`, luego
   `set_config('idle_in_transaction_session_timeout', <plazo>, true)` (`true` = solo en esta
   transacción) y recién después pide la admisión y, si es el primero, el "primero"
   (`pg_try_advisory_xact_lock`). El plazo existe antes de que haya algo que soltar.
2. **Los lugares siguen siendo candados de sesión**, los mismos de antes (ADR 0086): son de la
   conexión de la reserva y deben vivir mientras viva el archivo. Un candado de sesión tomado dentro
   de una transacción no se suelta al terminarla.
3. **Entrar es un solo paso: el `commit`.** Una vez que el intento tiene sus lugares, hace `commit`:
   eso suelta la admisión y el "primero" y termina el plazo (`set_config` local desaparece), sin un
   paso aparte de "apagar el plazo". La reserva solo se da por tomada cuando el `commit` respondió;
   la conexión queda sin plazo ninguno (una prueba lo mira: `show idle_in_transaction_session_timeout`
   da 0). Si la base la cerró antes, el `commit` falla y no queda tomado nada.
4. **Quien pierde el turno lo sabe y vuelve a la fila.** Una conexión ociosa que la base cierra
   emite `error` y `end` (medido con pg 8.23 y Postgres 16: SQLSTATE `25P03`, "terminating connection
   due to idle-in-transaction timeout"); sin un oyente, eso tumba al proceso. Las conexiones de la
   compuerta lo tienen desde que se crean, y cualquier error que sea la conexión cerrada (`25P03`,
   clase `57` o `08`, o la conexión ya cerrada) es "perdí el turno": el intento devuelve
   `busy` con el motivo ("perdió la conexión del intento (…): la base soltó lo que tenía y vuelve a la
   fila"), y el bucle de `acquireLease` pide otra vez. Un error de otra clase (una clave mala, un SQL
   roto) sigue siendo un error. El que vuelve conserva su antigüedad en la fila, así que sigue
   pasando al frente apenas puede.
5. **El plazo sale de la configuración de las pruebas.** `GateOptions.stallMs`, que
   `test-gate-setup.ts` lee de `MIXTO_TEST_GATE_STALL_MS` (como `MIXTO_TEST_GATE_WAIT_MS` y
   `MIXTO_TEST_CONNECTION_CAP`). Por defecto, 30 s (`DEFAULT_STALL_MS`). Un intento sano habla cada
   pocos milisegundos (el primero de la fila, cada 40 a 100 ms), así que 30 s dan un margen de más
   de 300 veces. El valor solo cambia **cuánto espera el resto cuando alguien se detuvo**, nunca si
   el resultado es correcto (ver abajo). Un valor que no es un entero desde 1 se rechaza.
6. **El mensaje nombra a quien tiene la admisión.** Cuando un intento rebota, el motivo que recibe
   `onWait` dice quién la tiene y cuánto lleva sin hablar ("otro proceso tiene la admisión:
   `mixto-test-gate:<archivo>`, sin hablar hace 12,3 s"), y lo mismo para el "primero". Se lee de
   `pg_locks` y `pg_stat_activity` con la misma conexión del intento, así que no suma conexiones al
   margen. Si ya la soltó, lo dice. El error de "esperó N s" suma "Tiene la admisión: …" a "Tienen
   lugares: …".

### Por qué una transacción y no `idle_session_timeout`

La alternativa era poner `idle_session_timeout` (Postgres 14 o más) en toda conexión de intento y
apagarlo al entrar. Se descartó por dos razones:

- **Ordena mal.** Para apagarlo hay que dar un paso aparte, y el orden importa: apagarlo con la
  admisión todavía tomada deja una ventana con admisión y sin plazo (el mismo problema otra vez), y
  soltar la admisión primero obliga a pensar qué pasa entre medio. Con el `commit`, soltar y quitar
  el plazo son la misma operación.
- **Es la decisión del equipo.** "`idle_in_transaction_session_timeout` solo en la transacción que
  migra": el mismo mecanismo y la misma forma. Existe desde Postgres 9.6 y no exige una versión
  nueva.

### Lo que se midió con un archivo de pruebas de verdad

La reproducción del issue con el espacio y el tope de fábrica: 70 lugares tomados por un proceso,
un `vitest` de un archivo que pasa al frente de la fila y se detiene con `SIGSTOP` (él y sus
procesos hijos), se sueltan los 70, y otro archivo pide su reserva con su configuración normal.

| Plazo del detenido (`MIXTO_TEST_GATE_STALL_MS`) | Espera del que pide | Entró a los | El detenido                   |
| ----------------------------------------------- | ------------------- | ----------- | ----------------------------- |
| 3 s                                             | 20 s                | 3 s         | sigue detenido, nadie lo mató |
| de fábrica (30 s)                               | 90 s                | 31 s        | sigue detenido, nadie lo mató |

Dos cosas que esto deja escritas:

- **Manda el plazo del proceso detenido, no el de quien espera.** Cada proceso fija el de su propia
  transacción: cambiar la variable solo en el archivo que espera no acorta nada.
- **La espera tiene que ser mayor que el plazo.** `MIXTO_TEST_GATE_WAIT_MS` por debajo de
  `MIXTO_TEST_GATE_STALL_MS` hace rendirse a un archivo antes de que la base suelte la admisión (la
  reproducción del revisor, con la espera bajada a 20 s, necesita un plazo menor a 20 s en el proceso
  que se detiene). La espera de fábrica es de 15 minutos.

Con la máquina cargada (16 procesos de CPU a propósito, dentro del turno) las cuatro pruebas nuevas
pasaron 15 de 15 vueltas.

### Qué supone, y qué pasa si falla

- **Supone que quien tiene la admisión habla seguido.** Si un proceso vivo pero lento (la máquina
  cargada) se queda más de `stallMs` sin hablar, la base le quita la admisión. No pierde nada de
  malas maneras: su siguiente consulta falla, lo detecta (punto 4), no da la reserva por tomada y
  vuelve a la fila. **No corre pruebas de más ni de menos**, porque el archivo solo empieza cuando el
  `commit` responde. Lo que cuesta es una vuelta de la fila.
- **Nunca deja entrar a más de lo que la compuerta permite.** Los lugares son candados de sesión: no
  hay forma de tenerlos sin tener la conexión. La admisión solo sirve para que dos procesos no se
  estorben a medias, y si la base se la quita a uno, los candados de sus lugares se van con su
  conexión; no hay un estado donde dos procesos crean tener los mismos lugares.
- **Un proceso que se detiene justo entre el `commit` y lo siguiente** ya es una reserva: tiene
  lugares y no admisión. Eso es el caso de abajo, no este.
- **Si el servidor no tiene el plazo** (cualquier Postgres desde el 9.6 lo tiene) el `set_config` da
  error, y es un error visible, no un plazo que no se cumple en silencio.

## Pruebas

En `packages/db/src/test-gate.test.ts`, contra el Postgres de prueba y con un proceso hijo de verdad
(`test-gate-fixture.ts`, ahora con las opciones de la fila y el plazo, y que cuenta por su salida cada
vez que no entra y cuando entra). Esperan hechos, no tiempos: la base dice quién tiene la admisión
(`pg_locks`), el sistema dice que el hijo está detenido (`ps`, estado `T`), y la salida del hijo
dice qué pasó. El plazo de 60 s de cada una es su tope, no lo que miden; el de la admisión es de
500 ms y la prueba pasa igual con la máquina lenta, porque quien pierde el turno por tardar vuelve a
la fila.

- **La reproducción del issue.** Un hijo pasa al frente de la fila con otro dueño de todos los
  lugares y queda detenido con `SIGSTOP` teniendo la admisión y el "primero". Se sueltan todos los
  lugares y otro archivo pide el tope entero: **entra sin que nadie mate al detenido** (que sigue
  vivo, sin haber dicho "listo"). Falla con el código de antes: el que espera termina con "otra
  reserva espera primero" a los 45 s de su `waitMs`.
- **El que estaba detenido despierta (`SIGCONT`).** Se entera de que perdió la conexión, lo dice,
  vuelve a la fila y **no entra** mientras el otro tiene los lugares (nunca hay más del tope); cuando
  se sueltan, entra con una reserva de verdad.
- **El mensaje.** Con un primero de la fila vivo, el motivo de `onWait` y el error final traen su
  nombre; y el error dice "nadie" cuando ya la soltó.
- **El plazo mal escrito** (0, 1,5, negativo) se rechaza con su motivo.

## Lo que no cubre

- **Un proceso detenido que ya tiene lugares** (un archivo de pruebas dentro, con su reserva) los
  sigue teniendo. La conexión de una reserva está ociosa todo el archivo, así que no se le puede
  poner un plazo de silencio sin cortar archivos sanos; los lugares de un archivo que se detiene
  vuelven cuando el proceso muere o cuando se cierra su conexión. Quita lugares, no la admisión: los
  demás siguen entrando mientras haya, y la reserva más grande esperaría. Queda abierto.
- **Otro cambio y el primer arranque** son el mismo caso con otro turno y no se arreglan aquí: otro
  cambio toca `packages/db/src/migrate*` (ruta sensible). El mecanismo de arriba les sirve tal cual:
  `begin`, `set_config('idle_in_transaction_session_timeout', <plazo largo de la configuración>,
  true)` y el candado como `pg_try_advisory_xact_lock` o `pg_advisory_xact_lock` dentro, y su prueba
  con `SIGSTOP`. Allí el plazo es de minutos, porque la transacción que migra sí calla entre
  sentencias mientras otra cosa trabaja.

## Para las tareas que siguen

- Un candado que alguien pueda tener sin hablar (un proceso detenido) va de transacción con
  `idle_in_transaction_session_timeout` local, y una conexión que la base cierra se trata como
  "perdí el turno", no como un error. No se arregla con un plazo del lado del cliente ni matando
  procesos: eso depende de quien está detenido.
- Una conexión nueva de la compuerta se crea con `newGateClient`, que ya trae el oyente de `error`.
  Una conexión `pg` ociosa sin oyente tumba el proceso cuando la base la cierra.
- Quien cambie `DEFAULT_STALL_MS` mantiene la cuenta: tiene que ser mucho mayor que lo que un intento
  sano calla (decenas de milisegundos, más lo que tarde una máquina cargada en despertarlo).
- Quien resuelva otros cambios puede copiar `beginTurn` y `lostTurn` de `test-gate.ts`.
