# 0213. El tema de fábrica pasa a ser la base nueva

Fecha: 2026-11-29. Estado: aceptada. Aplica el
[ADR 0198](0198-redesign-of-the-page-and-its-widgets.md). Cambia un esquema guardado: el tema sube a
la versión 3.

## Qué pasaba

El equipo aprobó una base nueva para el sistema de diseño (ADR 0198), pero la app seguía con Tinta: el
tema de fábrica del código era el anterior. Además, el tema guardado no tenía dónde poner tres
valores de la base: la variación a favor, la variación en contra y el carril de una barra de
avance.

Un tema guardado es **solo lo que cambia** respecto del de fábrica. Eso vuelve delicado cambiar el
de fábrica: a quien nunca tocó su tema le llega el cambio, que es lo que se quiere; pero a quien
cambió un color le quedaría una mezcla de la base nueva con colores que eligió mirando Tinta.

## Decisión

### 1. La versión 3 del tema

Es la 2 más tres colores: `trendUp` (sube), `trendDown` (baja) y `chartTrack` (carril). La
variación deja de usar `success` y `danger`: esos dicen que algo anduvo bien o falló, y un tema
puede querer el rojo de una falla distinto del de una baja.

### 2. La conversión de la 2 a la 3 no le cambia el tema a quien lo tocó

- Un tema **sin ningún cambio** queda sin cambios y pasa a la base nueva. Un modo vacío no cuenta
  como cambio.
- Un tema **con algún cambio**, aunque sea un ajuste, conserva el aspecto que tenía, entero: se
  completa con Tinta y se guarda **todo**, también lo que hoy coincide con la base nueva.

Se guarda todo, y no solo lo que difiere de la base nueva, para que el resultado no dependa del tema
de fábrica de hoy. Si guardara la diferencia, cada cambio posterior de un valor de fábrica (las
esquinas y el espacio de otro cambio, por ejemplo) le cambiaría el aspecto a un tema convertido en todo lo
que coincidía, y cambiaría también lo que la conversión entrega para un mismo documento, que tiene
que quedar fijo. El costo es un documento más largo.

Para eso Tinta queda en el código como **foto fija**, `factoryThemeV2`, escrita con literales, igual
que ya estaba la del tema de la versión 1. La prueba que comparaba el tema de fábrica con
`packages/core/fixtures/theme/tinta-values.md` ahora compara esa foto.

Lo que la versión 2 no tenía se llena con lo que entonces hacía ese trabajo: sube toma el valor de
`success`, baja el de `danger`, y el carril el de `muted`.

Lo mismo vale para un tema de la versión 1, que pasa por la 2.

**Lo que se supone, y qué pasa si falla.** Se supone que quien cambió algo quiere seguir viendo lo
que veía. Si alguien prefiere la base nueva, borra sus cambios y la toma: no pierde nada, porque
sus cambios siguen guardados hasta que los borre. El caso contrario (darle la base nueva a quien
había elegido colores sobre Tinta) no tiene vuelta sin que rehaga su tema.

### 3. La grilla, el eje y sus rótulos dejan de seguir a otro color

En la versión 2 seguían a `muted`, `border` y `mutedForeground`. En la base no coinciden con esos
(grilla, eje y tinta 3), así que pasan a tener valor de fábrica propio. Consecuencia: quien cambia
`border` ya no mueve el eje del gráfico; si lo quiere, cambia `chartAxis`. Los tres colores del
aviso del gráfico siguen como antes.

Un tema convertido no nota el cambio: la conversión le deja escritos los valores que veía.

### 4. Los estados sirven como texto

La tabla del ADR 0198 ponía en `danger` el rojo de falla (`#d03b3b`) y en `warning` el ámbar de
aviso (`#fab219`). Pero la app usa esos dos como **color de texto**, y medidos así no pasan:

| Como texto, en claro   | Sobre el fondo | Sobre la hoja | Sobre el acento |
| ---------------------- | -------------- | ------------- | --------------- |
| Falla `#d03b3b`        | 4,56           | 4,80          | **4,33**        |
| Aviso `#fab219`        | **1,74**       | **1,83**      | **1,65**        |
| Baja `#b42a2a`         | 6,03           | 6,35          | 5,73            |
| Ámbar oscuro `#7b5600` | 6,28           | 6,62          | 5,96            |

