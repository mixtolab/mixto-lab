# 0170. El cuelgue de una prueba se corta por aviso, y una muerte sin informe se nombra

Fecha: 2026-11-26. Estado: aceptada, revisada. Arreglo de mantenimiento, parte de otro cambio (clase
K2). Toca una ruta sensible (`scripts/compuerta/` y su prueba): lleva revisión propia. Sigue los
ADR [0119](0119-the-test-gate-from-main.md),
[0129](0129-the-trace-of-a-package-that-did-not-finish.md) y [0139](0139-not-being-able-to-look-is-not-green.md).

## Qué pasaba

En el control (26-nov-2026) falló «un paquete colgado no terminó…» de
`scripts/compuerta.test.mjs`. Otro cambio lo explica así: con la máquina cargada, los paquetes sanos no
alcanzaban en el tope de 20 s. **El registro no lo sostiene**
(`~/.mixto/ci-local/pr-638-2b3db2d.log`):

- La prueba falló a los 22 s. Cuando pasa tarda unos 45 s (en el mismo registro, 45 017 ms): un
  corte de 20 s en P y otro en C. Las fases van en serie y C sí cortó a los 20 s, así que P no pudo
  agotar su tope.
- Si un paquete sano hubiera pasado el tope, la salida diría que no terminó y sus pruebas no
  contarían como desaparecidas (ADR 0129). Salían como desaparecidas las de `uno` y las de `tres`.

De eso se infiere que P acabó sin pruebas y sin vencerse: su vitest murió o no arrancó. La línea que
lo decía quedó fuera, porque la prueba mostraba solo los últimos 3000 caracteres de la salida. **Esa
muerte sigue sin explicar.** Este ADR no la arregla: hace que la próxima vez se vea.

Aparte, la dependencia de reloj que describe otro cambio sí existe y se demuestra sin carga: con el
vitest de un solo paquete arrancando 25 s tarde, tres de estas pruebas dan rojo con el código de
main (ver «Medido»).

## Decisión

**1. Lo colgado a propósito se corta cuando avisa.** `COMPUERTA_CORTE_POR_AVISO=<carpeta>` es una
costura para las pruebas de la compuerta. Con ella, cada corrida y cada listado de vitest recibe en
`COMPUERTA_AVISO` un archivo propio, con nombre al azar, dentro de esa carpeta. Crearlo vence ese
comando por el mismo camino que su tope: se recoge el rastro y se mata su grupo. La prueba de
mentira avisa solo después de que el reportero anotó que empezó, para que el rastro la pueda nombrar.
El motivo dice «se cortó porque avisó que estaba colgado», no «pasó el tope».

Sin la variable no cambia nada: no hay aviso, ningún comando recibe `COMPUERTA_AVISO` y solo corta el
tope. El PR no puede ponerla: la compuerta la lee de su propio entorno, el del control. Y un aviso
solo puede cortar antes, que es rojo (o, en C, pide declararse); nunca da un verde.

Lo que en esas pruebas tiene que responder ya no compite contra un plazo corto: `COMPUERTA_PS_MS`
(el plazo de `ps` al recoger el rastro, antes el menor entre 5 s y el de la recolección) y
`COMPUERTA_ALVENCER_MS` (cuánto espera el corte a su rastro, 30 s) las cambian solo las pruebas. El
plazo de la base sigue en 3 s en ellas porque su base no responde nunca: el resultado no depende de
cuánto sea. El tope por paquete queda en el de las demás pruebas del archivo, 3 min, como red.

**El tope de reloj de verdad tiene su prueba**, sin la costura: un vitest que no termina en ningún
paquete ni paso. No hay trabajo sano que la carga pueda dejar fuera, así que no depende de la
máquina.

