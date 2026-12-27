# 0224. La marca decimal y el orden de las fechas de un archivo no se suponen

Fecha: 2026-12-26. Estado: aceptada. Sigue a la regla de no fijar en el código cómo se escriben
los datos (ADR 0229).

## Contexto

Un archivo de texto o un JSON se leía con punto decimal (o coma, si se elegía), sin separador de
miles y con fechas solo `AAAA-MM-DD`. Un archivo con `1.234.567` o `26/12/2026` quedaba como texto.
El archivo trae casi siempre lo necesario para saber cómo está escrito.

## Decisión

- La marca decimal suma **Automático**, que pasa a ser el valor por defecto. Con punto o coma
  elegidos, la otra marca separa miles (grupos de tres exactos, sin cero adelante).
- Opción nueva **Orden de las fechas**: automático (por defecto), día-mes-año o mes-día-año. Se leen
  `31/12/2026` con `/`, `-` o `.`, año de cuatro cifras, con hora opcional. `AAAA-MM-DD` se lee
  siempre. Un año de dos cifras sigue siendo texto.
- En automático la evidencia sale de los valores: primero los de la columna (`12,5` solo puede ser
  coma; `26/12/2026` solo puede ser día primero) y, si ella no alcanza, los de las otras columnas
  del mismo archivo, porque un archivo escribe todo igual.
- Para las otras columnas, una marca cuenta solo si la columna la muestra haciendo de decimal
  (`12,5`, `1.101,5`). Una que solo agrupa de a tres (`1.101.001`, `192.168.100.200`: una cuenta o
  una dirección) se lee como número, pero no dice cómo escriben las demás: por una de esas, una tasa
  `1.125` se leía mil ciento veinticinco sin avisar.
- **Si nada lo dice, o el archivo se contradice, la columna queda como texto.** No se usa el país
  del espacio ni el idioma de quien sube: un archivo puede venir de cualquier parte. Si alguien
  elige un tipo numérico o de fecha para esa columna, la carga falla y dice qué elegir.
- Excel y la hoja de cálculo en línea entregan sus números con punto y sin miles, y así se leen.
  Los números de JSON sin comillas, también.
- Lo guardado con una marca elegida la conserva. Los conectores de archivos (versión 4) y de archivo
  remoto (versión 3) suben su versión de lo guardado; no hay nada que convertir.

## Qué cuesta

Con la marca o el orden en automático, leer un archivo con los tipos ya elegidos vuelve a ser de dos
pasadas cuando hay columnas de números o de fechas: hay que ver los valores antes de entregar la
primera fila. Con un archivo remoto son dos descargas. Elegir la marca y el orden lo deja en una.

## Lo que se supone

- **Un archivo escribe todos sus números y fechas de la misma forma.** Si no, una columna ambigua
  se lee como la otra. Se ve en la vista previa antes de cargar, y se arregla eligiendo la marca.
- **Un código escrito como grupos de tres (`1.234.567`) se lee como número**, igual que ya pasa con
  `1234567`. El valor no se pierde en el archivo: se elige el tipo texto en esa columna.
- Con punto elegido, `1,234` ahora es el número 1234; antes quedaba como texto. Una columna que ya
  estaba cargada como texto sigue así, porque su tipo quedó elegido.
