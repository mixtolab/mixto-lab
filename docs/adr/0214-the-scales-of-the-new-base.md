# 0214. Las escalas de la base nueva

Fecha: 2026-11-30. Estado: aceptada. Aplica el
[ADR 0198](0198-redesign-of-the-page-and-its-widgets.md) después del
[ADR 0213](0213-the-factory-theme-moves-to-the-new-base.md).

## Qué pasaba

El tema de fábrica ya tenía los colores y la letra de la base, pero las medidas seguían siendo las
de Tinta: esquinas de 2 px, la cifra en peso fino, el espacio de a 5 y los controles de 40. Y la
base trae reglas para los gráficos (línea de 2 px, barra de 24 como máximo, carril de 8) que no
existían en ningún lado como valor.

## Decisión

### La letra

Los pasos conservan su nombre y toman los valores de la base, para no renombrar cada uso:

| Paso           | Papel en la base                  | Tamaño / línea | Antes   |
| -------------- | --------------------------------- | -------------- | ------- |
| `caption`      | Etiqueta                          | 12 / 16        | igual   |
| `support`      | Apoyo                             | 13 / 20        | nuevo   |
| `body`         | Texto                             | 14 / 20        | igual   |
| `bodyLarge`    | Título de pieza                   | 15 / 22        | 16 / 24 |
| `subtitle`     | Título de sección                 | 18 / 26        | 18 / 28 |
| `heading`      | sin papel en la base; se conserva | 20 / 28        | igual   |
| `title`        | Título de página                  | 28 / 34        | 24 / 32 |
| `displaySmall` | Cifra                             | 30 / 36        | 32 / 36 |
| `display`      | Cifra principal                   | 56 / 60        | 40 / 44 |

- **`figure` pesa 650** (era 300). Es el peso de las cifras y de los títulos de página y de
  sección. `strong` sigue en 600, que es el del título de pieza.
- **La cifra de un indicador es `displaySmall` en todo tamaño de pantalla.** Antes pasaba a
  `display` desde tableta. `display` queda para la cifra principal, una sola por página: la pide
  el widget que la tenga.

### Las esquinas

El radio de fábrica pasa de 2 a **8**, el de un control. Con los múltiplos que ya había (0,5; 1;
1,5) da los tres de la base: 4 en una marca de dato, 8 en un control y 12 en una hoja.

### El espacio y las alturas

- La unidad de espacio de fábrica pasa de 5 a **4**: todo espacio es un múltiplo de 4.
- Un control mide **36** de alto (era 40). Lo que se toca con el dedo sigue en 44.
- El margen interior de una hoja pasa de 16 a **20**.

### Las medidas de los gráficos

Una escala nueva, `chartScale`, con lo que dicen las reglas de los gráficos:

| Medida                                       | Valor |
| -------------------------------------------- | ----- |
| Grosor de una línea                          | 2     |
| Punto final de una línea: radio y anillo     | 4 y 2 |
| Relleno bajo una línea                       | 10 %  |
| Ancho máximo de una barra                    | 24    |
| Punta de una barra                           | 4     |
| Aire entre barras y entre partes de un total | 2     |
| Alto de una barra de avance y de su carril   | 8     |

Sale como variables `--mx-chart-*` y el carril tiene su clase (`h-track`). La capa de gráficos
todavía no las usa: eso es otro cambio. Aquí quedan como valor, para que nadie las escriba a mano.

La línea del minigráfico pasa de 1,25 a 1,5.

## Lo que no entra en un tema guardado

Un tema guarda colores, radio, unidad de espacio, densidad y letras. La escala de letra, los pesos
y las alturas de control **no** son del tema (ADR 0141): son del código, iguales para todos.

Consecuencia: un tema convertido desde la versión 2 conserva sus colores, su radio de 2, su unidad
de 5 y su letra (ADR 0213), pero toma la escala de letra, el peso de las cifras y el alto de
control nuevos. Se ve casi como antes, no idéntico. Para que fuera idéntico, esas escalas tendrían
que ser ajustes del tema, que es un cambio de esquema que nadie pidió. Queda dicho para que el equipo lo
decida si importa.

## Lo que queda para otras tareas

- Que los títulos de página y de sección usen el peso 650: hoy sus componentes piden `strong`.
- Que la capa de gráficos lea `chartScale`.
- Que la barra de avance del indicador con viñeta use el carril de 8: hoy mide 16 porque
  lleva los rangos adentro.
- Que los controles usen el alto y las esquinas nuevas donde tienen medidas propias.

## Lo que se midió

- El radio de fábrica por sus múltiplos da 4, 8 y 12, y la punta de una barra es la esquina de una
  marca de dato.
- Toda medida de componente es múltiplo de 4, en las dos densidades.
- Cada paso de letra es más grande que el anterior y su línea le alcanza.
- Un tema de la versión 2 con cambios conserva su radio y su unidad de espacio al cambiar los de
  fábrica (los ejemplos fijos de la conversión no cambiaron).