**2. Un vitest que termina sin informe se nombra** (pedido del orquestador, para otro cambio). El motivo
dice la fase y cómo terminó: la señal (`signalCode`), el código de salida o por qué no arrancó. Con
un código mayor que 128 agrega qué señal suele esconder: un shell cuyo hijo muere por una señal sale
así, sin señal propia. Deja un rastro como el del ADR 0129, con ese dato, la salida, los procesos
que queden en su grupo y lo que diga la base. Vale para correr y para listar.

En P, las pruebas de main de ese paquete **ya no cuentan como desaparecidas**: sale un motivo con
cuántas quedaron sin correr, y las cifras las cuentan aparte. Lo declarado de ese paquete no queda
«sin uso». Sigue siendo rojo y no se declara. Si lo que murió fue el listado, el motivo dice que no
se pudo contar, no «0».

**3. Las fallas de `compuerta.test.mjs` muestran todos los motivos de rojo** y después el final de la
salida.

## Medido

Comandos desde la raíz, dentro del turno. El arnés usa `arrancarCarga` de
`scripts/compuerta/carga.mjs` y corre `node --test --test-name-pattern=<las pruebas>
scripts/compuerta.test.mjs` diez veces.

- **La falla no se reprodujo con el arnés**, con el código de main (`010a6fb`): 0 fallas en
  10 vueltas con 12 quemadores (carga de 1 min entre 30 y 87) y 0 en 10 con 48
  (`COMPUERTA_QUEMADORES=48`; entre 119 y 167). Eran las siete pruebas que tienen un plazo o un
  cuelgue, solas: no el archivo entero ni los demás de `node --test`.
- **La demora fija.** Un `COMPUERTA_VITEST` que espera 25 s antes de arrancar el vitest de un solo
  paquete, con las seis pruebas que usaban un tope corto. Con el código de main dan rojo: con la
  demora en `uno`, «se cuelga solo con la máquina cargada» y «se cuelga en dos pasos»; con la
  demora en `tres`, «un paquete colgado no terminó» y «se cuelga solo con la máquina cargada».
- Las otras tres (el listado, esconder un borrado y colgarse solo contra main) toleran la demora:
  sus aserciones no distinguen un corte por lentitud de uno por cuelgue, así que podían pasar sin
  haber provocado el suyo. Tienen la misma causa y van igual.
- «El tope corta un comando colgado aunque un proceso suelto…» daba 10 s para que node arrancara e
  imprimiera. Ahora avisa después de imprimir.

Las cifras del código nuevo están en el PR y en la bitácora.

## Qué se supone, y qué pasa si falla

- **Que la corrida entera de cada prueba cabe en el plazo propio de la prueba** (150 o 200 s), y cada
  paquete sano en el tope de 3 min de todo el archivo. Son redes, no plazos que estas pruebas
  esperen. En las 10 vueltas con el arnés la más larga tardó 9,1 s; con el arranque de un paquete
  atrasado 25 s, 106 s, porque la demora se suma en cada paso. Si falla, la prueba da rojo.
- **Que vitest le cuenta al reportero que una prueba empezó mientras ella sigue en marcha.** La
  prueba de mentira espera esa anotación antes de avisar. Si no llegara, no avisa y la prueba vence
  su propio plazo: rojo.
- **Que el número de grupo de un vitest muerto no pasó a otro proceso** al listar los procesos del
  rastro. Ahí solo se leen, no se mata nada. Si pasó, el rastro muestra un proceso ajeno.

Nada de esto toca datos.

## Para las tareas que siguen

- Una prueba de la compuerta que cuelgue algo usa `cuelgue()` y avisa (`COLGARSE`). No se le pone un
  `COMPUERTA_LIMITE_MS` corto salvo que **todo** lo que ese tope corte esté colgado.
- La próxima vez que P quede sin pruebas, el motivo trae la señal y la ruta del rastro: va a otro cambio.
- Las pruebas de `compuerta.test.mjs` levantan sus servicios de mentira en el mismo proceso que las
  corre, y la compuerta les da 4 s para responder (`comprobarServicios`). Mientras una prueba arma su
  repo con `git` sin soltar el proceso, esos servidores no contestan. No se vio fallar; si pasa, el
  camino es sacar los servidores a un proceso aparte.
