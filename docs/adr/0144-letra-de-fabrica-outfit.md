# 0144. La letra de fábrica es Outfit, servida desde la app

Fecha: 2026-11-25. Estado: en main, sin revisar. Arreglo (nivel N3). La letra la decidió el equipo
el 25-nov-2026. No toca `packages/core/schemas/`: la forma del tema guardado no cambia.

## Qué se decidió

1. **El tema de fábrica de la versión 2** usa `Outfit, system-ui, sans-serif` para el texto; los
   títulos y los gráficos la siguen (ADR 0141). El código sigue con `ui-monospace, monospace`:
   Outfit no tiene versión mono. La foto de la versión 1 no cambia.
2. **Los temas guardados** son solo diferencias, así que no hay conversión nueva: el que no tocó su
   letra pasa a Outfit y el que eligió una la conserva. Un tema de la versión 1 con
   `system-ui, sans-serif` es, para la conversión, uno que no la tocó, y pasa a Outfit.
3. **El archivo** está en `apps/web/src/fonts/outfit/`, sin paquete de npm:
   - `outfit-variable.woff2` es `fonts/variable/Outfit[wght].woff2` del repositorio del proyecto
     de la letra (`github.com/Outfitio/Outfit-Fonts`, commit
     `902773808eb372f70fb34e8946dd1ffe604efc79`), sin cambios, solo con otro nombre. SHA-256:
     `d7340c446921781adfcf7c8fbffab32867904caa14cf6170533f5a58e2051e1b`
     (`shasum -a 256 apps/web/src/fonts/outfit/outfit-variable.woff2`).
   - `OFL.txt` es el del mismo commit.
4. **Licencia:** SIL Open Font License 1.1, sin nombre reservado. El titular que dice la licencia
   es "The Outfit Project Authors". Permite incluir y redistribuir la letra con un programa si va
   con su aviso y su licencia, y prohíbe venderla sola. La imagen de Docker distribuye la letra, así
   que lleva su `OFL.txt` completo en `/app/licenses/fonts/outfit/OFL.txt` (decisión del
   orquestador, 25-nov-2026). No se pone junto al WOFF2 construido: esa carpeta se sirve por la
   web y Next le cambia el nombre al archivo. Una carpeta por letra, para que dos `OFL.txt` no se
   pisen. Además, el WOFF2 trae en su tabla `name` el aviso de autoría (texto 0), una frase que
   nombra la licencia con su dirección (texto 13) y la dirección sola (texto 14), pero no el texto
   completo. `deploy/dockerfile.test.mjs` da rojo si una letra de `apps/web/src` no tiene en la
   etapa final del Dockerfile la copia de su licencia, o si `.dockerignore` la deja fuera.
5. **La carga usa `next/font/local`** en `app/layout.tsx`. Next copia el archivo a
   `/_next/static/media/`, con la huella en el nombre: lo sirve la propia app con
   `public, max-age=31536000, immutable`, cabe en `font-src 'self'` sin tocar la política, y la
   primera respuesta lo precarga con la cabecera `Link`. No cambian `proxy.ts` ni
   `next.config.ts` (el Dockerfile solo suma la copia de la licencia), y quien instala no tiene nada
   nuevo que hacer.
6. **Qué letra se usa lo dice el tema, no la carga.** La app solo declara la cara; `body` y los
   títulos siguen tomando `--mx-font-sans` y `--mx-font-heading`. La clase que Next pide poner
   solo define una variable que nadie lee.
7. **`font-display: optional`.** Con esto el texto nunca salta de una letra a otra, tarde lo que
   tarde el archivo: el navegador lo usa solo si lo tiene al empezar a dibujar (da un margen muy
   corto, y el archivo va precargado) y, si no, deja la de respaldo en todo ese documento. El
   archivo queda guardado y la carga siguiente sale con Outfit.
   - Se descartó `swap`: es el salto mismo.
   - Se descartó `block`: esconde el texto y, si el archivo pasa del plazo del navegador, salta.
     "Sin salto" dependería de que algo tarde menos que un plazo.

## Qué ve una primera visita lenta

`font-display: optional` se queda así (decisión del orquestador, 25-nov-2026): evita que el texto
salte. Quien entra por primera vez, sin el archivo guardado y por una red en que no llega dentro
del margen del navegador:

- ve la pantalla completa, con sus colores y su tamaño de siempre, y el texto en la letra del
  sistema (`system-ui`), legible desde que se dibuja;
- cuando el archivo termina de llegar, el texto ya dibujado **no cambia**;
- el navegador guarda el archivo, y la siguiente carga completa de una página sale con Outfit.

