# 0218. Un texto nunca es la clave de un objeto común en la librería de gráficos

Fecha: 2026-11-30. Estado: aceptada, revisada. Arreglo (seguridad). Amplía el ADR 0142 («La capa de
gráficos») y el 0076 («Override vigilado en el workspace»).

## Qué pasaba

La librería de gráficos (`echarts` 6.1.0 y su motor de dibujo `zrender` 6.1.0) guarda cosas en
objetos comunes (`{}`) con un texto de la persona o de los datos como clave. Un texto que se llama
como una clave de `Object.prototype` hace daño. Medido en Node con la librería sola, con cada una de
las 12 claves propias de `Object.prototype` en 24 lugares de texto (288 casos, un proceso por caso),
y en Chromium con la sonda de la revisión:

- **El ancho de cada texto dibujado** se guarda en `zrender/lib/core/LRU.js` (`_map = {}`), con el
  texto como clave. Con `__proto__`, la entrada es `Object.prototype` y le escribe `prev` y `next`:
  desde ahí todo objeto de la pestaña los hereda. Con `constructor` o `toString`, se los escribe a la
  función. Pasa con todo texto que se dibuja: nombre de serie, de eje, de dato, de nodo, una
  categoría que viene en los datos, la etiqueta de una marca. 194 de los 264 primeros casos
  contaminaban.
- **El color por nombre** (`echarts/lib/model/mixin/palette.js`) llama `.hasOwnProperty` sobre su
  diccionario: un nombre `hasOwnProperty` lo pisa y el dibujo cae con `TypeError`.
- **Las pilas de barras** (`echarts/lib/layout/barGrid.js`): `stack: "constructor"` toma la función
  `Object` por una pila ya vista. Faltaban 6 de 18 piezas, sin error.
- **El ayudante `hasOwn` del motor** llamaba `own.hasOwnProperty(...)`, y `clone`, `merge` y
  `extend` también: un nombre `hasOwnProperty` en `legend.selected` hacía caer el dibujo.
- **Lo que solo vieron las pruebas de la capa**, ya con lo anterior arreglado: un valor de una caja
  llamado `__proto__` rompía el dibujo y uno llamado `toString` quedaba fuera de la escala, porque
  las dimensiones y su rango se guardan por nombre en objetos comunes.
- **Dos series con el mismo nombre** salían del mismo color, porque la librería reparte la paleta
  por nombre. La leyenda de la capa pinta por lugar y decía otra cosa.

## Lo que se pensó

- **Rechazar esos textos en un esquema.** Es un parche: los datos de una fuente no pasan por ningún
  esquema, y la lista de claves depende del navegador.
- **Que la capa le pase a la librería identificadores propios** y ponga el texto solo donde se
  dibuja. No cierra lo principal: la librería tiene que recibir el texto para dibujarlo, y es al
  medirlo donde contamina. Para nombres de serie y de datos además habría que reescribir el aviso,
  la leyenda, las etiquetas y el resumen para lector de pantalla, envolviendo más piezas internas.
  Para las pilas sí sería posible, pero con el parche no hace falta: medido, ninguna pila falla.
- **Parchear la librería donde está la causa.** Es lo que se hace.

## Decisión

