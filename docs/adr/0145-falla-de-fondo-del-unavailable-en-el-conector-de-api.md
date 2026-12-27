# ADR 0145: el conector de API anota la falla de fondo de un `unavailable`

- Estado: aceptada, revisada
- Fecha: 2026-11-25
- Issue: otro cambio (**sigue abierto**: la causa no está demostrada)

## Contexto

El control local de otro cambio dio rojo en la prueba del tope sin anunciar: `/sin-anunciar` dio
`unavailable` y no `limit_exceeded`. Su registro (`~/.mixto/encargos/ci-555-rojo-connector-api.log`)
solo trae la clase. `readBody` convertía cualquier falla de lectura en "The service cut the answer
short" sin guardar ni la causa ni su código.

No se reprodujo (lo probado está en la bitácora de F2). Esto no arregla otro cambio: hace que el
próximo rojo, o la próxima falla en una instalación, diga qué pasó.

## Decisión

1. Cada `unavailable` al pedir o al leer deja una línea `warn` en el registro del contexto,
   "The service was unavailable", con la etapa (`request`, `redirect`, `status`, `body`) y
   **solo** el código de fondo o el estado HTTP.
2. El código sale de `underlyingCode`: el de la causa más honda (hasta cinco), y solo si tiene
   forma de código (`^[A-Z][A-Z0-9_]{1,63}$`). El error entero no se guarda ni como causa: el del
   lector HTTP trae pegados los bytes del servidor.
3. En el cuerpo cortado y en las redirecciones, el código o el estado van además en
   `sourceMessage`. En la falla al pedir, el error de la puerta pasa sin cambios.
4. Cuando la puerta no guarda la causa (`HPE_*`) o no hay una (un estado imposible), el código o el
   número se toman del comienzo de su `sourceMessage` (`CÓDIGO servidor`, `status N from ...`). Es
   un formato que vive en `packages/connectors`; dos pruebas con la puerta de verdad lo comparan.
   Si cambia, la línea sale sin código: no se pierde ni se corrompe ningún dato.

`Service` suma `log` (el del contexto). La clase y el mensaje fijo de cada error no cambian.

## Para las tareas que siguen

- Un trozo mal formado **a mitad** del cuerpo se anota como `ECONNRESET`: la puerta a la red no le
  entrega al cuerpo el error del lector HTTP (la prueba "un trozo mal formado a mitad del cuerpo
  se ve como un corte" lo fija). Un `ECONNRESET` en la etapa `body` no distingue ese caso de un
  corte. Distinguirlos pide cambiar la puerta (`packages/connectors/src/network/`).
- `packages/source-kit/src/http.ts` y `packages/connector-online-spreadsheet/src/http.ts` tienen
  lecturas con el mismo mensaje; aquí no se tocaron.
- Para seguir otro cambio: en una traza de `open`, `/anuncia` y `/sin-anunciar`, `/anuncia` salió por
  una conexión nueva que su descarte destruyó, y `/sin-anunciar` reusó la de la prueba de `open`,
  devuelta al pool, y terminó bien. No se sabe si ese reuso tiene que ver con la falla.

## Cambios de la revisión

La revisión (25-nov-2026) no encontró graves y no cambió código. Lo que comprobó, con pruebas
temporales que no quedaron en el repo:

- Ningún camino `unavailable` (pedido, redirección, estado, cuerpo) deja bytes del servidor, una
  cabecera, una dirección ni el error entero en el registro o en `sourceMessage`. El código que se
  toma del comienzo de `sourceMessage` lo escribe la puerta a la red, no el servidor.
- Un error crudo de la puerta (sin `SourceError`) no es `unavailable` para nadie: la sesión no le
  da clase, así que no le falta línea.
- **Un plazo vencido a mitad del cuerpo también se ve como un corte.** Con un servidor que manda
  un trozo y se calla, el plazo de la conexión (`timeoutMs` de la puerta; 5 s en el banco de
  pruebas) corta la lectura y la línea dice `body` con `ECONNRESET`, igual que un corte del
  servidor o un trozo mal formado. La línea no guarda los bytes leídos ni el tiempo desde el
  último trozo, que separarían esos casos. Queda como menor de la revisión.
- Un proceso sin CPU más que el plazo, con datos ya llegados, **no** vence el plazo: con 64 MB y
  una espera activa de 600 ms sobre un plazo de 300 ms la lectura terminó entera. No reproduce otro
  cambio.
