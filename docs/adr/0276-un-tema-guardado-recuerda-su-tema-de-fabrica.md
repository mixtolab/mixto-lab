# 0276. Un tema guardado recuerda sobre qué tema de fábrica se hizo

Fecha: 2026-12-28. Estado: aceptada. Otro pendiente; la opción («congelar la base») la eligió el equipo el
27-dic-2026. Cambia los puntos 2 y 3 del [ADR 0141](0141-sistema-de-diseno-y-carga-del-tema.md) y
el punto 2 del [ADR 0213](0213-el-tema-de-fabrica-pasa-a-la-base-nueva.md). Cambia un esquema
guardado: el tema sube a la versión 5. Toca rutas sensibles (`packages/core/schemas`).

## Qué pasaba

Un tema se guarda como lo que cambia respecto del de fábrica, y no decía de cuál. Si la app traía
otro tema de fábrica sin subir la versión del documento, un espacio que había cambiado un color veía
ese color mezclado con valores nuevos que nadie eligió, y algunos textos podían dejar de leerse. Las
conversiones de la versión 2 a la 3 y de la 3 a la 4 lo evitaban guardando el tema entero, pero solo
cuando el tema de fábrica cambiaba junto con la versión. Además, un tema guardado entero ya no podía
pasar nunca al nuevo.

## Decisión

### 1. Los cambios van con su base

La versión 5 guarda `{ custom: { base, …cambios } }`. `base` es el número del tema de fábrica sobre
el que se hicieron. El tema se dibuja siempre sobre ese, hasta que alguien acepta otro.

Sin `custom`, nadie eligió nada y el espacio sigue al tema de fábrica de hoy, como hasta ahora.
La forma no deja guardar un cambio sin decir su base.

### 2. Los temas de fábrica tienen número y, publicados, no cambian

`FACTORY_THEMES` los guarda: 2 es Tinta, 3 la base del ADR 0198 y 4 el de hoy (ADR 0222). Para cambiar
cualquier valor de fábrica se agrega un número y se sube `CURRENT_FACTORY_THEME`; no hace falta una
versión nueva del documento. `theme-factory.test.ts` compara cada uno con su copia congelada en
`packages/core/factory-themes`, y con quién sigue a quién (`COLOR_FOLLOWS`): cambiar un valor
publicado, también por un color de la escala cruda, hace caer la prueba. Esa carpeta entra a la lista
de rutas sensibles.

### 3. La conversión de la 4 a la 5 no cambia cómo se ve ningún tema

- Sin cambios: sigue sin cambios.
- Con algunos cambios: su base es el 4, que era el de la versión 4.
- Entero (lo que dejaban las conversiones anteriores): se busca de qué tema de fábrica salió, que es el
  que deja menos cambios, y se guarda lo que difiere de él.

Lo que se supone en el último caso es que un valor igual al de su base no era una elección, la regla
del ADR 0141. Si lo era, no se nota hasta que alguien acepta un tema nuevo: ahí ese valor cambia, y la
pantalla lo muestra antes. Si se eligiera mal la base, el tema se vería igual, porque lo que falta
queda escrito.

### 4. Aceptar el nuevo es un paso de una persona

En Apariencia, quien puede editarla ve que hay un tema de fábrica nuevo, qué textos quedarían bajo
4,5 de contraste, con el valor de hoy y el que tendrían, y cada valor que cambia. Al aceptar se
conservan los cambios del espacio y solo cambia la base. Queda en la auditoría
(`theme.factory_accepted`) con el tema entero de antes.

- Vale solo para lo que la persona miró. Si el tema guardado o el de fábrica cambiaron mientras tanto,
  no se guarda nada y se dice.
- Un tema con textos que no se leerían **se puede aceptar igual**: se avisa y decide la persona. Que un
  tema así no se publique es regla del editor de tema (F3).
- No se ofrece si se vería igual, ni si el tema no se leyó entero: aceptarlo borraría lo que no se
  entendió.

### 5. Una base que la app no conoce

La guardó una app más nueva. Se ven los cambios del espacio sobre el tema de fábrica de hoy, se avisa
en el registro y no se ofrece aceptar nada. Lo guardado no se toca, y al volver a la app nueva se ve
como antes.

### 6. El contraste se mide en un solo lugar

La medida y la lista de pares salieron de la prueba del tema de fábrica a `theme-contrast.ts`, que
usan la prueba y la pantalla. Ahora mide también `oklch()` y colores con transparencia. Si el fondo de
la pantalla es transparente no se puede saber, y se muestra «sin medir» en vez de darlo por bueno.

## Lo que no cubre

- La escala de texto, el peso de las cifras y las medidas de componente no están en el tema: siguen
  cambiando para todos (ADR 0222).
- No hay botón para volver atrás después de aceptar; llega con las versiones de tema (F3, tarea 18).
  Mientras tanto, lo de antes está en la auditoría.
