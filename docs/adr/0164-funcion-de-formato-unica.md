# 0164. La función de formato única

Fecha: 2026-11-26. Estado: en main, sin revisar. Tarea 11 de F2. Lo marcado como propuesta
no lo pedía el plan.

## Contexto

El porqué de F2 («Formato y tema») pide una sola función de formato para todo el producto: número,
moneda, porcentaje, forma compacta, decimales, fechas y duraciones. La forma sale de los ajustes
de columna del dataset (ADR 0038) y el widget puede cambiarla. Antes de esta tarea había
formato repartido: `formatBytes` en la subida de archivos, `sizeOf` y `format.number` en el aviso
de estimación, el formateador de next-intl en 15 archivos de la app y textos como `{ms} ms` o
`{percent} %` en los mensajes. Lo que la regla del punto 8 marca en el main del que partió la
tarea (`936a0a03`), sin contar sus excepciones: 33 usos en 16 archivos, 15 de ellos con el
formateador de next-intl. La tarea 25 entró en paralelo y sumó un archivo y 3 usos
(`ui-catalog.tsx`): la regla los marcó al juntar main y también pasaron. Las cifras salen de pasar
`formatUses` de la regla por `git show <commit>:<archivo>` sobre cada archivo de producto (el
guion está en el PR).

## Qué se decidió

**1. Vive en `@mixto/core`** (`packages/core/src/format.ts`). Es el único paquete que ya declaran
la app, los widgets y la capa de gráficos, así que ninguno suma una dependencia y
`pnpm-lock.yaml` no cambia. `core` ya lo cargan componentes del navegador. Un paquete nuevo
(`format`) habría sido más ordenado, pero cambiaba el lock, que en paralelo era de la tarea 25. El
módulo no importa nada de `node:`, y la regla del punto 8 lo comprueba.

**2. Cómo se usa.** `createFormatter({ locale, timeZone?, currency? })` fija el entorno;
`.of(formato)` prepara los objetos de `Intl` y devuelve la función que escribe cada valor. No hay
caché global. Cada función preparada guarda a lo más 101 formatos de número (uno por cantidad de
decimales, de 0 a 100) y uno científico: el tope sale de la forma, no hace falta otro. Un idioma que
`Intl` no conoce, una zona que no existe, una moneda que no son tres mayúsculas o decimales fuera
de 0 a 10 son un `RangeError` al armarlo. El idioma se revisa a propósito: `Intl` cambia uno
desconocido por el de la máquina, sin avisar, y la del servidor no es la del navegador.

**3. El resultado es texto o razón.** `{ ok: true, text }` o `{ ok: false, reason }`, con
`missing`, `not_a_number`, `infinite`, `invalid`, `out_of_range`, `too_large`, `no_currency` y
`no_time_zone`. Nunca un texto vacío, «NaN» ni «∞». `core` no tiene catálogo de textos: los de cada
razón están en las claves `format.reasons` (es y en), y una prueba compara las dos listas. Sin zona
horaria en el entorno, un instante no se escribe con la de la máquina; sin moneda, un monto no
inventa una.

`createFormatter` rechaza una zona que el equipo no conoce. En la interfaz eso no tumba la pantalla:
`lib/format.ts` sigue sin zona y cada instante dice «sin zona horaria». **Supone** que la zona del
espacio, que valida el servidor, existe también en el navegador; si no (un navegador más viejo que
el servidor), se ve ese texto, nunca la hora de otra zona. Lo prueba `lib/format.test.ts`.

**4. Semánticas.**

- **Texto decimal exacto.** `integer` y `decimal` que llegan como texto pasan como texto a `Intl`,
  sin `Number()`, y no pierden cifras. Desde 310 cifras enteras `Intl` escribe «∞»: se corta antes,
  en 300, y se dice `too_large`. El contrato del conector deja llegar hasta mil.
- **Decimales vacíos** quieren decir «los que traiga» (ADR 0038), también en porcentaje: `1234.5600`
  conserva los cuatro. La **moneda** sin decimales fijos usa los de la moneda (0, 2 o 3), y la forma
  **compacta**, a lo más uno. `Intl` llega a 100 decimales: un valor menor que uno que necesita
  más se escribe en notación científica, porque redondeado diría cero; uno mayor se redondea.
