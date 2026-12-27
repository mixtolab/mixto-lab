# 0129. El rastro de un paquete que no terminó

Fecha: 2026-11-23. Estado: aceptada, revisada. Arreglo, N3, de mantenimiento.
Toca rutas sensibles (`scripts/compuerta/` y `.github/workflows/ci.yml`): pasa por revisión propia.
Sigue el [ADR 0119](0119-la-compuerta-de-pruebas-desde-main.md) (la compuerta) y el
[ADR 0107](0107-las-suites-de-un-servicio-real-no-se-saltan-calladas.md) (una suite que necesita un servicio no se salta).
Lo marcado como propuesta no estaba pedido.

## Qué pasaba

El 23-nov-2026, en el control, tres paquetes (`apps/web`, `packages/db`,
`packages/platform`) pasaron el tope de 15 minutos de la compuerta. De eso solo quedó una línea,
"no terminó en 15 min: posible cuelgue": la salida se borra al terminar el comando, y nadie guardó
qué procesos seguían vivos ni qué esperaba la base. El mismo árbol corrió en 91 s al repetirse, así
que el cuelgue es intermitente y no se pudo buscar su causa. Además, el corte de un paquete dejaba a
sus pruebas fuera de la corrida P, y la comparación "ninguna prueba de main desaparece" las contaba
como desaparecidas: "desaparecen 3013", 211 motivos de rojo que no eran ciertos y tapaban los tres
reales.

## Decisión

**Al pasar su tope, antes de matarlo, el paquete deja un rastro en un archivo que sobrevive a la
corrida.** Lo guarda `scripts/compuerta/rastro.mjs`; lo llama `correr` (`ejecutar.mjs`) con la opción
`alVencer`, para la corrida de vitest de cada paso (P, A, C) y para el listado de las pruebas de main.
El rastro trae:

1. el final de la salida del paquete (hasta 100 000 caracteres) y lo que vitest tenía en marcha:
   los archivos y las pruebas que empezaron y no terminaron, según el reportero de la compuerta
   (`reportero.mjs`, que ahora anota inicio y fin de cada archivo y de cada prueba). Hace falta porque
   con el informe JSON vitest no escribe nada hasta el final, y sin eso la salida de un paquete
   colgado sale vacía;
2. los procesos de su grupo y los que cuelgan de ellos aunque estén en otro grupo, con su estado,
   su tiempo y su línea de comando (`ps -axo`, que sirve igual en macOS y en Linux);
3. de la base, con `TEST_DATABASE_URL` (que la compuerta ya exige: no se lee ningún `.env`): las
   sesiones que no están ociosas o están bloqueadas (`pg_stat_activity`: estado, `wait_event_type`,
   `wait_event`, tiempo, quién las bloquea y la consulta sin valores), los candados sin conceder
   (`pg_locks`) y, por sesión, cuántos candados consultivos tiene concedidos: las reservas de las
   pruebas son candados consultivos de sesión (ADR 0098), y así se ve quién tiene los lugares de la
   compuerta de conexiones (con su nombre de aplicación y su estado). Quien espera su turno hace
   intentos sin bloquear (`pg_try_advisory_lock`), así que **no** aparece como sesión que espera ni
   como candado sin conceder: de él solo queda lo que hace el proceso, en los procesos y en lo que
   vitest tenía en marcha. _(Propuesta: los candados.)_

**Dónde.** `$XDG_CACHE_HOME/mixto/compuerta-rastros`, o `~/.cache/mixto/compuerta-rastros`;
`COMPUERTA_RASTROS` la cambia. Carpeta 0700, archivo 0600 creado con `wx`, nombre
`<fecha>-<paquete>-<8 hex al azar>.txt`: nunca un número de proceso. Al escribir uno nuevo se dejan los
20 más recientes y se borran los más viejos, solo los que tienen ese nombre; si borrar falla, se anota
como aviso y se sigue. Su ruta sale en el motivo del paquete, en el resumen.

