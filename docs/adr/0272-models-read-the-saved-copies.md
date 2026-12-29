# 0272. Los modelos de datos leen las copias guardadas

Fecha: 2026-12-27. Estado: propuesta. Primera parte de la tarea 7 de F5a. Junta el motor del modelo (ADR
[0237](0237-the-engine-that-computes-with-the-model.md) y 0246) con los datasets guardados (ADR
[0269](0269-saved-datasets.md)). Las elecciones de aquí las tomó Claude con el valor recomendado; ninguna es una
aprobación del equipo.

## Contexto

El contrato del modelo (ADR 0225, punto 5) dice dónde se calcula: en la fuente si todas las tablas son de una misma
conexión, y sobre copias guardadas si no. La segunda mitad no existía: el motor iba siempre a la fuente, y una pregunta
que juntaba dos conexiones respondía `needs_saved_copy` aunque los datasets estuvieran guardados.

Lo que no puede pasar: que una respuesta junte cifras de dos momentos, que la copia muestre a alguien una fila que en
vivo no vería, o que guardar un dataset deje sin respuesta a un modelo que ya respondía.

## Decisión

**1. Cada dataset dice en qué lugares se puede leer.** Primero las copias del espacio, si tiene una que valga (la regla
del ADR 0269, sin otra aparte), y después su conexión. Si su dueño pidió no ir a la fuente cuando falta la copia, la
conexión no se ofrece nunca, tampoco para juntarlo con una tabla que está en vivo.

**2. Una pregunta se responde entera en un solo lugar,** el primero que tengan todas las tablas que usa. Así:

- si todas tienen copia, sale de las copias, aunque sean de conexiones distintas;
- si a una le falta, sale de la conexión, siempre que sea la misma para todas y ninguna lo prohíba;
- si no hay un lugar para todas, responde `needs_saved_copy` y nombra la primera tabla de la pregunta que no tiene
  copia: la que hay que guardar.

Cuentan también las tablas que la pregunta no nombra pero que hacen falta para el permiso de quien pide, las tasas de
cambio y el calendario. Las que no se usan no cambian nada.

**3. Si el lugar elegido no sirve, se empieza de nuevo.** El motor mira las tablas antes de la primera sentencia. Si aun
así aparece una que no está ahí, bota lo calculado y responde otra vez en los lugares que quedan. Cada vuelta tiene
menos lugares que la anterior, así que termina.

**4. Si un refresco cambia una copia a mitad de una pregunta, se repite la pregunta entera** con las copias de ese
momento. Si la copia falta y nadie puso otra, no se vuelve a intentar con ella: sale de la fuente, o se dice que falta.

**5. Leer copias pasa por la misma puerta** (`runQuery`) con un destino propio, que lleva qué copias lee:

- la política de filas y columnas va dentro de la sentencia, igual que en la fuente, y se decide con las reglas de hoy;
- no ocupa un lugar de las conexiones ni pide confirmar una lectura grande, porque no las toca;
- valen los límites de las conexiones de donde salieron las copias: de cada límite, el más bajo;
- una conexión que se está quitando tampoco se lee por su copia;
- un agente recibe la respuesta solo si cada conexión de origen se lo permite (ADR 0271), y se mira antes de abrir
  ninguna copia. Las columnas sensibles le llegan vacías;
- el historial nombra la conexión si es una sola. Si son varias, queda vacía, y sus cifras no se le muestran a otra
  persona: no hay una conexión que diga si las puede ver;
- con política de por medio, el mensaje de error del almacén va solo a quien ve todo lo que hay en todas esas conexiones.

**6. La respuesta dice de cuándo es la copia más vieja que leyó y si alguna está atrasada,** también la del calendario
de una regla de comparación. La página marca el widget como atrasado, igual que con un dataset. Si faltan copias, lo
dice con un texto propio. La ruta que recibe la pregunta lo entrega en `saved`, al lado de la respuesta del motor, que no
cambia.

**7. La pestaña «Guardado» lo dice donde se elige.** Guardar un dataset no asegura que un modelo lo lea siempre de su
copia: si lo junta con otro que no tiene, puede leer los dos de la fuente. La opción «Si no hay una copia que valga»
decide también ese caso, y la pantalla lo cuenta en el modo y en la opción.

## Dónde vive

- `packages/query/src/model/engine-context.ts` elige el lugar; `engine.ts` vuelve a empezar.
- `apps/web/src/server/model-query.ts` arma los lugares de cada dataset y repite la pregunta.
- `apps/web/src/server/query-run.ts` (`runOnCopies`) corre la sentencia. El motor sigue ejecutando en un
  solo lugar (`execute`): ahí se dice quién aplica la política, el motor o la misma sentencia.
- El contrato del modelo no cambia, ni el de la respuesta. No hay migración.

## Supuestos, y qué pasa si fallan

- **Las copias de un espacio están en el mismo almacén y un rol las lee todas** (ADR 0269). Si alguna no está, la
  sentencia falla entera y se aplica el punto 4.
- **El almacén calcula igual que la fuente.** Está probado con Postgres de los dos lados. Con otra fuente, la copia trae
  los valores que entregó su conector y la cuenta se hace siempre en el almacén: el resultado puede diferir en los
  casos que el ADR 0269 ya acepta.

## Límites que se aceptan

- **Las copias de una pregunta pueden ser de horas distintas.** Cada dataset se refresca aparte. Refrescarlos juntos y en
  orden es de la tarea 4 de F4.
- **Una pregunta que se repite deja en el historial las sentencias de las dos vueltas:** las dos se ejecutaron.
- **Un dataset con parámetros no se puede guardar** (ADR 0269), así que un modelo que los usa sigue en la fuente.

## Lo que sigue

- Que el modelo elija solo una tabla de resumen, el resto de la tarea 7, va después de la tarea 4 de F4.
- Los datasets encadenados de esa tarea quedan fuera de los modelos hasta que se ajuste cómo se leen los que no tienen
  conexión.

## Alternativas

- **Leer cada tabla donde esté y juntar en la app.** Trae filas sueltas a la app, que el ADR 0225 prohíbe.
- **Copiar al momento lo que falte.** Una pregunta de una página pasaría a leer una tabla entera de la fuente sin que
  nadie lo pidiera.
- **Que cada sentencia elija su lugar.** Una respuesta podría sumar ventas de hoy y presupuestos de ayer sin decirlo.
- **Fallar si a una tabla en modo guardado le falta la copia.** Guardar un dataset rompería modelos que ya respondían, y
  ya hay un ajuste para quien quiera eso.
