# 0130. Los que esperan reciben el cálculo que esperaban

Fecha: 2026-11-23. Estado: aceptada, revisada. Arreglo (N3, grave 1 de la frontera
F1-3), con la decisión del equipo del 23-nov-2026: **los que esperaban reciben ese cálculo**, y a la
caché no entra nada vencido para las peticiones que lleguen después. Corrige un punto del
[ADR 0109](0109-la-cache-fecha-al-empezar-en-un-solo-lugar.md). Sigue el
[ADR 0041](0041-cache-de-resultados.md) (la caché de resultados), el
[ADR 0075](0075-reclamo-de-la-cache-con-dueno.md) (el reclamo con dueño), el
[ADR 0097](0097-la-cache-en-redis.md) (Redis puede perder claves) y el
[ADR 0111](0111-servir-y-refrescar-y-el-catalogo-en-el-editor.md) (servir lo vencido, y `refresh`).
No toca rutas sensibles: `packages/platform/src/result-cache/` no está en la lista, y las suites
nuevas son archivos nuevos de `testing/`. Lo marcado como propuesta no estaba pedido. Pasó por su
revisión propia, por orden del orquestador: dos hallazgos graves, arreglados (ver "Cambios de la
revisión").

## Qué pasaba

Desde el ADR 0109, lo que vence mientras se calcula no se guarda. Los que esperaban a quien
calculaba solo miraban la caché: no encontraban nada, el primero reclamaba, calculaba otra vez y
tampoco guardaba. Las consultas iban en fila, una entera tras otra; con el plazo de la consulta,
las últimas fallaban por tiempo. El informe de la F1-3 lo midió: veinte peticiones, dos
instancias, un cálculo más largo que la política: veinte consultas y 16 de 20 por tiempo; por el
motor, cinco peticiones con 2,5 s de plazo: 3 consultas a la fuente y 3 rechazadas. El ADR 0109 lo
daba por aceptado ("se acepta una consulta de más"); no era una: era una por cada petición que
esperaba.

## Decisión

1. **Quien calcula deja una entrega, y los que esperaban la reciben.** Al terminar, antes de
   soltar el reclamo, el que calculó escribe en el mismo adaptador de la caché (memoria, Postgres
   o Redis: el del ADR 0012) una entrada `qdeliver/<espacio>/<huella>/<dueño>` con lo mismo que él
   devuelve: el valor, comprimido, con `storedAt` = el inicio del cálculo. Vale entre instancias
   porque pasa por el adaptador compartido; nada depende de estar en el mismo proceso.
   - **Siempre, no solo si no entró a `qres/`.** Un cálculo puede terminar con menos vida restante
     que una vuelta de espera: la entrada se guarda y vence antes de que el que espera vuelva a
     mirar. La entrega no depende de la vida de la entrada. Se publica también lo que nació
     vencido, lo que `keep` no dejó guardar y lo que devuelve un refresco (`refresh` comparte
     `leader`): un lector puede estar esperando el reclamo de un refresco.
   - **Lo mismo que devuelve el primero.** Si el que ganó el reclamo encontró algo vigente en
     `qres/` al volver a mirar, eso es lo que entrega. **No vuelve a publicar la entrega de otro
     cálculo** que recibió al ganar el reclamo (esperaba a X, X terminó, ganó): ese cálculo ya
     terminó, y mientras esta petición tiene el reclamo nadie calcula, así que una petición que
     llegara entonces recibiría un resultado de antes de que llegara. Los que esperaban a X ya
     miran la entrega de X antes de pasar a un dueño nuevo.

2. **Un pedido que espera sabe a qué cálculo espera por el dueño del reclamo.** El reclamo ya
   tiene dueño (un UUID por intento, ADR 0075). Quien lo ve ocupado lo lee con `cache.get` y
   espera la entrega de ese dueño. Si el dueño cambia (el reclamo venció y otro calcula), primero
   mira la entrega del anterior y después pasa al nuevo. Si dos calculan a la vez (un reclamo
   perdido), hay dos entregas con dos nombres y cada espera recibe solo la de su dueño: nunca una
   mezcla. Un dueño que no tiene forma de UUID se ignora: se espera como antes.
3. **Una petición que llega después de que el cálculo terminó no puede leerlo, y calcula de
   nuevo.** Tres cosas juntas:
   - La entrega no es una entrada de la caché: una petición nueva solo lee `qres/` (y `qstale/`), a
     donde nunca entra nada vencido. A `qdeliver/` solo llega quien aprendió el dueño.
   - El dueño solo se aprende mirando el reclamo vivo, y la entrega se publica **antes** de
     soltarlo. Quien vio el reclamo puesto y la entrega todavía sin publicar llegó durante el
     cálculo. No depende de ningún reloj de las instancias (salvo el caso de la entrega tardía,
     más abajo).
   - Si soltar el reclamo falla y queda puesto hasta `leaseMs`, un recién llegado vería un dueño
     con su entrega ya publicada. La regla: **solo se acepta una entrega que no estaba en la
     primera mirada, hecha después de leer al dueño.** Si ya estaba, ese cálculo terminó antes de
     que llegara: suelta ese reclamo (`releaseIfOwner`, con el dueño, que solo toca el suyo) y
     calcula. Esa mirada es solo a la entrada de la entrega y tiene tres respuestas (desde la
     revisión): estaba, no estaba, o no se pudo saber. Con "no se pudo saber" no se adopta a ese
     dueño y la vuelta siguiente mira de nuevo.
   - Quien gana el reclamo vuelve a mirar la entrega del dueño que vigilaba antes de calcular:
     cierra la carrera "miré, terminó, reclamé".
4. **Si el cálculo falla o se cancela no se publica nada.** El reclamo se suelta, y los que
   esperaban no reciben su error: uno reclama y calcula lo suyo, y los demás esperan a ese, cada
   uno dentro de su propio plazo. Con la fuente caída, cada uno intenta y falla por su cuenta, en
   fila, como antes de este arreglo (queda abierto).
5. **Lo que corta la espera: nada.** La huella de la llave (`queryCacheDigest`) lleva la
   generación de invalidación, la versión del dataset, la decisión de acceso de quien pide y los
   secretos de la conexión. Invalidar solo sube la generación (no borra entradas); publicar una
   versión o cambiar un permiso cambia la huella. Las peticiones nuevas después del corte tienen
   otra huella, otro reclamo y otro cálculo. El primero recibe, en los tres casos, su cálculo leído
   al empezar (`runQuery` no revisa nada al terminar) y lo guarda bajo la huella vieja, que nadie
   vuelve a pedir. Los que esperaban ya tenían esa huella: reciben lo mismo que el primero, ni más
   ni menos. Lo prueban tres casos por el motor.
6. **Qué recibe el que esperó.** `origin: "cache"` (la documentación ya decía "lo que dejó otra
   petición que lo calculaba"), `ageSeconds` desde el inicio del cálculo, el `expiresAt`
   verdadero (puede estar en el pasado, igual que el de un `computed` que no se guardó), `stale:
   false` y sin refresco. Su fila del historial es la de una respuesta de la caché (`from_cache`,
   sin bytes leídos de la fuente). Una prueba por el motor lo fija.

## Qué limpia lo entregado, y cuándo

- **La entrada** vive `deliveryMs` (30 s por defecto), contados por el adaptador: Redis la vence
  solo; en Postgres se ignora al leer y la borra `prune()` de la tarea horaria; en memoria, con su
  reloj. La fila de Postgres no dura 30 s: dura hasta el siguiente `prune()`, a lo más una hora.
- **El archivo de un resultado grande** es propio de la entrega
  (`qdeliver/<espacio>/<huella>/<dueño>.json.gz`, con tamaño y sha256). No se comparte el de
  `qres/`: una entrega que nació vencida podría pisar el archivo al que apunta una entrada vigente
  o su copia `qstale/`, y la limpieza podría borrar un archivo sin entrada antes de que lo recojan.
  `pruneResultFiles` también lista `qdeliver/` y borra los archivos cuya entrega ya no está (misma
  gracia que los de `qres/`: uno escrito antes que su entrada puede borrarse en una ventana de
  milisegundos, y el que esperaba calcula). Lo que devuelve sigue contando solo los de `qres/`.
- **Todo lo que borra o lista por prefijo**, y si `qdeliver/` lo necesita:
  - `evict`: no. Borra la entrada, la copia vencida y el archivo de una llave; las entregas no se
    pueden enumerar por llave (su nombre lleva un dueño) y viven `deliveryMs`. Nadie lo llama
    fuera de pruebas.
  - Invalidar: no toca entradas (sube una generación). Lo que se entrega bajo la huella vieja solo
    lo recibe quien ya esperaba esa huella.
  - El borrado de un espacio: no hay ninguno que toque `qres/`, `qstale/` ni `qflight/`; lo guardado
    de un espacio borrado se vence solo, y sus archivos los limpia `pruneResultFiles`. `qdeliver/`
    sigue el mismo camino.
  - `pruneResultFiles`: sí, ya lo hace (arriba).
  - `prune()` de cada adaptador: no cambia. Borra lo vencido por clave, sin mirar prefijos.
- **Si se pierde** (Redis la expulsa, vence antes de que llegue el que esperaba, el archivo no está
  o no calza), el que esperaba no la encuentra y, con el reclamo libre, calcula. Es una consulta de
  más **en total** (el primero que reclama; los demás esperan a ese), nunca el resultado de otro
  cálculo ni uno vencido para una petición nueva. Un archivo que no calza (tamaño o sha256 distinto)
  cuenta como perdido: nunca se entrega.

## `deliveryMs` contra la espera

Funciona solo si el que espera mira dentro de ese plazo. Una vuelta de espera es: un intento de
reclamo, la lectura del dueño, la de la entrega, un sueño de a lo más `pollMs.max` (250 ms por
defecto) y la mirada a la caché. Con el servicio sano son milisegundos más 250 ms: 30 s son más de
cien vueltas. Cada operación del almacenamiento va con `bounded` (`operationMs`, 5 s; los archivos,
`fileOperationMs`, 30 s): si el servicio contesta justo antes de su plazo en cada una, una vuelta
puede acercarse a 30 s, y ahí la entrega puede vencer antes de que la mire. Entonces el que
esperaba calcula: una consulta de más. Por eso es un plazo y no un supuesto de correctitud: si
falla, se calcula, no se entrega otra cosa. Una prueba usa una entrega que vive menos que una
vuelta (`deliveryMs: 1`) y afirma consultas de más, ningún dato ajeno y ningún error.

## Qué cuesta (medido)

Contado con una caché que cuenta sus llamadas, sobre el código de antes y el de ahora (una consulta
de un segundo, política de 10 minutos):

| Caso                | Antes                            | Ahora                                |
| ------------------- | -------------------------------- | ------------------------------------ |
| Sin esperas, chico  | 1 `set`, 2 `get`                 | **2 `set`**, 2 `get`                 |
| Sin esperas, grande | 1 `set`, 1 archivo escrito       | **2 `set`, 2 archivos escritos**     |
| 19 esperan, 1 s     | 154 `get`, 134 reclamos, 1 `set` | **420 `get`**, 134 reclamos, 2 `set` |

- Cada cálculo suma **una escritura** a la caché (una fila de Postgres, hasta el siguiente
  `prune()`; con el tope en línea de fábrica de 256 KB comprimidos, ≈ 340 KB como mucho por fila),
  y **un archivo más** si el resultado es grande. Es por cálculo, no por petición.
- Cada vuelta de una espera hace dos lecturas más (el dueño y su entrega): de 1 a 3 `get` por
  vuelta. Los reclamos (un `setIfAbsent` por vuelta) no cambian. Con "servir y refrescar"
  encendido una vuelta ya leía dos claves: pasa de 2 a 4 (medido en la revisión: 288 y 554 `get`
  con 19 esperando).
- La entrega se escribe antes de responderle a quien calculó y antes de soltar el reclamo: suma
  esa escritura (y la del archivo, si es grande) a su respuesta y a la espera de los demás,
  también cuando antes no se escribía nada (nació vencido, `keep` en falso). Cada una con su
  plazo (`operationMs`, `fileOperationMs`).
- Alternativa que no se tomó: publicar solo si alguien dijo que espera (una marca que los que
  esperan renuevan). Ahorra la escritura del caso sin esperas, pero agrega una pieza con su propia
  ventana (quien se anota después de que el que calcula miró).

## Qué se supone, y qué pasa si falla

- **Se supone que el que espera recoge la entrega dentro de `deliveryMs`.** Si no, calcula.
- **Se supone que el adaptador cumple el ADR 0075** (`setIfAbsent` atómico, el valor del reclamo es
  el dueño): es lo que permite leer al dueño. Si el valor no es un UUID, se espera como antes.
- **Ventanas de una consulta de más**, nunca de un dato ajeno. Las decidió el orquestador el
  23-nov-2026 (no hace falta que las apruebe el equipo):
  - Quien llega justo al soltar el reclamo es una petición nueva y calcula. Ejemplo: el reclamo
    todavía está puesto y la entrega ya se publicó cuando esa petición mira por primera vez al
    dueño: ve la entrega ya publicada, suelta el reclamo y calcula. Es lo mismo que si hubiera
    llegado un instante después. El tamaño de la ventana es el de un viaje a la caché alrededor del
    fin del cálculo.
  - Quien, al mirar el reclamo por primera vez, lo encuentra libre o ya de otro cálculo, no conoció
    al dueño que acababa de terminar: no puede recibir su entrega y calcula, o espera al nuevo
    dueño. Cerrar esta ventana del todo pide que los que esperan se anoten (ver arriba).
- **Una entrega que se escribe tarde.** Si la escritura de la entrega pasa su plazo
  (`operationMs`), se da por fallida, el reclamo se suelta y quien esperaba calcula. La escritura
  puede llegar igual más tarde: se borra apenas conteste (como el reclamo de `claim`, ADR 0075). Si
  además soltar el reclamo falla y queda puesto hasta `leaseMs`, una petición que llega en esa
  ventana ve un dueño sin entrega, y la recibiría si la escritura aterriza y ella la lee antes de
  que se borre. **Esta ventana no termina en una consulta de más: termina en que una petición
  nueva recibe un cálculo que terminó antes de que llegara** (a lo más `leaseMs` antes, 15 s). Es
  la única que queda así. No son dos fallos sueltos: un mismo tropiezo de la conexión de quien
  calculó puede dejar en el aire la escritura de la entrega y la suelta del reclamo. No se puede
  cerrar desde quien llega: las dos señales con que quien calculó dice "terminé" (la entrega y la
  suelta) están las dos sin confirmar, y para quien mira el reclamo se ve igual que un cálculo en
  curso. La revisión la deja como supuesto, con esta redacción.
- **Dos cálculos a la vez** (un reclamo perdido): cada espera recibe lo de su dueño; el que
  termina tarde deja una entrega que nadie recoge y que vence sola.
- **El reloj de la caché es del servicio** (ADR 0075 y 0097) para la vida de la entrega; el de la
  app solo fecha `storedAt` (el inicio del cálculo, como siempre).

## Lo que no cambia

La decisión del equipo del 22-nov-2026: a la caché no entra nada vencido, `storedAt` es el inicio del
cálculo y la suite de fechado (`testing/result-cache-dating.ts`) sigue igual y en verde con los tres
adaptadores. Tampoco cambia el contrato de `ResultCache` ni `query-run*.ts`.

## Para las tareas que siguen

- Quien agregue otro camino que calcule detrás de un reclamo tiene que pasar por `leader`: ahí se
  publica la entrega. Un camino que reclame y calcule por su cuenta deja a los que esperan sin su
  cálculo.
- Quien cambie el nombre o el contenido del reclamo tiene que conservar que su valor sea el dueño
  (un UUID), porque de ahí se lee a qué cálculo se espera.
- La fila de fallos con la fuente caída (cada espera falla por su cuenta, en fila) es otro cambio.
- Si alguna vez hace falta cerrar las ventanas de arriba, la salida es que los que esperan se
  anoten con una marca que renuevan; este ADR la describe y no la toma.
- Las pruebas que cuentan escrituras de la caché de resultados deben contar la entrega: una
  escritura más por cálculo.

## Pruebas

`testing/result-cache-delivery.ts`, corrida con memoria y con Postgres
(`result-cache/result-cache-delivery.test.ts`) y con Redis (`result-cache-delivery-redis.test.ts`),
con dos instancias sobre el mismo servicio, y una vez más en memoria con la segunda instancia
lenta (desde la revisión). Por el motor, en `apps/web/src/server/query-cache.test.ts`:
cinco peticiones con 2,5 s de plazo, qué dice la respuesta del que esperó y su fila del historial, y
los tres cortes (invalidar, publicar una versión, cambiar un permiso). Cada regla se rompió a
propósito y su prueba dio rojo; el PR lo anota.

## Cambios de la revisión

Revisión propia (Fable 5.2, esfuerzo alto, 2026-11-24), PR de revisión sobre `claude/arreglo-456`.
Las dos reproducciones del informe de la F1-3 se repitieron con el código de main y con el del PR.
Con main: 20 consultas y 16 de 20 por tiempo; por el motor, 3 consultas, 2 cumplidas y 3 rechazadas.
Con el PR: una consulta y nadie falla. La revisión intentó que alguien recibiera un dato que no le
corresponde o que la caché sirviera algo vencido. Encontró dos graves, los dos arreglados.

### 1. Una primera mirada que falla contaba como "no estaba" (grave, de la fase)

La regla de la decisión 3 ("solo se acepta una entrega que no estaba en la primera mirada") es lo
único que separa a quien esperaba de quien llega después con el reclamo de un cálculo terminado
todavía puesto. Ese reclamo queda puesto por más de un camino: soltarlo falla, o una renovación
aterriza después del cierre y lo retoma. La mirada usaba la misma lectura que entrega el resultado,
que devuelve "no hay" tanto si la entrega no está como si no se pudo leer: la caché falló o pasó su
plazo, o el archivo de un resultado grande no vino. Con eso, quien llegaba después adoptaba al dueño
y en la mirada siguiente recibía el cálculo, con `origin: "cache"` y pasado de su política: un
cálculo de 100 s con política de 60 s, entregado a una petición que llegó cuando ya había
terminado. Es lo que el issue pide que no pase nunca. No cruza espacios, versiones ni permisos: la
huella es la misma.

**Arreglo:** la primera mirada (`published`) mira solo la entrada y responde estaba, no estaba o no
se pudo saber. Con "no se pudo saber" no se adopta al dueño, y la vuelta siguiente mira de nuevo.
Una entrada presente cuenta como publicada aunque su archivo falte o no calce: ese cálculo ya
terminó igual. De paso, esa mirada ya no baja el archivo de un resultado grande para descartarlo.

**Qué pasa si la mirada sigue fallando:** no se adopta a nadie y se espera a que el reclamo venza
(`leaseMs`), como con un proceso muerto antes de este arreglo. Quien sí esperaba y no pudo mirar a
tiempo puede encontrar la entrega ya publicada cuando por fin mira, y calcula: una consulta de más.

**Pruebas** (en la suite, con los tres adaptadores): la lectura de la entrada falla una vez; no se
puede hacer nunca (espera el vencimiento del reclamo y calcula, sin error); y con un resultado
grande, el archivo falla o todavía no aparece. Sin el arreglo fallan 12 de 104.

### 2. La suite pasaba solo si la máquina alcanzaba (grave, de mantenimiento)

El issue pide las pruebas "sin servicios ni suerte", y la suite decía que su única medida de tiempo
real era una. No era así. En doce pruebas el cálculo dormía de 20 a 100 ms y la prueba pasaba solo
si todas las demás peticiones alcanzaban a mirar al dueño en ese rato. Dos de ellas dependían
además del cruce entre dos conexiones: una lectura que salía antes de publicar o de guardar y
llegaba después. Con el `result-cache.ts` del PR la suite falló sola en 3 de 34 corridas, cada vez
una prueba distinta:

- 2 de 8 con la máquina ocupada por otros hilos (carga promedio cerca de 10). En esas ocho la suite
  ya llevaba al final las pruebas nuevas de la revisión; las que fallaron eran de las del PR.
- 1 de 10 con la máquina cargada a propósito, con el PR tal cual.
- 0 de 16 en calma, con el PR tal cual.

Con una de las dos instancias de 30 a 40 ms más lenta por operación, la suite del PR falla siempre:
7 u 8 de 21, entre ellas la reproducción del informe.

**Arreglo:** en una ráfaga cada petición corre en su propia instancia, sobre un cliente que cuenta
los reclamos que pierde, y el cálculo termina cuando cada una de las demás perdió el suyo dos veces
desde que el cálculo empezó (`crowd`): dio una vuelta entera esperándolo, y entre un reclamo perdido
y el siguiente miró al dueño y su entrega. No queda ninguna pausa de la que dependa un resultado;
la del plazo de cinco cálculos sigue, porque mide un plazo real. La prueba de la entrega corta
repite la lectura que se cruzó con una publicación, y la de poca vida mueve el reloj al guardar. La
suite corre además en memoria con la segunda instancia lenta, para que una pausa nueva falle siempre
y no a veces. En `query-cache.test.ts`, cada una de las dos peticiones que esperan corre en su
instancia: antes se contaban dos reclamos perdidos, que podían ser de la misma.

> Nota del 26-nov-2026 ([ADR 0168](0168-pruebas-que-fallaban-solas-con-la-maquina-cargada.md)):
> la segunda instancia lenta ya no duerme 30 ms por operación: va atrás 50 vueltas del ciclo de
> eventos. Con eso una pausa nueva ya no falla ahí por lenta; ahora la ataja una prueba que lee la
> suite y exige que sus líneas con reloj sean solo las declaradas ahí (una ventana de 60 ms y la
> vuelta de una espera por condición, además de su función). La del plazo de cinco cálculos ya no
> mide un plazo real: la caché de resultados recibe el reloj con que cuenta `waitMs`
> (`waitClock`), y en esa prueba cada cálculo lo adelanta 200 ms.

**Con el código de main las reproducciones siguen en rojo por lo que afirman**, que es lo que pide
el issue: "veinte peticiones… una consulta" da 20 consultas, y la del plazo de cinco cálculos, 15 o
16 de 20 por tiempo. La espera no mira ninguna lectura de la entrega a propósito: una primera
versión de `crowd` esperaba a que las demás leyeran la entrega, y con el código de main, que no la
lee nunca, la prueba se quedaba colgada hasta su plazo en vez de mostrar las 20 consultas. De las
104 pruebas, 92 fallan con el `result-cache.ts` de main.

La suite pasó de 63 a 104 pruebas. Con los tres adaptadores tarda unos 4 s (antes, unos 6); la
instancia lenta suma unos 13 s.

### Lo que se comprobó y no falló

- **El dueño de la entrega.** Quien espera al segundo de dos cálculos seguidos no lee la entrega
  del primero: solo conoce al dueño que vio en el reclamo. Si el primero publica tarde, la reciben
  solo los que lo vieron calcular. Quien gana el reclamo y releva no publica.
- **Lo que cambia mientras se calcula** (invalidar, publicar una versión, quitar un permiso). Los
  que esperaban tenían la huella de antes del corte y reciben lo del primero. Main ya hacía lo
  mismo cuando el cálculo cabía en la política: quien esperaba leía la entrada guardada bajo la
  huella vieja. No es de este PR.
- **Los espacios.** La llave lleva el espacio y la huella; una entrega que apunta a otro archivo no
  se sigue (`unpack`, con su prueba de main). No hay ningún borrado de un espacio que toque la
  caché. `evict` no tiene quien lo llame fuera de pruebas.
- **Los relojes.** La vida de la entrega la cuenta el servicio. Que una entrega se acepte no
  depende de ningún reloj: depende de la primera mirada. Un reloj adelantado alarga o acorta la
  vida de una entrega, no deja servirla a quien llegó después.
- **El archivo grande.** Se lee una sola vez, y el tamaño y el sha256 se comprueban sobre esos
  mismos bytes.
- **El costo.** Medido de nuevo con una caché que cuenta: 1 `set` y 2 `get` pasan a 2 y 2; con un
  resultado grande, de 1 archivo a 2; con 19 esperando, 154 `get` pasan a 420, con 134 reclamos en
  los dos casos. Coincide con la tabla. Lo que la tabla no decía quedó agregado arriba.
- **La compuerta.** Sobre la punta del PR (`6e41d46`) contra `026a3a5`, el main que trae la rama
  (`origin/main` avanzó solo un documento): 254 pruebas en archivos nuevos o cambiados, 58 fallan
  con el código de main; de las de main falla una con el código del PR, la declarada; no desaparece
  ninguna. Esas cifras coinciden con las del PR. La corrida salió roja, por la revisión y no por el
  PR: la fase P corre sobre el árbol del disco y tomó cuatro reproducciones sueltas de la revisión
  que fallan a propósito (P: 5.936 pruebas y 4 fallan; sin esas ocho pruebas sueltas son las 5.928
  del PR, sin ninguna falla). Las cifras de la compuerta sobre la punta de la revisión van en su PR.
- **Codex** no revisó el PR: la cuenta llegó a su límite. No dejó hallazgos.

### Reglas rotas a propósito

Cada una dio rojo con la suite final: `decide` sin mirar la entrega del dueño que vigilaba; aceptar
la entrega que ya estaba en la primera mirada; que el relevo publique; `follow` sin mirar la
entrega del dueño anterior (antes de la revisión no la marcaba ninguna prueba; ahora, una nueva);
"no se pudo saber" tomado por "no estaba", y tomado por "estaba". Y tres de las del PR cuya prueba
se reescribió: entregar solo si no se guardó, entregar solo si `keep` dejó guardar, y no entregar
lo que nació vencido.

### Menores (no se arreglan aquí)

1. Ninguna prueba falla si quien espera deja de mirar la entrega al despertar (`serve`, después
   del sueño). Sin esa mirada, con un reclamo que no se soltó, los que esperaban la recibirían
   recién cuando el reclamo venciera.
2. La fila de Postgres de una entrega chica (hasta unos 340 KB) y el archivo de una grande duran
   hasta la limpieza de la hora, uno por cálculo. Un dataset con política de un segundo y consultas
   seguidas deja hasta 3.600 por hora. Quien calcula podría borrarlos pasado `deliveryMs`.
3. Quien encuentra algo vigente al ganar el reclamo (y un refresco que no tenía qué refrescar)
   vuelve a comprimir y a escribir ese resultado como entrega, aunque nadie lo espere.
4. Si listar `qdeliver/` falla, `pruneResultFiles` lanza y se pierde la cuenta de los archivos de
   `qres/` que ya borró.
5. Quien espera puede pasar su plazo por más que antes: una vuelta hace hasta tres lecturas más
   antes de volver a mirar su plazo y su señal.
6. Con relojes distintos entre instancias, quien espera puede recibir por la entrega una entrada
   vigente para quien ganó el reclamo y ya vencida para él. En main seguía esperando.
7. La fase P de la compuerta corre sobre el árbol del disco e incluye los archivos sin seguir: una
   reproducción suelta la pone roja. Es de la herramienta, no de este PR.