- El paso previo del `scripts.test` y `node:test` dicen cómo terminaron solo en parte (el paso previo
  sí; `node:test` todavía no nombra la señal).

## Cambios de la revisión

Revisó: Opus 5.5, alto (26-nov-2026). **Sin graves:** la compuerta no afloja. No cambia código; deja
un menor y tres observaciones. Todo se corrió dentro del turno, sobre la punta `71a5137`.

**Un vitest que muere sigue en rojo, y el motivo dice cómo.** Un envoltorio puesto en
`COMPUERTA_VITEST` lanza el vitest de verdad en `packages/uno`. Cuando el reportero anota la primera
prueba que empieza, lo mata, y después muere él con SIGTERM, con SIGKILL o con `exit 0`. Para A
espera 2 s: ahí el código del PR tarda 6 s. El envoltorio comprueba que el informe todavía no
existía. Se probó en cada paso: la lista de main, P, A, C y la corrida con carga.

- Los 15 casos dan rojo. El motivo dice «lo mató la señal SIGTERM», «lo mató la señal SIGKILL» o
  «salió con 0, sin señal», y trae la ruta del rastro.
- En P sale «N pruebas de main quedaron sin correr» y ninguna como «desaparece».
- En C no se puede declarar: «No se pudo mirar qué pruebas pasan con el código de main».
- Una configuración con la sintaxis rota y una que importa un paquete que no existe dan rojo con
  «no arrancó».
- **Borrar una prueba y hacer que el paquete no informe no sirve para esconderla.** El caso probado
  borra `resta.test.ts`, pone `process.exit(0)` en la configuración y declara `quita-archivo` y
  `config`. Da rojo «vitest no dejó informe en la fase P (salió con 0…)», que no se declara.
- Matar al vitest directamente con TERM, INT o HUP no deja informe JSON (vitest 5.1).

**Las variables nuevas no las puede poner un PR.** `ajuste()` y `recogerRastro` las leen del
entorno de la compuerta. `compuerta.sh` saca la compuerta de main con `git archive`.
`ci-local.sh` y `entorno-base.sh` no fijan ninguna `COMPUERTA_*` ni leen archivos del árbol.

Si el control las tuviera puestas, `COMPUERTA_PS_MS` y `COMPUERTA_ALVENCER_MS` solo cambian lo que
trae el rastro. `COMPUERTA_CORTE_POR_AVISO` deja que una prueba se corte a sí misma, que es lo
mismo que colgarse hasta el tope. Eso da rojo, salvo en C, donde ya se declaraba. Ninguna de las
tres pesa más que `COMPUERTA_LIMITE_MS`, que ya existía. Sin aviso corta el tope: lo prueba «sin la
costura, el tope de reloj…».

**La condición de terminada se cumple sobre la punta.** Con el arnés del PR y 12 quemadores (carga
de 1 min entre 23 y 46), las nueve pruebas de cuelgue, tope y muerte pasaron 90 de 90 en 10
vueltas. «Un paquete colgado no terminó» tardó entre 7,8 y 11,8 s.

Dos mutaciones, cada una con sus pruebas:

- M5, un motivo por paso en vez de uno por paquete: «dos pasos» da rojo.
- M1, P deja de apartar las pruebas del paquete colgado: «un paquete colgado no terminó» da rojo.

`node --test` sobre `compuerta`, `compuerta-rastro`, `-k1`, `-k2`, `-k3` y `-lectura` dio 166 de
166.

