# 0072. El presupuesto del cuerpo y el 503 en el conector de API

Fecha: 2026-11-20. Estado: aceptada, revisada. Arreglo (N3). Toca una ruta
sensible (`packages/connector-api/src/`): lleva revisión propia. Lo marcado como propuesta no estaba
pedido.

## Qué pasaba

1. **El cuerpo se leía con el tope de una respuesta, no con lo que quedaba del presupuesto.**
   `PageWalker.next` llamaba a `readBody(response, MAX_RESPONSE_BYTES)` (16 MiB) y recién después
   comparaba el total con `maxBytesRead`. Con un presupuesto de 1 MiB y una página de 8 MiB se
   leían los 8 MiB y el error llegaba al final: en una API que cobra por dato, cada página que no
   cabía consumía más de lo que el límite permitía.
2. **Un 503 con `Retry-After`, repetido hasta agotar los reintentos, salía `unavailable`.** `send`
   lo trata como un pedido de esperar (igual que el 429) y devuelve la respuesta al agotarse, pero
   `errorForStatus` solo miraba el estado y mandaba todo 5xx a `unavailable`. El ADR 0036 y el
   comentario de `send` decían `limit_exceeded`.

## Decisión

1. **Cada lectura de cuerpo lleva el menor entre `MAX_RESPONSE_BYTES` y lo que queda del
   presupuesto** (`maxBytesRead` menos lo ya leído; sin presupuesto, solo el tope de la respuesta).
   `readBody` cuenta trozo a trozo lo que entrega `response.body` y corta en el primer trozo que
   pasa el tope: se leen a lo más el tope más ese trozo, se cancela el cuerpo y no se pide más. El
   error es `limit_exceeded`; si el tope era el presupuesto, el mensaje de la fuente es el del
   presupuesto (`the read went over N bytes`), el mismo de antes. Un cuerpo que justo cabe se lee.
2. **Un solo criterio para "el servicio pide ir más despacio"**: `isThrottled(status, headers)`
   (429, o 503 con `Retry-After`). Lo usan `send` (decide si espera y reintenta) y `errorForStatus`
   (decide si el error es `limit_exceeded`), así no pueden separarse. Un 503 sin `Retry-After` sigue
   siendo `unavailable` y no se reintenta. `errorForStatus` ahora recibe las cabeceras; la prueba de
   conexión pasa por la misma función.

### Cómo estaba el cuerpo comprimido (revisado)

La puerta a la red (`createGuardedNetwork`) habla con `node:http` y `node:https`, que no piden
`gzip` ni descomprimen: entrega los bytes tal como vienen por la red, y el conector no pide
`Accept-Encoding`. Hoy, entonces, lo que se lee de la red y lo que entrega el cuerpo son lo mismo, y
el tope ya contaba lo correcto. Qué pasa con un servicio que responde comprimido sin que se lo
pidan (medido con una prueba por la puerta de verdad):
con `Content-Encoding: gzip` y un cuerpo de 8 MiB de espacios (unos 8 KiB comprimidos), la lectura
cuenta los bytes comprimidos, que son los que viajaron, y falla al leerlos con `configuration`
(`The service did not answer JSON`): no sale `limit_exceeded` ni se descomprime en memoria. Con
un presupuesto de 4 KiB sale `limit_exceeded`; con 64 KiB, `configuration`. La clase
`configuration` es la de siempre para "no es JSON", pero el mensaje no dice que el servicio mandó
algo comprimido; queda anotado en "Queda abierto" del PR.

El conteo tampoco debe depender de que la puerta no descomprima: si un día descomprime,
`response.body` entrega la salida de descomprimir, que es lo que ocupa memoria, y el tope tiene que
contar esa. Por eso `readBody` hace las dos cuentas: rechaza sin leer si el `Content-Length`
anunciado (lo que viaja por la red) ya pasa el tope, también con `Content-Encoding`, y cuenta trozo
a trozo lo que entrega `response.body` (lo que sale de descomprimir), cortando en el primer trozo
que lo pasa. Hay pruebas de las dos cosas: un cuerpo codificado que anuncia más que el tope no se
lee, y uno que anuncia 8 KiB y sale de 8 MiB se corta al pasar 1 MiB.

## Supuestos y qué pasa si fallan

- **El servicio manda trozos de tamaño razonable.** "A lo más el tope más un trozo" vale por lo que
  entrega el flujo: un trozo gigante de una sola vez ocuparía su tamaño. Node entrega trozos de
  hasta 64 KiB desde un socket, y un descompresor, de 16 KiB por defecto. Si falla, se lee más de
  lo medido en ese único trozo, pero igual se corta ahí y el error es el mismo: no se pierde ni se
  corrompe ningún dato.
- **El presupuesto es un tope, no una cuenta exacta de lo que cobra el servicio.** Lo que el
  servicio ya mandó por la red antes de que se cancele (lo que el sistema operativo ya tenía en sus
  búferes) no se puede recoger. Se cuenta lo que el conector pidió leer.

