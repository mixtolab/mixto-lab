# 0221. Archivos JSON como fuente

Fecha: 2026-12-26. Estado: aceptada, revisada. F1b tarea 1 (N3). No cambia el
contrato del conector. Lo marcado como propuesta no estaba pedido.

## Qué pide la tarea

"Archivos JSON: subidos o leídos desde un enlace, un almacén de objetos o una carpeta en la nube,
con el lector de archivos que ya existe". Terminada cuando el mismo archivo da la misma tabla subido
o leído desde fuera, los objetos anidados se aplanan con una regla escrita y un archivo inválido
falla diciendo dónde.

## Decisión

**No es un conector nuevo.** JSON es un formato más de `@mixto/source-kit/file-reader`, y lo ganan a
la vez el conector de archivos y el de archivo remoto. Las extensiones son `json` (un documento) y
`jsonl` y `ndjson` (JSON Lines). El archivo remoto suma `json` y `jsonl` a sus formatos.

### Qué formas se leen

| Forma                            | Ejemplo                       | Cómo                                |
| -------------------------------- | ----------------------------- | ----------------------------------- |
| Una lista de objetos             | `[{…}, {…}]`                  | Directo                             |
| La lista dentro de un objeto     | `{"datos": {"filas": [{…}]}}` | Opción `recordsPath`: `datos.filas` |
| Un objeto por línea (JSON Lines) | `{…}` salto `{…}`             | Archivo `.jsonl` o `.ndjson`        |

`recordsPath` se escribe como la del conector de API: claves separadas por puntos, y un número para
una posición dentro de una lista. Sin ella, un archivo que es un objeto falla y el error nombra las
propiedades que sí tienen una lista. No se adivina cuál usar.

**No se leen:** filas que son listas (`[[1,"a"],[2,"b"]]`), filas que son valores sueltos, un objeto
cuyas propiedades son las filas (`{"a1": {…}, "a2": {…}}`), datos por columnas
(`{"id": [1,2]}`), comentarios, comas sobrantes, `NaN` ni `Infinity`, una clave con un punto dentro
de `recordsPath`, ni las filas repartidas en varias listas del mismo archivo.

### Cómo se aplana

Las reglas siguen a las del conector de API (ADR 0036):

- Las columnas salen de **todas** las filas, en el orden en que aparecen.
- Un objeto anidado se abre en columnas `padre.hijo` hasta `flattenDepth` niveles (3 si no se dice).
- Una lista queda entera en una columna JSON: una fila del archivo es una fila de la tabla.
- Un campo que en unas filas es un objeto y en otras viene nulo o vacío no suma una columna aparte.
  Si en unas es un objeto y en otras un valor, quedan `a` y `a.x`.
- Dos caminos con el mismo nombre (`"a.b"` y `a` → `b`) quedan como `a.b` y `a.b_2`, como dos
  encabezados repetidos de un CSV. Una clave repetida dentro de un objeto es un error: `JSON.parse`
  se queda con la última y pierde la otra en silencio.

### Tipos

Se respeta lo que el JSON dice: número, booleano y texto. Un texto que parece número o booleano
(`"007"`, `"10"`, `"true"`) sigue siendo texto. **Propuesta:** dos clases de texto se toman por lo
que son, porque JSON no tiene cómo decirlas: las fechas, fechas y horas y horas (igual que en un
CSV), y los decimales entre comillas (una columna cuyos textos son todos números con la marca
decimal elegida en la conexión, como `"125.90"` con punto o `"125,90"` con coma, es decimal). No se
supone moneda, país ni idioma, y ningún nombre de propiedad cambia cómo se lee su valor. Así salen los importes de muchos exportadores, también el generador de datos
de referencia. La persona cambia cualquier tipo en la vista previa.

Ningún número se redondea: un entero o un decimal largo llega con todas sus cifras. El tipo JSON
guarda números de coma flotante, así que una lista con un número que no cabe exacto queda como
texto, y pedirla como JSON es un error.

### El lector es propio

`JSON.parse` necesita el archivo entero en memoria, pierde cifras y no siempre dice dónde está la
falla (y su mensaje repite un trozo del archivo). `json.ts` lee a medida que llega, guarda solo la
fila en curso, revisa el documento completo (también lo que no son filas) y falla con línea y
columna sin repetir valores. No suma dependencias. Topes: los de una fila y un valor de un CSV, 1000
columnas y 100 niveles de anidado.

Se recorre el archivo dos veces siempre, también con los tipos ya elegidos, porque las columnas
salen de todas las filas. En un archivo remoto, las dos descargas tienen que dar los mismos bytes
(como en un CSV sin tipos elegidos).

### La vista previa dice dónde

La vista previa de un archivo subido devolvía solo la clase del error. Ahora manda también lo que
dijo el conector (línea y columna, o fila y columna), como ya lo hacía la carga. Vale para CSV y
Excel.

## Versiones de lo guardado

Las opciones de un recurso suman `recordsPath` y `flattenDepth`: la versión de lo guardado pasa a 3
en el conector de archivos y a 2 en el de archivo remoto. Lo anterior vale tal cual, con su prueba.

## Cambios de la revisión

1. **Un número con muchos ceros trababa el proceso entero.** Comprobar si cabe exacto usaba
   `/0+$/`, que tarda el cuadrado del largo: con 200 000 ceros, 15 s sin atender a nadie; con un
   valor al tope, minutos. Ahora los ceros se quitan contando.
2. **La memoria no quedaba acotada.** El tope de una fila era de texto, y un `{}` son tres
   caracteres en el archivo y unos 400 bytes leído: una fila de 8 MB pasaba de 1 GB. Se suma un
   tope de 200 000 valores por fila, contando los de adentro de sus objetos y listas, y para armar
   lotes una fila pesa lo mayor entre su texto y sus valores. Una fila que pase el tope falla
   diciendo dónde. Ese tope es nuevo: una lista de más de 200 000 valores muy cortos que antes
   habría cabido en una celda ya no se lee.
3. **La vista previa mandaba las columnas JSON enteras** al navegador (hasta 20 filas de megas).
   Ahora un objeto o una lista largos viajan como su texto recortado, igual que un texto. Vale
   también para la vista previa de un recurso de cualquier conector.
4. **Un JSON leído de afuera no decía dónde fallaba.** La vista previa de un recurso mostraba solo
   la clase del error, y sin vista previa no se puede cargar. Ahora manda lo que dijo el conector,
   como la de un archivo subido y como la carga (vale para cualquier conector; los secretos los
   quita la bóveda).