1. **La librería va parcheada** con `pnpm patch` (`patches/echarts@6.1.0.patch`,
   `patches/zrender@6.1.0.patch`, en `patchedDependencies` de `pnpm-workspace.yaml`). Una regla
   mecánica y los cambios a mano que pidieron las pruebas:
   - **La regla:** toda llamada `x.hasOwnProperty(k)` de las dos librerías pasa a
     `Object.prototype.hasOwnProperty.call(x, k)`, en todo lo que se puede cargar con `import`
     (`lib/`, `i18n/`, `extension/` y `ssr/client/lib/` de `echarts`, `lib/` de `zrender`). Son 86
     llamadas (una en un comentario); da igual si hoy la clave es fija o un texto: así ningún objeto
     puede pisar el método. No se tocan `dist/` (los paquetes armados) ni `src/` de `zrender` (el
     código fuente en TypeScript): nada los carga. Una prueba revisa que no quede ninguna.
   - **A mano, donde la clave es un texto:** el diccionario del `LRU` y el color por nombre pasan a
     `Map`; las pilas y columnas de `barGrid.js`, las dimensiones de una serie (`SeriesData.js`), su
     cuenta de nombres repetidos y las dimensiones de un eje (`axisHelper.js`) pasan a
     `Object.create(null)`; el rango aproximado de una dimensión, la selección de datos
     (`Series.js`), la de la leyenda (`LegendModel.js`: elegir, soltar, alternar, todas e invertir)
     y el aviso de que la leyenda cambió (`legendAction.js`) leen solo lo propio y escriben con
     `defineProperty`. La leyenda escribe en el objeto que trae la opción, que puede ser común: por
     eso se escribe con `defineProperty` y no se cambia el objeto por uno sin prototipo, que un
     `clone` o un `merge` del motor volverían a dejar común. En el motor, `clone`, `merge` y `extend` dejan `__proto__` como una clave
     propia en vez de saltarla (antes una serie `__proto__` apagada en la leyenda se dibujaba), y
     `merge` mezcla solo en lo propio del destino (no baja a un valor heredado como `constructor`).
   - En total, 71 archivos y unas 140 líneas cambiadas, más los comentarios.
   - Los archivos de `patches/` van sin conversión de fin de línea (`-text` en `.gitattributes`):
     se aplican byte a byte sobre el paquete, y un archivo del paquete (`i18n/langSV-obj.js`) trae
     retornos de carro.
   - La imagen del servidor copia `patches/` antes de `pnpm fetch`, que los lee
     (`deploy/server/Dockerfile`); la prueba del Dockerfile lo exige para cada parche declarado.
   - Se parchean los archivos de `lib/`, que son los que cargan la app y las pruebas (las entradas
     `echarts/core`, `echarts/charts` y `zrender` con `import`). Los paquetes armados de `dist/` no.
2. **Cada serie toma su color por su lugar** (`colorSeriesByPlace`, `series-colors.ts`), antes del
   reparto de la librería. La proyección de una línea ya no lo logra por llamarse igual: declara que
   continúa (`projected`) y la capa le da el color de la serie de antes con su mismo nombre. El
   color de cada dato (una porción, un rectángulo) sigue por nombre.
   - Toma todas las series, también las que la leyenda apaga desde el primer dibujo: la librería
     pide el color de todas. Una apagada que pidiera por su nombre se mezclaría con las claves de
     lugar o con otra del mismo nombre, y una serie que se ve cambiaría de color al prenderla.
   - **Cambia el color de lo que ya está guardado:** un gráfico declarativo guardado con dos
     series del mismo nombre, sin `projected`, las mostraba del mismo color y ahora las muestra de
     colores distintos, cada una con el de su lugar. No es un cambio de esquema: el documento no
     cambia, cambia cómo se dibuja. Para que una serie siga a otra con su color está `projected`.
     Los widgets no cambian: su proyección ya va marcada (`widgets-kit/src/series.ts`).
3. **Las pruebas recorren todo lugar de texto** de cada gráfico de muestra de la capa (los 11 tipos
   de serie y sus declaraciones: marcas, cuadrantes, proyección, cascada, partes), con cada clave de
   `Object.prototype`, como valor y como clave: `hostile-text.test.ts` en Node (dibujo vectorial) y
   `hostile-text-browser.test.ts` en Chromium (lienzo, con la capa empaquetada como la carga la
   app). Miran que no caiga, que no toque ningún objeto global, que no falten piezas, que se vea el
   texto y que el dibujo siguiente salga igual. Las dos caen sin el parche.
   - Cada caso se dibuja además como redibujo (`handle.setOption` sobre el gráfico abierto con
     textos comunes), y con cada clave se elige y se suelta un dato por su nombre y se apaga y se
     prende una serie en la leyenda por su nombre (también todas e invertir). Esas caen sin el
     parche de `Series.js`, de `legendAction.js` y de `LegendModel.js`.
