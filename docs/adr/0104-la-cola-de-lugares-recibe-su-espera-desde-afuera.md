# 0104. La cola de lugares recibe su espera desde afuera

Fecha: 2026-11-22. Estado: aceptada, revisada (ver "Cambios de la revisión", al final). Arreglo (N2, menores de la revisión). Toca `apps/web/src/server/query-slots.ts`, que no está en
[la lista de rutas sensibles](../plantillas/rutas-sensibles.md); el mismo arreglo cambia una prueba
de `packages/platform/src/materialization/`, que sí está, y por eso va con su revisión propia. No
toca ningún contrato aprobado (`SlotOptions` no es de ellos). Sigue el
[ADR 0042](0042-plazos-de-las-pruebas.md) y el
[ADR 0092](0092-pruebas-que-no-dependen-de-cuanto-tarda-la-maquina.md) (que suma lo de esta tarea
en "Cambios de la revisión"). Lo marcado como propuesta no estaba pedido.

## Qué pasaba

La cola de `acquireSlot` dormía con una función suya (`pause`) que no se podía cambiar. Dos cosas
quedaban sin prueba por eso (ADR 0092, "Queda cerrado solo en parte"):

- Nadie veía que cancelar despierta en seguida a quien duerme: sin la línea que escucha la señal
  pasaban las once pruebas, porque después de dormir se mira la señal y se sale igual con
  `cancelled`, hasta 250 ms más tarde.
- "Con la cola llena responde sin esperar" lo comprobaba con una señal espía: pasaba si nadie la
  escuchaba, no si nadie dormía.
- Las pruebas que veían varios relevos (nueve en "nunca pasan más del tope") esperaban cada uno el
  sondeo de hasta 250 ms: la más justa del archivo, y con 60 ms más por sentencia se pasaba de plazo.

## Decisión

1. **`SlotOptions.sleep` (propuesta, no pedida).** Opción nueva y opcional: cómo duerme quien espera
   entre un sondeo y el siguiente. Por omisión es `pause` (ahora exportada), así que ningún llamador
   del producto cambia. Toda espera de la cola pasa por ahí. No es una nueva forma de configurar la
   cola en producción: es la costura que la prueba usa.
2. **Qué ve la prueba con eso.**
   - "Cancelar despierta en seguida": `pause` se prueba sola con un reloj de mentira
     (`setTimeout` y `clearTimeout`): se activa la señal y, en una vuelta del ciclo de eventos, la
     espera ya volvió y no quedó temporizador vivo. Sin medir tiempo. Sin la línea que escucha la
     señal, da rojo por su motivo. Y la cola le pasa su señal al `sleep` que recibe: una espera que
     solo termina con la señal la saca de la prueba de `cancelled`; si la cola no la pasara, la
     prueba lo dice (no se queda al plazo).
   - "Sin esperar": quien se rechaza por `queue_full` no llama nunca a su `sleep`. Da rojo con una
     pausa de 1 ms antes del rechazo.
   - Relevos sin reloj: la prueba da a cada espera un aviso de "se soltó un lugar" (con cuenta, para
     que ninguno se pierda) y de todos modos el sondeo del producto como respaldo. El aviso solo
     apura; ningún resultado depende de él.
3. **Las pruebas de `query-slots` no corren contra el reloj de la política.** La espera de la
   política de prueba pasa de 2 s a un minuto; las que cuidan la espera ponen la suya.
4. **Los bucles de espera terminan con su prueba.** `untilWaiting`, `untilBlocked` y los dos bucles
   con `setTimeout` salen con la señal del contexto de Vitest o con una propia (`stop`) que la
   prueba activa al terminar, falle o no. Las colas que la prueba deja esperando reciben esa señal.

## Lo que no cierra (se dice)

