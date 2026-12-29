# 0229. El formato de números y fechas se elige, no se supone

Fecha: 2026-12-26. Estado: en PR. Pedido del equipo.

## Contexto

El equipo pidió que Mixto Lab no traiga fijo qué son los valores: el motor interpreta lo que ve y quien
usa la app decide cómo mostrarlo («yo estoy en Chile, quiero ver en pesos»). La moneda y la zona
horaria ya eran del espacio (ADR 0164). El país no: números y fechas se escribían con el idioma
de la interfaz, que solo es `es` o `en`. Con pesos se veía `1.234.568 CLP` y `26/12/26`, y en
Chile se escribe `$1.234.568` y `26-12-26`.

## Decisión

- El espacio suma `format_locale` (`es-CL`, `de-DE`, `en-IN`), aparte de `locale`, que sigue
  siendo el idioma de la interfaz. Vacío, se escribe como en `locale`: nada cambia para un
  espacio que no lo eligió. No se guardó en `locale` porque idioma y país se eligen por separado
  (interfaz en inglés y formato alemán).
- La lista de países no está escrita en el código: sale de los datos de `Intl`
  (`formatLocales` en `@mixto/core`), con el idioma más probable de cada país y los de la
  interfaz. Solo entra una etiqueta con datos propios (`isFormatLocale`), porque con otra `Intl`
  usaría un formato distinto sin avisar.
- El navegador propone su país solo si lo declara, y solo en el primer arranque. La moneda se sigue
  eligiendo siempre.
- Lo que nadie eligió no se guarda: en los ajustes la opción es "Como el idioma del espacio", y
  guardar otra cosa de esa pantalla no deja fijo ningún formato.
- Los datos de las páginas y gráficos se escriben con el formato del espacio. Las pantallas de la
  app usan el idioma de la pantalla, con el país del espacio cuando es de ese idioma, para que una
  frase y su fecha no salgan en idiomas distintos.
- El orden de los textos sigue usando `locale`, el idioma del espacio, también en las tablas: el
  entorno de un widget lo lleva aparte (`language`) del formato.
- `check:agnostic` falla si el producto, fuera de las pruebas, escribe un idioma con país.

## Lo que se supone

El navegador puede traer menos datos de idioma que el servidor. Si conoce el idioma del formato
elegido pero no ese país, escribe con el de ese idioma sin país. Si no conoce el idioma (Chromium no
trae islandés, georgiano ni maltés, entre otros, y el servidor sí), armar el formateador fallaría y
se llevaría la pantalla: escribe como en el idioma del espacio (`engineLocale`). En los dos casos
cambian los separadores, nunca las cifras. La lista que se ofrece es la del navegador, y lo guardado
aparece aunque él no lo tenga.

## Lo que falta

Una moneda o unidad distinta por columna, y leer de un archivo fechas y números escritos de otras
formas. Van aparte.