Por eso, en claro, `danger` toma el rojo de la baja y `warning` un ámbar oscuro del mismo tono. En
oscuro `danger` es `#f08080` (el de falla, `#e66767`, daba 4,45 sobre el acento) y `warning` sigue
en `#fab219`, que ahí da 9,49. Los colores de ícono de la base (falla y aviso) quedan para cuando
los controles tengan ícono con color propio.

### 5. El acento es el velo

En la app `accent` es el fondo de lo que está bajo el cursor o seleccionado, no un color de marca.
Toma el velo de la base, ya mezclado. El azul del interruptor encendido es de los controles.

### 6. Filo y velo van mezclados

En la base son transparentes. El tema admite transparencia, pero la prueba de contraste mide
colores opacos, y un color transparente da un resultado distinto según sobre qué caiga. Van
mezclados: `border` sobre la hoja, `muted` sobre el fondo, `accent` sobre la hoja.

### 7. La letra

La de fábrica es la del sistema: `system-ui, -apple-system, Segoe UI, sans-serif`. Va sin comillas
porque con `"Segoe UI"` el nombre llegaba cortado al lienzo de los gráficos (lo encontró la prueba
de que todo lo dibujado sale del tema).

El archivo de Outfit **se sigue cargando**: un tema convertido que no había elegido letra conserva
Outfit, que era la suya. Queda abierto cargarlo solo cuando el tema lo pide.

### 8. El aviso de un gráfico deja pasar el toque

El aviso va dibujado en el mismo lienzo que el gráfico, encima de los puntos, y su tamaño depende de
la letra. Con la letra del sistema quedó tapando el punto de al lado: en teléfono, un toque sobre
ese punto elegía la categoría entera en vez del punto (ADR 0205). No era un problema de la letra
nueva sino del aviso, que con cualquier letra podía tapar un punto. Ahora no recibe el toque. Lo
encontró y lo cuida el recorrido `series-clic-telefono`: con la letra anterior pasaba y con la del
sistema no, con el toque en el mismo lugar.

### 9. La escala cruda

`colorPrimitives` pasa a ser la escala de la base: neutros, azul, rojo y los colores de serie. Las
medidas (radio, letra, alturas) siguen siendo las de Tinta: son de otro cambio, que toca el mismo
archivo.

## Lo que se midió

- Los 24 pares de texto sobre fondo que usa la app dan 4,5:1 o más en claro y en oscuro.
- Para seis temas de la versión 2 con cambios distintos (un color, un ajuste, radio y letra, un
  color que otros seguían, un color de gráfico, la letra de títulos), el tema convertido da los
  mismos valores que daba sobre Tinta, token por token.
- Las copias congeladas de las versiones 1 y 2 no cambiaron; la 3 y sus ejemplos convertidos
  quedaron escritos (`packages/core/schemas`, `packages/core/fixtures/theme`).
- Con un tema absurdo, todo lo que dibujan los gráficos sale del tema (`packages/charts`).
- `pnpm lint`, `pnpm typecheck`, `pnpm test` y `pnpm build` en verde.
- Recorridos: 188 de 190 pasan en la copia de trabajo. Los dos que no:
  - `conexiones.spec.ts` («crear, probar, editar y eliminar una conexión»): pasó en la primera
    corrida de esta rama y falló desde la segunda, siempre en la prueba de la conexión, en código
    que este cambio no toca. No se comprobó en main ni en un entorno limpio.
  - `error-sin-atrapar.spec.ts` («una acción del servidor que lee la sesión»): falla a veces, por
    un estilo en línea que la política de contenido bloquea en `/account`. Pasó en dos corridas
    completas y en cuatro repeticiones seguidas, y falló en otras dos corridas.

## Lo que no se probó

- La app levantada y usada a mano con el tema nuevo: se miraron las capturas de los recorridos
  (`docs/brand/rediseno/aplicado/726/`), no una sesión de uso.
- Las 96 capturas guardadas de componentes cambiaron todas; se miraron dos (botones en claro y
  tabla en oscuro), no las 96.
- Un espacio real con un tema guardado: la conversión se probó con documentos de ejemplo.
- Que un tema de la versión 2 con transparencia propia se vea igual: la conversión copia el valor
  tal cual, pero no hay ejemplo.

## Nota del 28-dic-2026

Un tema convertido ya no se guarda entero: guarda sus cambios y el número de su tema de fábrica. Se ve
igual. Ver el [ADR 0276](0276-a-saved-theme-remembers-its-factory-theme.md).