La prueba de "sin esperar" supone que **toda** espera de la cola pasa por `sleep`. Si alguien pone
un `setTimeout` a secas antes del rechazo, la prueba pasa aunque la respuesta duerma (lo que pasa
entonces es una respuesta lenta que ninguna prueba ve; no se pierde ni se corrompe ningún dato).
La opción chica y robusta cierra la mitad: toda espera _de la cola_ es visible. Cerrar la otra
mitad pide una regla de lint que prohíba `setTimeout` en `query-slots.ts`, o medir tiempo, que es lo
que otro cambio quita. Queda para un issue.

## Para las tareas que siguen

- Una cola o un reparto que duerma recibe su espera desde afuera (`sleep`), con la señal como
  segundo argumento, y la prueba la usa para ver que duerme o no, sin medir. No se agrega otra espera
  dentro del archivo con un temporizador propio.
- Un bucle de espera de una prueba lleva `signal.throwIfAborted()` en cada vuelta; el que deja algo
  esperando (una cola, una conexión tomada) lo suelta en un `finally`.
- Un hecho que llega por un aviso no se debe perder: la espera guarda la cuenta de avisos que ya vio
  y sale en seguida si hubo uno desde su última mirada (el ejemplo está en `query-slots.test.ts`,
  `releases`).
- De la revisión: una carrera entre el hecho que se espera y la petición que sigue en la cola
  (`Promise.race`) tiene que decir quién ganó. Que la petición termine antes, también con un lugar,
  es una falla y no el hecho (`whileQueued`, en `query-slots.test.ts`).
- De la revisión: una prueba de tope no suelta los lugares apenas se llena. Espera el hecho de que
  las que faltan miraron la cola con el tope lleno; si no, ver un lugar de más depende de la suerte.
- De la revisión: lo que una prueba cuidaba por su plazo se pierde al quitarle el reloj. Antes de
  hacer que una prueba deje de depender de una espera del producto, hay que ver si su plazo era lo
  único que miraba esa espera, y dejarle una prueba propia (aquí, cuánto pide dormir la cola).
- De la revisión: la señal que Vitest le da a cada prueba se activa solo cuando la prueba se acaba
  por su plazo, no cuando falla una comprobación. Lo que la prueba deja esperando se suelta en un
  `finally` (la señal propia, `stop`), no solo con esa señal.

## Cambios de la revisión

Revisión propia (2026-11-22), en otra sesión y desde cero, con el método de la revisión: por cada prueba cambiada se rompió a propósito lo que cuida, con la prueba del PR y con la
de `main`. Un cambio del producto que la de `main` ve y la del PR no es una comprobación aflojada.
Salieron cuatro, las cuatro graves y de mantenimiento (son de las pruebas: no pierden datos ni abren
un acceso), y se arreglaron en `query-slots.test.ts`. El producto no cambió en la revisión. Lo demás
se sostiene.

**1. "Con la cola llena… sin esperar": miraba solo el `sleep` que recibe la cola**

- La prueba del PR dejó de pasarle una señal a quien va a ser rechazado y pasó a mirar solo que no
  llamara a su `sleep`. Pero `pause` sigue a mano dentro de `query-slots.ts`: con una pausa de 1 ms
  hecha con ella a secas antes del rechazo (`await pause(1, signal)` antes de
  `throw busy("queue_full")`), la prueba del PR pasaba (21 de 21) y la de `main` daba rojo (la
  señal espía se escuchó una vez). El PR probó esa pausa solo con `sleep`.
- Ahora la prueba pide las dos cosas: que no llame al `sleep` que recibió y que no escuche su
  señal. Da rojo con la pausa hecha con `pause` y con la hecha con `sleep`.
- **Sigue abierto, como ya decía este ADR:** un `setTimeout` a secas antes del rechazo no se ve (ni
  con la prueba de `main`, ni con la del PR, ni con esta).

**2. "Quien perdió su fila…": la carrera daba por bueno que recibiera un lugar**

- Para ver el error de la cola en vez del plazo, el PR cambió
  `await untilWaiting(…)` por `Promise.race([untilWaiting(…), waiting])`. Esa carrera también se
  cumple si la petición **recibe un lugar**, y la prueba seguía: soltaba el lugar que corría y al
  final veía un solo `running`, igual que en el caso bueno. Con el reparto cambiado para que quien
  trae un turno que ya no está tome lugar sin mirar el tope, la prueba del PR pasaba (2 de 2) y la
  de `main` daba rojo (2 de 2, por plazo: nunca volvía a la cola).