**La recolección no puede esperar sin plazo.** Tiene un tope de 20 s (`COMPUERTA_RECOLECCION_MS` en las
pruebas), y sus dos partes que pueden colgarse corren a la vez, cada una como un proceso aparte que
`correr` mata al vencer su plazo: `ps` (5 s) y `rastro-base.mjs` (la base). Si la base no responde, el
rastro dice "La base no respondió en N s" y se sigue; el paquete se mata igual. Además `correr` no
espera a `alVencer` más de 30 s: si se colgara aun así, se mata el paquete y lo que llegue tarde se
descarta. La base se mira en un hijo y no en el proceso de la compuerta por dos razones: un `pg` que
no contesta no puede frenar el corte, y el `pg` sale del árbol del PR (la compuerta sale de una copia
de main que no trae dependencias), así que su código no corre dentro del proceso que da el veredicto.
El hijo recibe solo `PATH` y `TEST_DATABASE_URL`, y muere con el resto si cortan la compuerta.

**El listado de las pruebas de main** tiene como tope el menor entre 5 minutos y el tope del paquete,
y si no termina es el mismo "no terminó" (sin contar cuántas pruebas de main quedaron sin correr: no
se sabe, falta su lista) y rojo.

**Si el comando termina solo mientras se recoge**, no se venció: vale su resultado, no se mata nada
(su número de grupo ya podría ser de otro proceso) y el rastro se borra antes de entregar el resultado.

**Qué no se escribe** (`limpieza.mjs`, con su prueba). En las consultas, todo valor: cadenas (`'…'`,
`E'…'`, `$$…$$`, `$tag$…$tag$`), números y comentarios pasan a `?`; lo que queda sin cerrar porque la
base corta la consulta a 1024 caracteres se descarta hasta el final; y si aun así queda una comilla
suelta, la consulta no se escribe. En las líneas de comando y en la salida: la clave de una URL
(`://usuario:clave@`), `NOMBRE=valor` y `--nombre valor` cuando el nombre suena a secreto, los
`Bearer`, y el valor entero de toda variable de entorno cuyo nombre suene a secreto o a conexión,
donde aparezca tal cual (no la contraseña suelta de una URL: la clave del control es `postgres`, y
tacharla taparía medio texto, como el nombre del conector; la de una URL ya se tacha por su forma). Ninguna variable de entorno ni la URL de la base se escriben, y `ps` se llama sin
`e`, que es lo que muestra el entorno de un proceso. La limpieza de la salida es lo mejor que se puede
hacer sobre texto libre: lo que no tenga forma de secreto ni sea el valor de una variable conocida no
se detecta. Por eso la carpeta es 0700 y el archivo 0600.

**Un paquete que no terminó no es un paquete que perdió pruebas.** `correrVitest` y `listarVitest`
devuelven `noTermino` (paquete, paso, tope, ruta del rastro) y ningún `problema`. `index.mjs` junta un
solo motivo por paquete aunque venza en más de un paso: "`apps/web` no terminó: las pruebas del PR
pasó el tope de 15 min (N pruebas de main quedaron sin correr; rastro: …)", con N sacada de la lista de
main de ese paquete. Esas pruebas no entran a "desaparecen". El resultado **sigue siendo rojo**, no se
puede declarar, y el resumen dice "Paquetes que no terminaron: n". Lo que el PR haya declarado de ese
paquete no queda "sin uso" por eso, pero tampoco lo arregla: el rojo del paquete no se declara. En
las cifras de C (informativas) un cuelgue es un aviso con su rastro y las cifras dicen qué paquete no
cuentan.

_Nota del 2026-11-24:_ desde el [ADR 0139](0139-no-poder-mirar-no-es-verde.md) (parte 2, K1), un
paquete que no termina en C pide declarar sus archivos de prueba (`igual-con-main-archivo`): sin él
no se sabe cuáles pasan con main.

**La prueba del rastro usa un Postgres de verdad.** `scripts/compuerta-rastro.test.mjs` provoca una
sesión que espera un candado de otra, con una llave al azar de cada corrida, y comprueba que el
archivo trae esa sesión con su `wait_event` y que su consulta sale sin el valor. Exige
`TEST_DATABASE_URL` y falla si falta (ADR 0107). Por eso el trabajo `agnostic` de `ci.yml`, que corre
`node --test scripts/*.test.mjs`, suma un servicio de Postgres 16 y esa variable. El control local ya
la exporta.