- **Porcentaje:** el valor es una fracción (`0.25` es 25 %), como salen `share` y `ratio` del motor
  de forma (ADR 0160).
- **Cero negativo** y lo que redondea a cero van sin signo.
- **Variación** (`signed`, propuesta): lo que sube lleva «+» y el cero no lleva signo. Lo pedía la
  muestra de variaciones del catálogo (tarea 25) y lo van a pedir las comparaciones.
- **Fechas.** Una fecha sin hora y un `datetime` sin `Z` se escriben como vienen, sin zona. Con `Z`
  (o un `Date`) es un instante y se convierte a la zona del entorno (ADR del contrato, `values.ts`).
  A una fecha sin hora no se le inventa la medianoche. El calendario es siempre el gregoriano. Un
  instante que en su zona cae antes del año 1 es `out_of_range`: `Intl` lo escribiría como año 1.
  `24:00:00` se escribe como 24, no como medianoche. Las fracciones de segundo no se muestran.
  La aritmética de zonas la hace `Intl`; no se copió la de `packages/query/src/dates.ts`.
- **Duraciones** (propuesta: el plan no decía la unidad). La entrada dice su unidad
  (milisegundos, segundos, minutos, horas o días), se redondea al milisegundo y se escribe en días,
  horas, minutos, segundos y milisegundos, solo las partes que no son cero; un cero se dice en la
  unidad en que se contó («0 ms»). No se usa
  `Intl.DurationFormat`: Node 24 lo tiene (`node -p "typeof Intl.DurationFormat"`), pero no todos
  los navegadores que corre la app. Con `ar-EG`, «un día» es una palabra sin número y `Intl` se
  come el signo menos: la función lo antepone. Lo encontró su prueba.
- **Tamaños** (`bytes`, propuesta): de a 1024, hasta terabytes.
- **Hace cuánto** (`relative`): las unidades y el redondeo de next-intl, que es lo que había.

**5. Columna y widget.** `resolveFormat(columna, cambio)` parte del tipo, encima pone el ajuste de
la columna y encima el cambio del widget. Cada dato (forma, decimales, compacta, estilo de fecha,
unidad) se cambia por separado. Una forma que no sirve para el tipo, guardada o pedida, se deja de
lado y queda la de abajo; `formatKindFitsType` deja que quien valida lo avise. Texto, booleano,
JSON y binario no tienen forma (`null`). **No cambia ningún documento guardado:** compacta,
duración y tamaño entran solo por lo que cambia el widget, así que `dataset-definition` sigue en la
versión 2.

**6. Qué idioma, zona y moneda.** La función no los elige: los recibe.

- En la interfaz de administración (`lib/format.ts`), el **idioma es el de la pantalla** (el de la
  persona primero, ADR 0008): una frase en un idioma con la fecha en otro no se entiende.
- La **zona** es la del espacio. Antes, las pantallas del servidor de conexiones, datasets y
  miembros mostraban las horas en la zona del servidor (solo auditoría usaba la del espacio): **eso
  cambia con esta tarea**. En el navegador ya venía del espacio (`app/w/[slug]/layout.tsx`). Fuera
  de un espacio (la cuenta) solo hay «hace cuánto», que no depende de la zona.
- Los **datos de un dataset** en una página los formateará quien dibuje (tareas 8 y siguientes) con
  el idioma, la zona y la moneda **del espacio**, como dice el porqué. Todavía nadie los dibuja.

**7. Qué versión fija los textos.** Los textos esperados de `format.test.ts` están escritos a mano y
valen para **Node 24.22.3 (ICU 79.1, CLDR 49.0)**, la de la imagen (`deploy/server/Dockerfile`) y la
de la máquina de control
(`node -p "[process.version,process.versions.icu,process.versions.cldr]"`). `.nvmrc` dice solo `24`:
si una 24 posterior trae otros datos de idioma, la prueba da rojo y muestra el cambio. Se vio al
escribirlos: lo anotado de memoria (el apóstrofo tipográfico de `de-CH` y un espacio angosto antes
de «PM») no es lo que escribe esta versión.