**El costo.** La compuerta de este PR sobre su propia punta tardó 622 s. La de main, en el control, tardó 470 s, y en el de otro cambio, 324 s. Por fase, la lista y P tardan lo mismo (P: 155 s
contra 147 s). La diferencia está en node:test (242 s contra 149 s) y en la corrida con carga
(164 s contra 28 s). Ahí vuelven a correr las pruebas nuevas o cambiadas del PR, y este PR cambia
`compuerta.test.mjs`. En el camino sano, la compuerta no agrega trabajo: sin la costura no hay
aviso ni sondeo, y el rastro solo se recoge cuando falta el informe. Esa corrida dio rojo por mi
entorno, no por el PR: el Postgres 17 de mi copia cortó la conexión.

**Menor (K6b).** Un vitest que deja su informe y después muere por una señal no lo dice bien. Al
listar, dice «vitest salió con 1 sin decir qué archivo falló», sin la señal. Al correr, dice «vitest
salió con 1 … (lo mató la señal SIGTERM, sin código de salida)», que se contradice. Las dos dan
rojo. La causa:

- `terminar(codigo ?? 1, …)` en `ejecutar.mjs:276` guarda un 1 que nadie devolvió.
- El mensaje de la lista (`ejecutar.mjs:662`) no usa `comoTermino`.

Este ADR dice que nombrar cómo terminó «vale para correr y para listar». Lo atajaría una prueba en
el `describe` de este ADR: un `COMPUERTA_VITEST` que deja el informe y se mata con SIGTERM, al
listar y al correr. El motivo tendría que nombrar SIGTERM y no decir «salió con 1».

**Observaciones** (sin falla concreta):

- Ninguna prueba cuida que un vitest **con** informe no deje rastro. Las dos de `compuerta-rastro`
  que pedían la carpeta vacía eran de un vitest sin informe, así que esa cobertura no se perdió.
  Hoy el código no lo hace.
- En C, un vitest que deja su informe y sale distinto de cero sin una falla se declara por archivo,
  aunque lo haya matado una señal. Es la regla de antes (`sinExplicacion`); este PR solo le agrega
  la señal al texto.
- La razón de la declaración `reloj` nombra las dos esperas que marca la regla (la red de 60 s del
  `after` y el sondeo de 50 ms). El sondeo de 20 ms de `COLGARSE` va en una cadena, y la regla no
  lo marca.

## Nota del 26-nov-2026: la costura llega a las pruebas del rastro

La prueba «un paquete que pasa su tope…» de `scripts/compuerta-rastro.test.mjs` falló en el paso de
guiones con la máquina cargada: exigía que el vitest de mentira escribiera su línea antes de un tope
de 1,5 s. Ahora, en ese archivo, vale lo mismo que arriba, sin cambiar la compuerta:

- Lo colgado avisa cuando lo que el rastro tiene que mostrar ya es cierto (la línea escrita y el
  proceso suelto visible en `ps`). `limiteMs` queda de red (120 s). Vale para `correrVitest`,
  `listarVitest` y las dos pruebas de `correr` que exigían una salida antes del tope.
- Donde se afirma qué procesos hay en el rastro, `ps` lleva `COMPUERTA_PS_MS` de 30 s.
- La carrera «terminó solo mientras se recogía» se arma con dos hechos: el vitest de mentira no sale
  hasta que empieza la recolección, y el `pg` de mentira no responde hasta que él ya no existe.
- «No quedó ningún proceso» espera a que se vayan, con tope.

El tope de reloj de verdad lo siguen probando «sin la costura, el tope de reloj…»
(`compuerta.test.mjs`) y «si termina solo mientras se recoge…» (`correr`). Las cifras están en el
PR y en el registro interno.

**Qué se supone, y qué pasa si falla:** que recoger el rastro cabe en los 30 s que el corte lo espera
(en estas pruebas, que corren la compuerta en su mismo proceso, ese plazo es el de siempre) y que
un `node` que mira una base real arranca y responde en los 20 s de la recolección. Son redes. Si
fallan, la prueba da rojo; nada toca datos.