_Nota del 2026-11-26:_ desde el
[ADR 0170](0170-el-cuelgue-se-corta-por-aviso-y-la-muerte-sin-informe-se-nombra.md), un vitest que
termina solo y sin informe también deja un rastro, que dice con qué señal o código terminó, y sus
pruebas de main tampoco cuentan como desaparecidas. En las pruebas de la compuerta, lo colgado a
propósito se corta cuando avisa, y `ps` tiene ahí su propio plazo.

## Qué supone, y qué pasa si falla

- **Que `ps` y `pg` responden en 20 s.** Si no, el rastro lo dice y se sigue; el veredicto no cambia.
- **Que se puede escribir en la carpeta de caché.** Si no, el motivo del paquete dice "sin rastro (no
  se pudo guardar…)": el paquete sigue sin terminar y en rojo, y no se pierde ningún dato.
- **Que las sesiones que se ven son de este paquete.** No lo son: el servidor es uno y corren hasta 4
  paquetes a la vez. El archivo lo dice y no atribuye ninguna. Quien lee distingue por la consulta y
  por quién bloquea a quién.
- **Que sobra con 20 rastros.** Si hacen falta más, se sube la constante; el costo de perder uno viejo
  es no tener ese rastro, nada más.

## Lo que queda fuera

- **GitHub Actions no conserva el rastro.** Hace falta subirlo como artefacto, y eso cambia el paso de
  la compuerta en `ci.yml`.
- Las variables `COMPUERTA_RASTROS` y `COMPUERTA_RECOLECCION_MS` son para las pruebas, pero la compuerta
  de verdad también las obedece, como las demás `COMPUERTA_*` (el punto 7 de otro cambio, que no se arregla
  aquí).
- Buscar la causa del cuelgue: solo se puede con el rastro de una vez que vuelva a pasar.

## Para las tareas que siguen

- Quien lea un "no terminó" de la compuerta abre el archivo de su motivo antes que nada, y anota en otro
  cambio lo que ve: procesos, sesiones que esperan y candados sin conceder.
- Un `correr` nuevo que pueda colgarse de verdad y valga un rastro pasa `alVencer` (hoy lo hacen
  vitest de cada paquete y su listado, no `biome`, la instalación ni `node:test`).
- Todo texto nuevo que vaya al rastro pasa por `limpieza.mjs`; una consulta de la base, por
  `limpiarConsulta`. Una regla nueva de qué se escribe trae su prueba en `compuerta-rastro.test.mjs`.

## Cambios de la revisión

Revisión propia (Fable 5.2, esfuerzo alto, 2026-11-23). La revisión intentó que el rastro sacara un
secreto, que la compuerta matara algo ajeno o dejara pasar algo, y que alguna espera no terminara.
Lo que sigue pasaba y ya no; cada punto tiene su prueba en `scripts/compuerta-rastro.test.mjs` (el
5, en `scripts/compuerta.test.mjs`), y cada prueba se comprobó rompiendo su arreglo. Todos son
graves de mantenimiento: ninguno pierde datos del producto ni abre un acceso.

1. **La línea que el corte de la salida parte ya no se escribe.** La salida se cortaba a 100 000
   caracteres y después se limpiaba línea por línea. El corte cae en cualquier parte de una línea,
   y de `postgres://usuario:clave@servidor` puede quedar `usuario:clave@servidor`, que ya no tiene
   forma de URL ni es el valor entero de ninguna variable. Con una salida que repite la URL (un
   bucle de reintentos), la clave llegaba al archivo en 12 de las 73 posiciones del corte. Ahora
   la primera línea de una salida cortada se descarta (`finalDeLaSalida`); una sola línea más larga
   que el tope no deja nada.
2. **El valor que sigue a un nombre de secreto se tacha entero.** Se tachaba una sola palabra
   después de `nombre=` o `nombre:`, y el nombre no podía venir entre comillas. Pasaban la clave de
   un JSON (`"password":"…"`, también escapado dentro de otro), `Authorization: Token …` (se tachaba
   `Token` y quedaba la clave), `Cookie: a=b; sid=…` y una frase con espacios. Ahora el nombre
   admite comillas; un valor entre comillas se tacha hasta su cierre (sin cierre, hasta el final de
   la línea); y después de `: ` se tacha hasta el final de la línea. Lo que viene después de un
   valor entre comillas se conserva.