**El navegador trae sus propios datos de idioma.** El mismo valor puede salir distinto en el
servidor y en el navegador (un espacio, un separador, una abreviatura). Medido el 2026-11-26 con un
guion suelto, que está en el PR (el módulo armado con esbuild y evaluado en Node y en el Chromium de Playwright, con
`es`, `en`, `de-CH`, `fr-FR`, `ar-EG` y `en-IN`): en Chromium 153.0.8010.12 contra Node 24.22.3, de
156 casos salen distintos 2, los de hora de `en-IN` («PM» en Node, «pm» en Chromium). En `es` y
`en`, los idiomas de la interfaz, ninguno. No se midió Safari ni Firefox. No cambia ningún dato; en
una pantalla que se pinta en los dos lados puede aparecer un aviso de hidratación y gana el texto
del navegador. Eso ya pasaba con next-intl. La función pide además `signDisplay: "negative"` y
texto decimal exacto (ECMA-402 de 2023): un navegador sin eso lanza `RangeError` al armar un
formato de número; no muestra cifras cambiadas.

**8. La regla.** `scripts/check-format.mjs`, que corre en `scripts/check-format.test.mjs` (con
`pnpm test` y la compuerta), mira `apps/web/src` y `packages/*/src` sin pruebas. Fuera de
`format.ts` no deja usar `Intl` (salvo `Collator`, `Locale`, `supportedValuesOf` y los tipos),
`toLocale…String`, `toDateString`, `toTimeString`, `toUTCString`, `toFixed`, `toPrecision`,
`useFormatter` ni `getFormatter`. Cada excepción dice archivo, uso y razón, y una sin uso da rojo.
Lee texto: no ve una excepción mal usada dentro de su propio archivo, ni un formato armado a mano
con `String()` o plantillas.

**Excepciones** (no escriben valores para personas): la aritmética de zonas de `query` (`dates.ts`,
`cache-expiry.ts`) y de la limpieza del historial; la validación de una zona; la zona del servidor
y la del navegador; los nombres de monedas e idiomas de las listas (`Intl.DisplayNames`); una
medida de CSS; y avisos de desarrollo. Los nombres de los días del formulario sí pasaron a la
función.

## Los gráficos

ECharts escribe por su cuenta los números y las fechas. Como `@mixto/charts` es su única puerta
(ADR 0142), la función se engancha ahí y no en cada widget.

**9. Qué recibe la capa.** `createChart` pide `values`: `format`, un `Formatter` de
`createFormatter`, y `reasonText`, el texto de cada razón. En la app los arma
`components/charts/chart-format.tsx` con el idioma, la zona y la moneda **del espacio**, que el
layout baja con la pantalla; las razones salen de `format.reasons` en el idioma de la pantalla. La
capa no tiene textos propios para esto. El objeto es el mismo mientras sus valores no cambien: una
pantalla que se pide de nuevo no arma el gráfico otra vez. La zona que el navegador no conoce se
trata como en el resto de la interfaz (punto 3).

**10. La opción es solo datos.** Cada eje (`xAxis`, `yAxis`), cada serie y cada `visualMap` puede
decir `valueFormat`, un `ValueFormat` entero y sin claves de más; en otro lugar se rechaza. La capa
instala sus funciones **siempre**, se declare o no:

- un eje numérico sin forma es un número con los decimales que traiga; uno de tiempo, fecha y hora
  cortas; uno de **categoría** sin forma muestra la categoría como viene (es un nombre: un año no
  lleva separador de miles). Con forma, la categoría se formatea en las marcas, el encabezado y el
  nombre del aviso y en el resumen;
- una serie sin forma usa la de su eje de valor; la de un mapa de calor, la de la escala (y al
  revés); en una torta y un embudo, número. Ahí la etiqueta de fábrica es el nombre y no se toca;
