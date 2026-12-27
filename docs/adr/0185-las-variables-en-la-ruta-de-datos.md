# 0185. Las variables en la ruta de datos en lote

Fecha: 2026-11-27. Estado: aceptada, revisada. Tarea 8 de F2, tercera ronda, después
de que la tarea 10 (ADR 0178) entró a main. Lo marcado como propuesta no lo pedía el plan.

## Contexto

Hasta la tarea 10, la ruta de datos (ADR 0183) rechazaba `variables` no vacías
(`variables_not_supported`) y daba forma con los valores por defecto. La tarea 10 hizo que el visor
mande el valor de cada variable con que dibuja (los de la dirección web o la preferencia, con la
forma del `default` del documento), y que la puerta (`openPageData`) los revise con el mismo esquema
del documento (`variableValuesFrom`): lo que no calza vale su valor por defecto, en silencio. Eso
está bien para abrir una dirección (la página se abre igual y lo dice), pero no para la ruta: si
alguien pide con una variable que la página no tiene o con un valor que no calza, entregarle los
datos de la vista por defecto sin decirlo es responder otra cosa de lo que pidió.

## Qué se decidió

1. **La ruta pasa las variables a la puerta y pide la revisión estricta** (`DataAsk.strict`,
   `variablesMisfit` en `page-viewer.ts`). Una variable que la versión publicada no declara se
   rechaza con `validation_failed` y `unknown_variable`; un valor que no calza, con
   `invalid_variable_value`; las dos con `name`, la primera en orden alfabético (la misma forma que
   ya usa la preferencia, `page-preference.ts`). Si `variables` no es un objeto, `invalid_variables`.
   Una variable que falta vale su valor por defecto, como en la tarea 10. El rechazo sale antes de la
   primera parte: nada llega a la fuente.
2. **La revisión es la de la tarea 10, no otra.** `variablesMisfit` llama a `parseVariableValue`
   con las reglas que nombra la página, la misma función que usa `variableValuesFrom`: el tipo, los
   candidatos de una variable `field`, las reglas de comparación que la página nombra (lo de afuera
   no suma reglas ni sus calendarios, ADR 0162). Lo que la puerta entrega (`page.variables`) sigue
   saliendo de `variableValuesFrom`: con la revisión estricta en verde, los dos dan lo mismo.
3. **Por qué una opción de la puerta y no cambiar la puerta.** `openPageData` permisiva es lo que fijó
   la tarea 10 con sus pruebas (`page-viewer-variables.test.ts`), y abrir la página sigue siéndolo.
   La única que pide la revisión estricta es la ruta. Lo que manda el visor ya salió revisado de
   esta misma página, así que con el visor la revisión estricta no rechaza nada: un rechazo es un
   pedido armado a mano o de una versión vieja, y esa ya la corta el `409` de versión.
4. **Los datos salen con los valores de la vista** (`resolveVariables` en `page-data.ts`): los de
   `page.variables`, con las fechas relativas resueltas una vez con el día de hoy del espacio. La
   junta sigue siendo por dataset y valores ya resueltos de los parámetros (ADR 0183, punto 1): dos
   widgets cuyo parámetro sale de variables con valores distintos son dos consultas; con el mismo
   valor, una.

5. **Topes en la petición, y ningún rechazo la repite entera** (revisión, K10). El esquema de la
   ruta (`pageDataRequestSchema`, en `page-data.ts`) limita el nombre de una variable a 64
   caracteres (`VARIABLE_NAME_MAX`, el recorte que usa el motor para los nombres de parámetro; uno
   declarado tiene a lo más 40), el valor a 32.768 caracteres de JSON y 3 niveles de anidación
   (`VARIABLE_VALUE_MAX_CHARS` y `VARIABLE_VALUE_MAX_DEPTH`: lo más grande que una página puede
   declarar es una lista de 100 textos de 200, unos 20.400) y la cantidad a `PAGE_MAX_VARIABLES`
   (50). El valor se mide recorriéndolo con esos topes, sin `JSON.stringify`. Antes, dentro del tope
   del cuerpo (1 MB), un nombre de 900.000 caracteres volvía entero en el `400`. Como el error de
   un esquema lleva en su ruta la clave que mandó quien pide, `zodProblems` (`api.ts`, de todas las
   rutas) repite a lo más 64 caracteres de cada parte de la ruta y a lo más 20 problemas, y la
   puerta estricta, a lo más 64 del nombre que no conoce.

## Lo que no cambia

El permiso: quien solo ve corre los datasets que declara la versión publicada (ADR 0183, punto 3) y
con su acceso por fila y columna. Una variable no le abre otro dataset ni le ensancha el acceso: un
parámetro que la página fija no es una variable y no se puede nombrar; uno que sale de una variable
recibe solo valores de su tipo, y el filtro por fila de la persona se aplica igual.

## Cómo se prueba

`apps/web/src/server/page-data.test.ts`, «las variables de la vista»: los datos salen con el valor
de la vista; dos widgets con variables de valores distintos no comparten consulta y con el mismo
valor sí (cuenta en la fuente); una variable que la página no declara y un valor que no calza se
rechazan diciendo cuál, sin ir a la fuente; quien solo ve no puede nombrar un parámetro fijo, un
campo fuera de los candidatos ni una regla que la página no nombra; y pidiendo otra región no
recibe filas fuera de su acceso. Con el código de antes las cinco dan rojo.

## Para las tareas que siguen

- **Tarea 17 (controles de variables):** lo que el control deja elegir tiene que salir de la misma
  revisión (`parseVariableValue`); si el visor llegara a mandar un valor que no calza, la ruta lo
  rechaza y el widget queda en error con «Intentar de nuevo».
- **Propuesta:** decir en la respuesta todos los nombres que no calzan, no solo el primero, si un
  día una pantalla los quiere mostrar juntos.

## Cambios de la revisión

Revisión corta del 27-nov-2026 (Opus, esfuerzo alto), sobre la tercera ronda.

- **Un pedido de una versión vieja recibía el rechazo de la variable en vez del `409`.** El punto 3
  decía que un pedido de una versión vieja «ya lo corta el `409` de versión», pero la revisión
  estricta corría dentro de la lectura de la página, antes de comparar la versión. Si Ana publicaba
  una versión sin la variable (o con otro tipo, u otras reglas) mientras Beto miraba la página, el
  visor de Beto pedía con la versión vieja y sus variables y recibía `400` con `unknown_variable`:
  el widget quedaba en error con «Intentar de nuevo», que fallaba igual cada vez, en vez de decir
  que la página cambió. Ahora la revisión devuelve el error (`variablesMisfit`, antes
  `assertVariablesFit`) y `openPageData` lo lanza después del `409`. Prueba:
  `page-data.test.ts`, «si la página se republicó sin la variable…», en rojo con el código de antes
  (`validation_failed` / `unknown_variable` en vez de `conflict` / `stale_page_version`).