3. **Lo que responde el hijo de la base es un dato de afuera.** El hijo carga `pg` del árbol del PR,
   y el proceso de la compuerta escribía en el archivo lo que el hijo dijera, sin mirarlo: con un
   `pg` que no es el de verdad llegaban la URL de la base con su clave, valores crudos y líneas
   inventadas (hasta una sección falsa). Y una respuesta con otra forma hacía caer la recolección
   entera: el paquete quedaba "sin rastro", sin su salida ni sus procesos. Ahora `textoDeLaBase`
   comprueba cada campo (un número es un número; un estado o un tipo de candado es una palabra de
   Postgres; un nombre va en una línea, limpio y corto; la consulta pierde otra vez sus valores) y
   tacha los valores secretos conocidos, que el hijo no recibe. Lo que no calza sale como `-`, y un
   fallo ahí pierde esa sección, no el rastro. Lo mismo con lo que anota el reportero (lo escribe el
   proceso de vitest): un dato que no es texto ya no hace caer la recolección, y el nombre de una
   prueba con saltos de línea ocupa una sola.
4. **Una corrida no poda sus propios rastros.** La poda protegía solo el archivo recién escrito. Con
   más de 20 rastros en una corrida (hay 16 paquetes con vitest y hasta cuatro pasos por paquete;
   pasa justo cuando la máquina entera se queda parada) los primeros se borraban antes de que el
   resumen mostrara su ruta: de 24, sobrevivían 20. Ahora el proceso recuerda los que escribió y no
   los poda; los poda la corrida siguiente.
5. **Las cifras de C dicen qué paquete no cuentan también cuando el cuelgue es solo en C.** La línea
   de cifras nombraba los paquetes que no terminaron en P, A o el listado, pero no los que no
   terminan en C. Con una prueba nueva que termina con el código del PR y no con el de main (la
   prueba de un arreglo de un cuelgue), la línea decía "con el código de main fallan 0" sin más, y
   esa es la línea que un PR cita.
6. **Una línea larguísima se corta antes de limpiarla.** Las reglas de `limpiarLinea` cuestan el
   cuadrado del largo en una línea sin espacios. Medido sin carga: una línea de 99 000 puntos, 4,7
   s; en base64url, 13,6 s; con trozos de nombres de secreto, 16,5 s. Es código que no suelta el
   proceso, así que ningún plazo lo corta y la compuerta entera queda detenida ese tiempo, por cada
   paquete colgado. Ahora una línea de más de 4000 caracteres se corta antes (después de tachar los
   valores conocidos sobre la línea entera), y la palabra que queda a medias se descarta, porque
   tampoco se puede limpiar con seguridad.
7. **La prueba de la base no se cuelga ni deja conexiones abiertas si falla.** La espera a que la
   sesión llegara a esperar el candado no tenía fin. Si no llegaba (comprobado con un plazo de
   candado de 1 ms en la conexión), la prueba se cortaba a los 60 s, pero el bucle seguía vivo: no
   corría el `finally`, quedaban tres conexiones abiertas y el proceso del archivo no terminaba
   nunca (seguía vivo a los 112 s, hasta que se lo mató). Ahora la espera tiene un tope que no decide
   si la prueba pasa: solo hace que falle. El escenario cierra al dueño del candado antes de esperar
   a la otra sesión, así que cerrar no depende de que la consulta de soltar funcione. Además, un
   proceso de la prueba que ya terminó sale de la lista de los que se matan al final: `after` mata
   por número de grupo, y ese número ya puede ser de otro.

**Medido en la revisión.**

- La compuerta de main (f384aae, de donde parte la rama; main avanzó después solo en documentos)
  contra la punta del PR (fd9b27a), dentro del turno: VERDE, 266 s. P 5661 pruebas, 0 fallan, 0 sin
  aserción, 0 saltadas; A 0 paquetes; pruebas de main 5661, desaparecen 0; `node:test` 402;
  recorridos 99 y 99. Coincide con lo que dice el PR, que no declara nada. Ese paso corre también
  el `compuerta.test.mjs` de main contra el código del PR: pasa.