4. **`check:supply` revisa los parches** (`scripts/check-supply.mjs`): cada entrada de
   `patchedDependencies` es de una versión exacta y su archivo está en `patches/`. Antes el campo
   no estaba revisado y el control lo rechazaba, como a todo campo que no conoce.
   - pnpm 10 lee esa configuración de dos sitios: `pnpm-workspace.yaml` y el campo `pnpm` del
     `package.json` raíz. El control aplica a los dos las mismas reglas, y un campo que no conoce
     falla en los dos.
   - Rechaza `allowUnusedPatches`, `ignorePatchFailures` y `allowNonAppliedPatches` (el nombre
     viejo): con ellos la instalación termina con un aviso y la librería queda sin parche (medido en
     la revisión). En `.npmrc` pnpm 10.28 no los lee: medido, la instalación falla igual.
5. **La prueba del navegador corre en `pnpm test`**: empaqueta con `esbuild` y abre Chromium con
   `playwright-core`, las dos ya en el lockfile, ahora como dependencias de desarrollo de
   `packages/charts`. Abrir el navegador es el trabajo que la prueba necesita (ADR 0207).
6. **Se les avisa a los autores de la librería** con el informe y la regla. Cuando una versión nueva
   traiga el arreglo, el parche se quita; mientras, `pnpm install` falla si la versión cambia y el
   parche no aplica, que es lo que se quiere.

## Lo que queda

- Los widgets llegan a la librería solo por la capa (ADR 0142, regla 7 de `check-deps.mjs`), así
  que el parche los cubre a todos. Sus propias cuentas por categoría ya usan `Map`.
- **No es una auditoría completa de la librería.** Un barrido del código encuentra unos 160 lugares
  donde un objeto común recibe una clave que no es fija. Se
  revisaron los de los módulos que la capa registra; la mayoría usa claves internas (ids, índices,
  tipos). Se arreglaron los que las pruebas muestran y los que se ven con un texto como clave. Lo
  que cubre de verdad es la prueba: cada texto de cada gráfico de muestra. Un lugar de texto que
  ninguna muestra usa no queda probado.
- Los módulos que la capa no registra (mapas, grafos, líneas de tiempo, el `dist/`) no se miraron.
  Si se registra uno, entra con su muestra en `fixtures.ts` y queda en `hostile-text.ts` solo.

## Cambios de la revisión (26-dic-2026)

- **Una banda o una anotación sobre una categoría de los datos quedaba corrida.** La librería mira si
  la coordenada de una marca es un cálculo (`min`, `max`, `average`, `median`) buscándola en un
  objeto común (`markerTypeCalculator`, `lib/component/marker/markerHelper.js`). Una categoría
  `constructor` o `toString` daba con lo heredado, se tomaba por un cálculo y la marca iba a otra
  categoría, sin error. Llega desde los widgets de series: sus bandas por período y sus anotaciones
  usan la categoría que trae el dato. El diccionario pasa a no tener prototipo.
- **La prueba miraba cuántas piezas hay, no dónde quedan**, y por eso no lo vio aunque la muestra
  `marks` ya tenía el caso. Ahora compara además el lugar y el estilo de cada pieza con los del
  control (`placesOf`), en el primer dibujo y al redibujar.
- **Cómo se buscó lo que faltaba.** Se instrumentó la librería ya parcheada para anotar cada lectura
  o escritura de un objeto común cuya clave contiene un texto de la opción, con las muestras, las
  variantes y 20 opciones más, por el dibujo, el cursor, el aviso, la selección, la leyenda, el
  redibujo, el cambio de tema y el de medida. Fuera de este caso, toda clave que llega lleva un
  prefijo, va unida a otro texto o se lee como propia. Y con textos comunes, 26 321 dibujos y avisos salen iguales con y
  sin el cambio.
- **Queda abierto, menor:** una categoría que se llama `min` o `max` todavía corre la banda o la
  anotación. Ahí la clave es de la librería y no de `Object.prototype`: es una palabra que ella
  reserva para una coordenada. Se cierra en la capa, dándole el lugar de la categoría y no su texto.