- con dos ejes numéricos o de tiempo, cada parte del par se escribe con la de su eje;
- lo que señala un puntero llega sin redondear: con «los decimales que traiga», se redondea a dos
  más que las marcas dibujadas (cuatro cifras si no hay marcas). La escala continua, a la milésima
  de su recorrido.

Se escriben así las marcas de los ejes, las etiquetas de datos (también la del final de una línea),
el aviso, el puntero, la escala del mapa de calor y el resumen para lector de pantalla.

**11. Lo escrito a mano se rechaza.** Toda clave que calce con `/formatter|precision/i`, sea función
o plantilla, y `useUTC`. Una prueba lee los tipos de ECharts 6.1.0 y exige un caso por cada clave
de ese nombre que declaren: `formatter`, `valueFormatter`, `labelFormatter`, `pageFormatter`,
`itemNameFormatter`, `formatterParams`, `precision`, `labelPrecision` y `percentPrecision`.
`check-format` además no deja escribir una propiedad con el nombre de un formateador de la librería
fuera de `value-format.ts`. Esa parte de la regla lee texto: no ve la forma abreviada
(`{ formatter }`); esa la corta la capa al dibujar.

**12. Eje de tiempo.** ECharts lee un texto sin zona en la hora local del navegador, y de una
diferencia como `+05:30` se come los minutos (`parseDate`, en `echarts/lib/util/number.js`). Un eje
de tiempo solo acepta milisegundos, `Date` o texto ISO en `Z`, en los datos de cada serie, `min`,
`max`, el puntero y el zoom; no admite `dataset` ni `encode` (no se podrían revisar), y su forma es
`datetime`. Una fecha sin hora va en un eje de categoría con la forma `date`, que se escribe como
viene. **Dónde** cae cada marca lo decide la librería con la zona del navegador: cada una dice bien
la hora del espacio, pero puede no ser una hora redonda de ahí.

**13. Dos lugares sin formateador.** El resumen para lector de pantalla une los valores como llegan
(`value.join`) y el aviso de un dato pone de nombre la categoría cruda. `spoken-values.ts` registra
una etapa antes y otra después de la del resumen, entre las que cada serie entrega sus valores ya
escritos, y envuelve `formatTooltip` de cada serie para cambiar ese nombre. En el resumen, entre
dato y dato va «;»: la coma es el decimal de muchos idiomas. **Supone** que ECharts 6.1.0, la
versión exacta del `package.json`, sigue armando los dos así; si otra versión cambia, dan rojo
`written-values.test.ts`. Lo que se vería es un valor sin formato, no un dato distinto.

Una infinitud o un `NaN` no se dibujan: la librería los trata como un dato que falta. La razón se
ve donde sí dibuja algo que la función no puede escribir (una categoría que no es una fecha en un
eje `date`).

**Cómo se comprueba.** `written-values.test.ts` dibuja las muestras, las variantes y casos con
cifras grandes y fechas, y falla con cualquier cifra que no haya escrito el formateador, en lo
dibujado o en el resumen. `exact-values.test.ts` compara textos escritos a mano con la función de
verdad. Los recorridos `graficos` y `graficos-telefono` anotan lo que se pinta en el lienzo
(`fillText`) con el espacio en `es` y la pantalla en `en`.

## Lo que todavía no pasa por la función, y por qué

- **Las marcas ICU de los mensajes** (`{count, plural, one {# fila} other {# filas}}` y
  `{minutes, plural, …}`). El número es parte de la gramática de la frase: next-intl elige el plural
  y escribe el número en el idioma de la pantalla, que es el mismo que usaría la función. Sacarlo
  obligaría a elegir el plural a mano en cada lugar. Los que llevaban unidad a mano (`{ms} ms`,
  `{percent} %`, la edad en segundos y `{megabytes, number} MB`) sí pasaron.
- **La grilla de resultados** muestra los valores como llegan, a propósito (ADR 0029): es la vista
  de quien arma la consulta y tiene que ver lo que devolvió la fuente.
- **Números sueltos** que la interfaz pone tal cual (un conteo de filas en una lista): no se
  formatean en ningún lado.
- **La galería de librerías** (`apps/chart-gallery`) no es producto (ADR 0142).