- Con la revisión: `scripts/compuerta-rastro.test.mjs` pasa de 24 a 32 pruebas, y
  `scripts/compuerta.test.mjs` suma una. La misma compuerta de main sobre la rama revisada: VERDE,
  255 s, las mismas cifras y `node:test` 411, sin pedir ninguna declaración.
- Lo que no se pudo provocar: que el tope mate un grupo ajeno. Con `process.kill` espiado, `correr`
  no manda ninguna señal a un grupo si el comando termina solo mientras se recoge, si la
  recolección pasa su plazo con el comando ya terminado, ni con `cortarTodo()` después o durante;
  en el caso de control (un comando colgado de verdad) manda una, a su grupo. El conteo de sesiones
  justo después de cerrar las conexiones no falló ninguna de 700 vueltas, 400 de ellas con la
  máquina cargada.

**Lo que se supone después de la revisión, y qué pasa si falla.**

- **Que dos compuertas a la vez no suman más de 20 rastros nuevos mientras una sigue corriendo.**
  Cada corrida protege los suyos, no los de otra. Si pasa, el resumen de la primera nombra un
  archivo que la segunda podó: se pierde ese rastro, nada más. En el camino normal las compuertas
  corren de a una, dentro del turno.
- **Que la última línea de la salida está entera.** El paquete sigue escribiendo cuando se lee su
  salida. Si su última línea quedó a medio escribir justo dentro de una clave, ese trozo no tiene
  forma de secreto. No se descarta porque la última línea es lo que más dice de un cuelgue.

**Lo que sigue sin cerrar** (menores; van a issues):

- Dos compuertas a la vez pueden podarse rastros de una corrida en marcha (el primer supuesto de
  arriba). Cerrarlo pide saber desde un proceso si otra corrida sigue viva.
- Formas de secreto que no se reconocen: opciones cortas (`-pclave`, `-a clave`, `-password clave`),
  `pwd=` y `contraseña=`, las claves con forma propia (`sk-…`, `ghp_…`, un JWT, un bloque PEM), una
  clave de URL con `/` o `@` sin codificar, y `--password "con espacios"` (en `ps` las comillas no
  se ven: se tacha la primera palabra). En las consultas, un valor sin comillas (`SET x TO valor`)
  y las cadenas con barra cuando el servidor tiene `standard_conforming_strings` apagado.
- La carpeta: si `COMPUERTA_RASTROS` apunta a una carpeta que ya existía (o a un enlace), se le
  ponen permisos 0700 a esa carpeta; y una ruta relativa en `XDG_CACHE_HOME` o en
  `COMPUERTA_RASTROS` se acepta, con lo que el rastro puede quedar dentro del repo. Un paquete con
  un nombre fuera de `[A-Za-z0-9_.-]` deja un rastro que la poda nunca borra.
- Leer el archivo del reportero y escribir el rastro son llamadas que no sueltan el proceso: con un
  disco que no contesta, el plazo de 30 s de `correr` no llega a cortar (su comentario dice que sí).
- Con un paquete que no terminó, todas las declaraciones del PR sobre ese paquete se dan por
  usadas, también las que no dependen de la corrida (`afloja`, `supresion`, `config`) y también
  cuando solo se colgó A o el listado. El resultado ya es rojo; al arreglar el cuelgue vuelven a
  mirarse.
- El motivo de un listado que no termina dice "no se pudo contar las pruebas de main que quedaron
  sin correr", aunque esas pruebas sí corren en P: lo que no se sabe es si alguna desapareció.
- Un rastro que se descarta porque el comando terminó solo ya podó uno viejo: quedan 19.
- Un paso previo del `scripts.test` que se cuelga sigue contando las pruebas del paquete como
  desaparecidas (el PR lo deja abierto como "sin rastro", pero también trae de vuelta la lista
  larga de motivos).
- La posición de un error en un archivo con nombre de secreto (`session.ts:45:10`) sale tachada
  (`session.ts:***`): la regla toma el nombre del archivo por el de un secreto. Ya pasaba antes de
  la revisión; se pierde la línea, no se escribe nada de más.
- De las pruebas: `Candados consultivos concedidos…candados=1` calza con cualquier sesión del
  servidor, no solo con la de la prueba; y `process.kill(pid, 0)` sobre un número que ya pudo pasar
  a otro proceso da un rojo falso (nunca un verde), igual que una prueba que ya estaba en main.