## Para las tareas que siguen

- **Tarea 28 (conector de API consultable) y cualquier lectura nueva por HTTP:** el tope de cada
  lectura de cuerpo es `min(MAX_RESPONSE_BYTES, presupuesto que queda)`, y se lee con ese tope; no
  leer con el tope entero y comparar después. Cada página que se pide pasa por esa regla en
  `reader.ts`.
- **Cualquier traducción de estado a clase de error** pasa por `errorForStatus` con las cabeceras, y
  la decisión de esperar y la de `limit_exceeded` salen de `isThrottled`. No volver a mirar
  `status === 503` por separado.
- Si la puerta a la red empieza a descomprimir, el conteo ya es el correcto; falta decidir si
  `Accept-Encoding` se pide (hoy no). Es una decisión aparte.

## Cambios de la revisión

Revisión propia (2026-11-20), en otra sesión y desde cero. Un hallazgo grave, arreglado
con sus pruebas; los menores quedaron en el informe de la revisión, para un issue.

**El tope de 16 MiB por respuesta se podía perder (grave: aflojaba una comprobación).** En main el
tope de una respuesta valía siempre, y el presupuesto se comparaba aparte. El arreglo los juntó en
un solo número, `min(tope, lo que queda)`, pero lo calculaba con `Math.max(0, presupuesto − leído)`
y preguntaba `>= tope`: con un presupuesto que no es un número (`NaN`) las dos cuentas dan `NaN`,
ninguna comparación da verdadero, y `readBody` recibía `NaN` como tope y leía el cuerpo entero. Se
midió por la puerta a la red de verdad: un cuerpo de 40 MiB se leyó completo, y con el código de
main se cortaba a los 16 MiB. El contrato no revisa `limits` antes de llamar a `read`
(`defineConnector` revisa solo las opciones del recurso), así que nada garantiza que ese número
llegue bien formado. Se arregló en los dos lugares:

- `readWithinBudget` (`reader.ts`) pregunta `lo que queda < tope`. Solo entonces baja el tope; con
  cualquier otra cosa (un presupuesto más grande, infinito o que no es un número) vale el tope de
  una respuesta, como en main.
- `readBody` (`service.ts`), que es donde el tope se hace cumplir y lo que la tarea 28 va a usar,
  pregunta si cabe (`<= maxBytes`) y corta si la respuesta no es que sí, tanto para el tamaño
  anunciado como para lo contado trozo a trozo. Con un tope que no es un número corta en el primer
  trozo, en vez de dejar pasar todo.

Cinco pruebas nuevas en `connector.test.ts`; tres fallan sin el arreglo (las dos de `readBody` con
tope `NaN` y la lectura con presupuesto `NaN`) y dos cuidan que un presupuesto infinito o más grande
que el tope tampoco lo quite.

**Lo que la revisión midió y se sostiene** (por la puerta a la red de verdad, contra el servicio
simulado):

- La puerta no pide `gzip` ni descomprime: el conector manda `accept`, `user-agent` y la
  credencial, nada más.
- Un cuerpo mandado de un solo golpe (8 MiB en una escritura) le llega al conector en trozos de
  64 KiB como mucho, así que "el tope más un trozo" vale.
- Al cortar por presupuesto la conexión se cierra: con 1 MiB de presupuesto y un cuerpo de 256 MiB
  el servicio alcanzó a mandar 1,4 MiB (lo que cabía en los búferes) y quedó sin peticiones en
  curso. Con un lector detenido, la puerta frena al servicio en 1,2 MiB.
- Con un `Content-Length` que anuncia menos de lo que manda (10 bytes anunciados, 4 MiB
  mandados), la puerta le entrega al conector solo los 10 anunciados y el cuerpo termina ahí. No
  se midió cuánto del resto alcanzó a cruzar la red.
- Cancelar con el cuerpo detenido a medias, o durante la espera de un `Retry-After`, termina en el
  acto con el motivo de quien canceló y sin peticiones en curso.
- Las seis pruebas que el PR dice que fallan con el código de main, fallan.

**Lo que conviene saber y no se cambió:**

- El presupuesto cuenta los cuerpos que se leen (las páginas con estado 2xx). El cuerpo de un 429,
  de un 503 o de una redirección se descarta sin leer y no se cuenta, pero algo cruza la red antes
  de que la conexión se cierre: medido, medio MiB por cada intento descartado, con un servicio que
  manda un cuerpo grande en su 429. Entra en el supuesto de los búferes, de más arriba.
- Hoy el producto no le pasa `maxBytesRead` a este conector: fuera de las pruebas y de la suite
  de conformidad, el único llamado a `read` de una sesión es el de los archivos subidos
  (`apps/web/src/server/files.ts`), y no lleva ese límite. El presupuesto empieza a contar de
  verdad con la tarea 28.
