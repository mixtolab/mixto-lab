# 0222. El sistema de diseño parte de GR8: valores de fábrica

Fecha: 2026-12-26. Estado: aceptada. Cambia los valores del
[ADR 0198](0198-rediseno-de-la-pagina-y-sus-widgets.md) y la letra del
[ADR 0213](0213-el-tema-de-fabrica-pasa-a-la-base-nueva.md). Cambia un esquema guardado: el tema
sube a la versión 4.

## Qué pasaba

El equipo pidió rehacer a fondo el sistema de diseño usando GR8 Studio
(github.com/gr8rstudio/gr8r-studio) como guía de diagramación, tarjetas y tablas, con gráficos
propios, porque GR8 no los tiene. Aprobó la muestra el 26-dic-2026. Este ADR es la primera entrega:
colores, letra, esquinas y escala de texto. Los controles y las tarjetas, las tablas y los gráficos
entran en entregas siguientes.

## Decisión

### 1. GR8 es la guía, con su licencia

GR8 se publica con licencia MIT. La regla del repo es escribir Mixto Lab de cero y no copiar el diseño
de otro producto; el equipo decidió esta excepción para GR8. Se toman valores de diseño (la familia de
neutros cálidos, las esquinas, la escala de letra y la forma de ordenar una pantalla). No se copia
código, ni su marca, sus textos o su logo. El logo de Mixto Lab no cambia. El aviso de la licencia está
en `apps/web/src/licenses/gr8/LICENSE.txt` y viaja en la imagen, en `licenses/gr8/`.

### 2. Los valores nuevos

- **Colores**: hoja y tarjetas en blanco, neutros cálidos, un acento índigo, y paletas de gráfico
  propias. Las tarjetas se separan de la hoja por su borde. Lo que se marcaba al pasar el cursor con
  el color de tarjeta pasa a usar `accent`, que sí se ve sobre blanco.
- **Letra**: Geist y Geist Mono, con licencia OFL, los archivos del paquete `geist` 1.10.0, servidos
  desde la app. Solo se precarga la de texto.
- **Esquinas**: 6 en un control, 9 en una hoja y 3 en una marca de dato.
- **Escala de texto**: título de página 23, cifra 28, cifra principal 44. Las cifras pesan 600.

### 3. El borde de un campo es un color aparte

La versión 4 del tema suma `inputBorder`. El filo de una tarjeta es suave a propósito; el borde de
un campo tiene que distinguirse del fondo con 3 a 1, y una prueba lo exige. Lo usan los campos, las casillas y los
interruptores.

### 4. La barra lateral tiene sus colores

En la muestra la barra lateral es gris cálido y la sección en que se está, una pieza blanca con
filo (en oscuro, más honda que la hoja, y la sección, del color de una tarjeta). La versión 4 suma
`sidebar`, `sidebarActive` y `sidebarActiveBorder`. Son colores del tema y no de componente porque
un tema convertido tiene que poder conservar su barra como era.

### 5. La conversión de la 3 a la 4 sigue la regla del ADR 0213

Un tema sin ningún cambio pasa al diseño nuevo. Un tema con algún cambio conserva entero el aspecto
que tenía: se completa con la base del ADR 0198, que queda como foto fija en `factoryThemeV3`, y se
guarda todo. Su borde de campo toma el del filo, su barra lateral el de la tarjeta y la sección
elegida el acento, sin filo propio: es lo que hacía cada uno ese trabajo.

Lo que no está en el tema (la escala de texto, el peso de las cifras y las medidas de componente)
cambia para todos, también para un tema convertido.

### 6. Outfit deja de precargarse

Outfit queda solo para los temas convertidos desde Tinta que la nombran. Precargarla la hacía bajar
a todas las personas sin usarla.

## Consecuencias

- Con un tema que nombra Outfit, la primera visita de un navegador puede verse con la letra de
  respaldo; desde la segunda ya la tiene.
- La regla de agnosticismo admite la carpeta `apps/web/src/fonts/geist`: el aviso de la licencia de
  la letra nombra una plataforma como titular del derecho de autor y tiene que viajar tal cual.
- Las capturas de referencia de los recorridos cambian todas y hay que volver a tomarlas.