- Ahora la carrera pasa por `whileQueued`: si la petición termina antes del hecho, con error o con
  un lugar, la prueba falla y dice cuál de los dos. Además se comprueba que, antes de soltar, hay
  uno corriendo y uno esperando. Las otras dos carreras del archivo ("cancelled" y "la espera por
  omisión") usan la misma ayuda; esas ya daban rojo por lo que comprueban después.

**3. "Nunca pasan más que el tope": ver un lugar de más dependía de la suerte**

- Cada petición soltaba su lugar apenas se llenaba el tope. Para ver un tope de más, alguien tiene
  que llegar o mirar la cola justo con el tope lleno, y eso lo decidían el sondeo y la cantidad de
  peticiones. Al pasar de 12 peticiones con sondeo a 8 con avisos (que despiertan a las que esperan
  cuando un lugar ya se soltó), esa mirada se hizo menos probable. Con el tope subido en uno:

  | Dónde se sube el tope                  | Prueba de `main` | Prueba del PR |
  | -------------------------------------- | ---------------- | ------------- |
  | En los dos caminos                     | rojo 10 de 10    | rojo 7 de 10  |
  | Solo al recibir el lugar desde la cola | rojo 10 de 14    | rojo 5 de 14  |
  | Solo al llegar                         | rojo 14 de 14    | rojo 12 de 14 |

  El PR decía "4 de 3, 3 de 3 corridas". Sin el candado de la conexión las dos daban rojo siempre
  (12 de 12).

- Ahora es un hecho. Cada vez que el tope se llena, nadie suelta su lugar hasta que todas las que
  faltan están en la cola (llegaron con el tope lleno) y cada una miró la cola otra vez con el tope
  lleno (renovó su turno; el paso que renueva corre bajo el candado, después del que llenó el
  tope). Entonces se suelta un solo lugar: la primera de la cola lo recibe, el tope vuelve a
  llenarse con ese relevo adentro y las que quedan lo miran lleno de nuevo. La prueba comprueba al
  final que el tope lleno se miró las dos veces. Con los tres mutantes da rojo 10 de 10, por su
  comprobación ("4 de 3"); sin el candado, 40 de 40 (la de `main`, también 40 de 40).
- **Decisión: cinco peticiones, no ocho.** Tres toman lugar y dos esperan; bastan porque ninguna
  mirada se deja a la suerte. Cada mirada es un paso bajo el candado de la conexión, y con la base
  lenta ese es el costo. Medido con 120 ms más por sentencia, esperando a que todas miraran y
  soltando los tres lugares a la vez (la primera versión de este arreglo): con ocho peticiones pasó
  de plazo tres de tres veces; con seis, una de tres; con cinco pasó las tres. La versión final
  (cinco, y un solo lugar soltado por cada tope lleno) está en las medidas de abajo.

**4. Cada cuánto sondea la cola: lo cuidaba un plazo y dejó de cuidarlo**

- Con el sondeo diez veces más espaciado (hasta 2,5 s entre una mirada y otra, en vez de 250 ms), la
  prueba de `main` daba rojo 2 de 5 veces: "nunca pasan más del tope" se pasaba de plazo, porque sus
  relevos esperaban ese sondeo. La del PR pasó 5 de 5: sus relevos salen por avisos, que es justo
  lo que la hace no depender del sondeo. Es el más débil de los cuatro: lo cuidaba un plazo, sin
  quererlo y no siempre. Pero de ese sondeo depende cuánto tarda quien espera en recibir el lugar
  que se soltó y cada cuánto renueva su turno, y después del PR no lo miraba nadie.
- Ahora hay una prueba que lo mira como hecho, sin reloj, con la misma costura de este ADR: la
  espera que la cola recibe anota cuánto le pidió dormir y vuelve en seguida, y cada pedido tiene
  que estar entre 25 y 250 ms (ADR 0034). Da rojo con el sondeo espaciado ("800 no es menor o igual
  que 250") y también con un sondeo sin pausa, que ni la prueba de `main` ni la del PR veían.

**Medidas de la revisión** (en la misma máquina de 12 núcleos)

- Sola, sobre el estado final: el archivo, 22 de 22; "nunca pasan más del tope" tarda de 0,03 a
  0,06 s (la del PR, 0,085 s).
- Con la base lenta (un disparador con `pg_sleep` por sentencia sobre `query_slot`, tres corridas
  cada vez), sobre el estado final: con 120 ms pasan las 22 y la más lenta es "nunca pasan", de 3,0
  a 3,6 s de 5 s; con 60 ms, de 1,6 a 1,8 s. La prueba del PR, medida igual, pasa con 120 ms pero
  tarda de 3,8 a 4,7 s (el PR decía 2,7 s).
- Con la máquina cargada y dentro del turno del control: 14 procesos de CPU y las tres pruebas
  cambiadas a la vez, 10 vueltas por tanda, dos tandas, todo en verde.
  - Primera tanda, commit `48ee634` (sin la prueba del sondeo, que todavía no estaba); la carga
    del sistema subió de 8 a 30. En `query-slots`, la más lenta 0,65 s de 5 s ("nunca pasan",
    0,41 s); en `connection-delete`, cada ronda con sus ganchos 4,1 s; en `postgres.test.ts`, la
    prueba más lenta 2,9 s de 5 s.
  - Segunda tanda, commit `108b584` más un cronómetro temporal en las rondas de
    `connection-delete` (no quedó en el código); la carga subió de 3 a 36. `query-slots` 220 de
    220, la más lenta 0,62 s de 5 s ("nunca pasan", 0,54 s; la del sondeo, 0,47 s);
    `connection-delete` 300 de 300, el cuerpo de cada ronda 2,6 s de 5 s y su gancho 1,7 s de 30 s
    (el PR midió 1,14 s de cuerpo, con carga de 21); `postgres.test.ts` 760 de 760, la más lenta
    2,2 s de 5 s.

**Lo que se comprobó y se sostiene**

- `SlotOptions.sleep` no llega desde ninguna petición: los tres llamadores del producto
  (`query-jobs.ts`, y dos en `query-run.ts`) arman las opciones con un objeto escrito ahí mismo, sin
  `sleep`, y por omisión la espera es `pause`, la de siempre.
- Dan rojo por su motivo, con la prueba del PR: `pause` sin escuchar la señal, la espera por
  omisión hecha con `setTimeout` a secas, la cola que no le pasa la señal al `sleep`, la pausa de
  1 ms hecha con `sleep`, el tercero que se cuela, quien perdió su fila y no vuelve, y quien cancela
  y no deja su turno. Con la de `main`, los tres primeros pasaban: son comprobaciones nuevas.
- `postgres.test.ts`: con un rol que no se puede borrar (se le dio un permiso sobre otra base) y
  otros dos sueltos, la corrida sale en rojo con el PR y con `main`; con el PR quedan borrados los
  otros dos y el error nombra al que falló, con `main` quedan los tres. Una corrida limpia no deja
  ningún rol en el servidor. Las pruebas del rol aislado no cambiaron: el PR solo toca el gancho
  final. De los 108 roles de la lista, al gancho le llega vivo uno solo (el dueño de poco alcance):
  los de las conexiones ya se fueron al borrar la base de prueba.
- `connection-delete.test.ts`: el armado de cada ronda pasa del plazo de la prueba (5 s) al del
  gancho (30 s). Se sostiene: el armado no es lo que la ronda cuida, y otras 20 pruebas del mismo
  archivo llaman a `populate()` dentro de su cuerpo, con el plazo de 5 s. Lo que la ronda
  comprueba no cambió.
- Codex no revisó el PR: falló por cupo en `b47221d`. No dejó hilos.

Los menores de la revisión van en el informe y los vuelve issue el orquestador.