Lo comprueba, en Chromium, el recorrido "si el archivo llega tarde": retiene el archivo, mide el
título ya pintado, lo suelta y vuelve a medirlo; tras recargar, sale con Outfit. **No se probó** qué
letra toma el texto que aparece después al navegar dentro de la app, que no vuelve a cargar el
documento. Sea cual sea, no se pierde ningún dato.

## Qué se supone, y qué pasa si falla

- **Que el archivo llega a tiempo.** No siempre: ver "Qué ve una primera visita lenta".
- **Que, con el archivo ya guardado, la carga siguiente sale con Outfit.** El recorrido lo supone.
  Se corrió cinco veces cada uno con 12 procesos ocupando la máquina
  (`~/.mixto/e2e-con-turno.sh letra.spec.ts letra-telefono.spec.ts --repeat-each=5`, 30 de 30). No
  demuestra que valga con cualquier carga: si el navegador no alcanzara, el recorrido daría rojo, y
  no hay que taparlo reintentando.
- **Que Next nombra la familia como la constante** (`const Outfit = localFont(…)` declara
  `font-family: Outfit`). Se comprobó en la hoja construida con Next 16.4.6
  (`grep -rhoE "@font-face ?\{[^}]*Outfit[^}]*\}" apps/web/.next/static`). Next no lo promete. Si
  una versión nueva lo cambia, se ve la letra del sistema y no se pierde nada; los recorridos de
  la letra dan rojo. `factory-font.test.ts` compara el nombre de la constante con el del tema.
- **Que Outfit trae lo que el tema le pide.** `factory-font.test.ts` lee el archivo: eje de peso
  que cubre 400, 500 y 600, y cifras del mismo ancho (`tnum`) para las tablas. El recorrido
  comprueba en Chromium que los tres pesos dan anchos distintos.
- **Que los caracteres que la letra no trae** (otros alfabetos) caen al respaldo letra por letra,
  como hace CSS con cualquier lista de familias.
- **Los navegadores:** los recorridos corren solo en Chromium. `optional` y `woff2` variable en
  otros navegadores no se probaron.

## Qué lo comprueba

- `packages/core/src/theme.test.ts`, "la letra de fábrica": Outfit en texto, títulos y gráficos;
  la foto de la versión 1 sin cambios; el tema que eligió letra la conserva.
- `apps/web/src/factory-font.test.ts`: el archivo está, es el oficial (por su suma), tiene la
  licencia al lado y adentro, los pesos y `tnum`, y se llama como lo nombra el tema.
- `deploy/dockerfile.test.mjs`: la imagen lleva cada letra de la app con su licencia.
- `apps/web/e2e/letra.spec.ts` y `letra-telefono.spec.ts`: en claro y en oscuro, el motor de
  dibujo dice que el título y el texto salen con la letra de la app (no con el respaldo ni con una
  instalada en el equipo); ningún pedido va a otro origen; precarga y caché larga; y con el archivo
  retenido, el texto ya pintado no cambia cuando llega.

## Para las tareas que siguen

- **Otra letra en la app** pide su carpeta con su `OFL.txt` (o la licencia que tenga) y su línea
  `COPY` en el Dockerfile. La prueba de la imagen hoy solo reconoce `OFL.txt`.
- **Capa de gráficos (tarea 2):** `chartTheme` entrega `Outfit, system-ui, sans-serif`. Un gráfico
  dibujado en un lienzo no se vuelve a pintar solo si la letra llega después: conviene esperar
  `document.fonts.ready` antes de dibujar. `apps/chart-gallery` usa el tema de fábrica y no
  carga el archivo, así que ahí se ve la letra que haya en el equipo.
  Nota del 25-nov-2026 (tarea 2): la capa espera las caras de la letra del tema, no
  `document.fonts.ready`, y no mide con una que no cargó. Ver el ADR 0142, punto 10.
- **F3 (editor de tema):** una letra incluida o subida nueva necesita su archivo y su `@font-face`.
  El tema ya la nombra por su familia. Una letra subida no puede pasar por `next/font`: habrá que
  servirla desde la app y decidir su precarga.
- Si el equipo prefiere ver siempre Outfit aun a costa de esconder el texto un momento, el cambio es
  `display: "block"` en `layout.tsx` y la prueba de la letra que llega tarde.
- No hay cursiva en el archivo: si algo usa cursiva, el navegador la inclina por su cuenta.

## Nota del 25-nov-2026

El tema suma un cuarto peso, 300 (`figure`), para la cifra de un indicador. Sale del mismo archivo
variable, y `factory-font.test.ts` y los recorridos de la letra miran ahora los cuatro. Ver el
[ADR 0149](0149-tema-de-fabrica-tinta.md).
