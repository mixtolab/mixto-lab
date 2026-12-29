# 0284. El editor de fórmulas

Fecha: 2026-12-28. Estado: propuesta, sin revisar. Tarea 27 de F3. Es la pantalla para escribir el lenguaje del
[ADR 0228](0228-contrato-del-lenguaje-de-formulas.md) en una métrica de un modelo de datos y en un campo calculado de un
widget ([ADR 0274](0274-formulas-en-un-widget.md)).

## Contexto

Hasta ahora una fórmula se escribía en un cuadro de texto, sin ayuda: el error llegaba al guardar, como «cerca del
carácter 14», y la lista para agregar columnas las pegaba al final del texto. Un widget no tenía dónde escribirla: había
que tocar el documento de la página a mano. La tarea pide que una persona escriba una medida sin leer un manual.

## Decisión

1. **Un solo editor** (`components/formula-editor`) para todos los lugares. Lo que cambia entre uno y otro se le pasa:
   lo que se puede nombrar, cómo se lee un nombre suelto (modelo o dataset), qué revisión corre y qué funciones no van.
   La lógica que no dibuja nada está aparte (`lib/formula-editor/assist.ts`) y tiene sus pruebas.
2. **Mientras se escribe**:
   - Sugiere funciones y nombres donde está el cursor: dentro de un corchete, los nombres; tras una `@`, las variables;
     en una palabra, las funciones que empiezan así y los nombres que la contienen, sin mirar tildes ni mayúsculas.
     Una palabra va entera con sus tildes y eñes, y la sugerencia la reemplaza entera. Dentro de un texto entre
     comillas no sugiere nada.
   - Muestra la ayuda de la función en la que está el cursor: cómo se escribe, qué hace, en qué parte se está
     escribiendo y un ejemplo.
   - Marca el problema en su lugar, subrayado, y lo dice abajo con el texto donde está. Usa la misma revisión que al
     guardar: en un modelo, la del modelo entero con la métrica puesta (`checkDataModel` y `checkDataModelDatasets`);
     en un widget, que cada nombre exista y, cuando la fórmula ya está en el documento, lo que dice la revisión del
     servidor. El subrayado se calcula en la misma transacción del editor que cambia el texto, no después: si llegara en
     otra, la tecla siguiente podía caer antes de la anterior (con un nombre de una letra, `[m]` quedaba `[]m]`).
   - Lo que se agrega desde la lista va donde está el cursor, no al final.
3. **La ayuda de cada función es texto de la app**, en es y en, bajo `formulaEditor.fn`. Una prueba exige que cada
   función que se escribe con su nombre tenga la suya en los dos idiomas, y que cada ejemplo se lea como fórmula.
4. **Los campos calculados de un widget** se escriben en una pestaña nueva del editor de páginas, «Fórmulas». Lo aplicado
   cambia el documento como si se hubiera escrito en él y se guarda con el resto. `COMPARED` y `CHANGE` solo se ofrecen si
   el widget se compara con otro período (ADR 0283). Por ahora cubre la forma principal de cada widget, no las de
   `extra`.
   - Cada campo lleva su lugar en la lista `calculated` del documento, contando también lo que la pestaña no sabe
     leer (un calculado a medio escribir en el código). Aplicar cambia solo ese lugar, y solo si ahí sigue una fórmula
     con ese nombre; si no, no cambia nada.
   - El documento puede cambiar en el código con una fórmula abierta. Entonces se la vuelve a buscar: en su lugar si
     ahí sigue su nombre, o la única con ese nombre. Si no se encuentra (se borró, se repite o ya no es una fórmula),
     lo escrito queda a la vista, pero no se aplica, y la pestaña lo dice.
5. **Lo guardado no se convierte** (el equipo lo aprobó el 28-dic-2026; deja sin efecto lo que el ADR 0228 decía de convertirlo). Razón, participación y acumulado se muestran con la
   fórmula que equivale (`[a] / [b]`, `[a] / TOTAL([a])`, `RUNNING([a])`) y siguen guardados como estaban. Los dos ADR
   aprobados dicen cosas distintas: el 0228 dice que pasan solos a fórmula en esta tarea; el 0274, más nuevo, que siguen
   valiendo porque cambiarlos tocaría páginas que nadie pidió cambiar. Este sigue al 0274, que no cambia nada que después
   cueste deshacer.
6. **La regla de formato y el tipo Fórmula del panel** quedan fuera: dependen del panel y del formato condicional, que
   todavía no existen, y usarán este mismo editor. El equipo aprobó el 28-dic-2026 moverlas a las tareas 5 y 6 de F3; el plan
   lo dice desde otro cambio, con el total de tareas igual.
7. **Escape con las sugerencias abiertas solo las cierra.** El diálogo que contiene al editor (el de la métrica) escucha
   Escape antes que el editor y se cerraba con lo escrito. El editor atiende ese Escape primero, solo si las
   sugerencias están abiertas y el foco es suyo; si no, Escape cierra el diálogo como siempre. Lo prueba el recorrido
   `e2e/editor-de-formulas.spec.ts`, que cae sin este arreglo.

8. **Se ve como un campo del sistema de diseño (ADR 0222 y 0240).** Bajo el editor, una sola línea: el problema o
   la ayuda. Que la fórmula se entiende y cómo se maneja con el teclado van para el lector de pantalla. En la pestaña
   «Fórmulas», los campos son filas separadas por una línea, como la lista de versiones.

## Lo que se supone y qué pasa si falla

- En un widget, la revisión del servidor llega medio segundo después de aplicar. Mientras tanto se ve «Revisando» y solo
  lo que se sabe sin preguntar (los nombres). Si lo escrito cambia, lo que dijo el servidor deja de mostrarse, porque era
  de otro texto. Nunca se guarda nada que la revisión de guardar no deje pasar.
- Un problema de la revisión del servidor que no trae lugar dentro de la fórmula se marca sobre la fórmula entera.

## Alternativas descartadas

- **Un editor por lugar.** Las reglas de nombres son distintas en un modelo y en un widget, pero la ayuda, las sugerencias
  y el lugar del error son lo mismo: repetirlos haría que se separen.
- **Escribir la ayuda en el catálogo de `core`.** El texto visible va por las claves de idioma, no en el código.