## Para las tareas que siguen

- **Tarea 8 y widgets:** formatear con `createFormatter` con el idioma, la zona y la moneda del
  espacio, y `resolveFormat` sobre las columnas del resultado de la forma. Preparar una función por
  columna, no por celda. El texto de cada razón sale de `format.reasons`.
- **Widgets de gráfico:** armar la opción solo con datos y un `valueFormat` por eje, serie o escala
  (lo que da `resolveFormat` sobre la columna), y pasar a `Chart` su opción; los valores del
  espacio ya los pone la app. Una fecha sin hora va en un eje de categoría con la forma `date`.
- Una etiqueta de torta o embudo que además del nombre diga el valor o el porcentaje no se puede
  pedir todavía: sería una clave declarativa nueva de la capa, no una plantilla.
- Un componente de la librería que escriba valores y se registre después (zoom con barra, marcas,
  escala por tramos) entra con su enganche en `value-format.ts` y su caso en
  `written-values.test.ts`.
- Si se quieren marcas de tiempo en horas redondas del espacio, la capa tendrá que calcularlas.
- **El contrato de widget:** si las opciones guardan un `FormatOverride`, su esquema usa las listas
  exportadas (`VALUE_FORMAT_KINDS`, `DATE_STYLES`, `TIME_STYLES`, `DURATION_UNITS`) y lleva la
  versión y la conversión del tipo (ADR 0157).
- No hay `duration` como formato de columna del dataset. Si se quiere que el dataset lo diga, es
  la versión 3 de `dataset-definition`, con su conversión.
- No hay «cambiar la moneda» por widget: cambiar el rótulo de un monto sin convertirlo lo
  falsearía. Las columnas no guardan moneda; hoy es la del espacio.
- Una zona escrita como diferencia fija o un idioma con extensiones (`-u-nu-latn`) pasan tal cual a
  `Intl`.

## Nota del 2026-11-26 (tarea 9 de F2)

Cambia dónde viven tres cosas, no lo que hace la función: `format.ts` ya no importa nada en
ejecución y se carga sola como `@mixto/core/format`; `tolerantFormatter` (punto 3) está en ella,
no en `lib/format.ts` de la app, para que también la use un widget; y `ChartFormatProvider`
(punto 9) está en `components/charts/chart-format-provider.tsx`. Los widgets reciben el idioma,
la zona, la moneda y el comienzo de semana del espacio como datos. Ver el
[ADR 0166](0166-el-visor-de-paginas.md).

## Nota del 26-nov-2026: la versión 3 ya existe (ADR 0176)

La versión 3 de `dataset-definition` la tomó la columna del rango. Un formato `duration` por
columna va en la versión 4, con su conversión desde la 3.

## Nota del 26-nov-2026

La última frase del punto 12 ya no vale, y de «Para las tareas que siguen» ya está hecho lo de las
marcas en horas redondas del espacio: **dónde** cae cada marca de un eje de tiempo lo calcula la
capa en la zona del espacio, y `Formatter` dice cuál es (`timeZone`). Lo que la capa recibe (punto 9)
suma el primer día de la semana, y una opción no fija marcas con `customValues`. `useUTC`, que una
opción sigue sin poder escribir (punto 11), la usa ahora la capa. Ver el
[ADR 0169](0169-marcas-del-eje-de-tiempo-en-la-zona-del-espacio.md).

## Nota del 27-nov-2026: sin excepciones de aritmética de zonas (ADR 0187)

Las excepciones de la aritmética de zonas de `query` y de la limpieza del historial, la de la
validación de una zona y las de la zona del servidor y la del navegador se borraron. Esos archivos
leen con `zoneClock`, `isKnownTimeZone` y `deviceTimeZone` de `@mixto/core`, y `zone-clock.ts` es el
único archivo, fuera de `format.ts`, que usa `Intl.DateTimeFormat`. El formulario del espacio
conserva su excepción solo para `Intl.DisplayNames`. Una regla aparte, `scripts/check-zone-reader.mjs`,
da rojo con cualquier `DateTimeFormat` fuera del lector y de `format.ts`.
