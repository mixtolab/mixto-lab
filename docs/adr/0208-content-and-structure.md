# 0208. Contenido y estructura: el texto como bloques, la sección y las pestañas

Fecha: 2026-11-29. Estado: propuesta, pendiente de revisión propia (ruta sensible: lo que el
navegador dibuja de lo que escribió otra persona). Tarea 18 de F2 (N3). Depende de la 4
(0157), la 9 (0166) y la 25 (0161).

## Qué faltaba

El catálogo de F2 pide, en Contenido, el texto con formato y valores dinámicos y la imagen; en
Estructura, la sección y las pestañas (también fijas al desplazarse). El documento de página (0151)
ya tenía los contenedores (`layout.parent`) y el contrato (0157) las áreas, pero no había ningún
widget que los usara. El 0151 dejó dicho que el texto «tiene que ser estructurado (o un subconjunto
de Markdown), y los valores dinámicos, referencias con `kind` y no plantillas».

## Decisión

### 1. Tres paquetes nuevos; la imagen no entra

| Paquete                   | Tipo      | Qué hace                                                                      |
| ------------------------- | --------- | ----------------------------------------------------------------------------- |
| `packages/widget-text`    | `text`    | Párrafos, títulos y listas, con negrita, cursiva y valores de la primera fila |
| `packages/widget-section` | `section` | Agrupa widgets bajo el título de su celda; un área fija, `body`               |
| `packages/widget-tabs`    | `tabs`    | Un área por pestaña (`options.tabs[].id`); teclado de ARIA; fijas si se pide  |

**La imagen no entra en esta tarea.** La política de contenido deja `img-src 'self' data:` (0058) y
no se abre (decisión del orquestador del 27-nov-2026, 0191 punto 7). El camino aprobado es otro cambio:
la app trae la imagen por su servidor y la sirve desde `'self'`, sin que el navegador llame al
origen de afuera. Otro cambio decía «va antes de la tarea 18»; ya está hecho
([ADR 0212](0212-images-from-another-origin-go-through-the-app.md)). Una imagen cuya dirección
la escribe el autor en las opciones tiene el mismo problema que una que viene en los datos (el
navegador le avisaría a un tercero de cada visita), así que tampoco hay atajo con una dirección
escrita a mano. Queda como pregunta al orquestador (ver «Lo que queda»).

### 2. El texto se guarda como bloques, no como HTML ni Markdown

```
blocks: [                                   1 a 200
  { kind: "paragraph", content: Línea }
  { kind: "heading",   content: Línea }
  { kind: "list", ordered: false, items: [Línea, …] }   1 a 100 elementos
]
Línea = [Trozo, …]                          1 a 100
Trozo = { kind: "text", text, bold: false, italic: false }   texto de 1 a 2.000
      | { kind: "value", field: { kind: "field", field } }    optionFieldRef()
```

- **El camino fácil** era guardar Markdown y pasarlo por una librería con una limpieza de HTML.
  No basta: la seguridad dependería de la configuración de dos librerías de afuera (y de sus
  versiones), y un error en cualquiera deja correr código en quien mira. **El camino correcto** es
  que no haya nada que interpretar: cada trozo es un nodo de texto de React, que lo escapa siempre.
  No hay `dangerouslySetInnerHTML`, ningún atributo sale de las opciones y no se escribe ninguna
  dirección. Un `<script>`, un `onerror=`, un `[x](javascript:…)` o un `${…}` se ven tal cual.
- Los esquemas son estrictos: un bloque o trozo de otra clase (`html`, `markdown`, `link`,
  `image`) o una clave de más (`href`, `onclick`, `style`) no pasan la validación de la página. Si
  igual llegaran al navegador (un documento viejo, un cambio a mano en la base), la lectura del
  navegador (`options.ts`, sin Zod) los descarta trozo por trozo sin interpretarlos.
- Los títulos del texto son `h3`: el `h2` es el título de la celda (0166).
- **Los valores** son referencias a un campo (`optionFieldRef`), que el documento ya revisa contra
  la forma principal (`unknown_field`). Se leen de la **primera fila**, como los indicadores (0173),
  y se escriben con la función de formato única con el idioma, la moneda y la zona **del espacio**
  (0164). Un campo que no está en la ranura `values` no viaja (la forma entrega solo las columnas
  de sus ranuras, `shape.ts`), y el valor dice que falta con el texto de `format.reasons`. Sin
  datos, igual.
- **Enlaces dentro del texto: no en la versión 1.** El catálogo no los pide para el texto, y una
  dirección todavía no tiene forma aprobada en el contrato (0157, «Para las tareas que siguen»:
  la aprueba la primera tarea que la usa, con su caso y su medida). Sumarlos después es la
  versión 2 del tipo, con su conversión.

### 3. La sección y las pestañas

- Son contenedores del contrato: la sección con un área fija (`body`), las pestañas con áreas
  sacadas de una opción (`{ kind: "option", option: "tabs", key: "id" }`), con el `id` de cada
  una del patrón de nombres de core (`WIDGET_OPTION_PATTERNS.name`). El visor ya dibuja los hijos
  de cada área con su grilla de 12 columnas (0166); el widget solo los pone en su lugar.
- **No cambia el esquema del documento de página**: todo cabe en `layout.parent` y en las áreas
  que ya existían. No hay versión nueva ni conversión.
- **Teclado.** Las pestañas usan `Tabs` de `@mixto/ui` (tarea 25): una sola pestaña en el orden
  del Tab, las flechas dan la vuelta, Inicio y Fin van a los extremos, y con Tab se llega al panel
  abierto. Solo se monta el panel abierto: los widgets de las demás no bajan su código ni dibujan
  nada hasta que se abren.
- **Fijas al desplazarse** (`sticky`, de fábrica no): `Tabs` suma la opción `sticky`, que deja la
  barra arriba (`sticky top-0`, capa `layer-sticky` y fondo `bg-card` del tema) mientras su celda se ve.
- **La pestaña abierta en la dirección.** El evento `change` de las pestañas escribe una variable
  de texto o de elección con el `id` de la abierta (como un control, 0195). Si está, la abierta
  sale de la variable: viaja en la dirección, un enlace abre en esa pestaña y el botón de atrás
  vuelve a la anterior. Sin variable, la abierta es solo de quien mira. Un valor que no es una
  pestaña abre la primera.
- **Teléfono.** La barra se desplaza de lado si las pestañas no caben (`overflow-x-auto`); la
  página no. Nada depende de pasar el cursor.

### 4. Una regla común que lee el árbol de sintaxis, no el texto

Que ningún widget dibuje HTML crudo, corra un texto como código o arme una dirección lo mira
`widgets-kit/src/rules.test.ts` con `widgets-kit/test/code-shapes.ts`. La primera versión de esta
regla eran expresiones regulares sobre el texto, con los comentarios quitados también con
expresiones: la revisión midió que 14 de 18 formas pasaban sin aviso (`Function(` sin
`new`, `setTimeout(variable)`, `createElement("script")`, un `"/*"` en un texto que escondía lo que
seguía). Sumar formas a la expresión era un parche. La regla de ahora lee cada archivo con el
compilador de TypeScript que ya usa el repo (la API de `typescript` 7, solo el árbol: sin tipos y
sin seguir importaciones) y reconoce cada forma por lo que es. Esa API es la que `typescript` 7
publica como `unstable`: si cambia al subir de versión, la prueba no compila o falla al leer, no
queda callada.

**Qué ve:**

- Un nombre que no tiene uso en un widget, esté donde esté (propiedad, clave de un objeto, texto,
  o texto armado con `+`): `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`,
  `insertAdjacentHTML`, `createContextualFragment`, `DOMParser`, `parseFromString`,
  `setHTMLUnsafe`, `parseHTMLUnsafe`, `srcdoc`/`srcDoc`, `eval`, `Function`, `execScript`,
  `cssText`, `insertRule`, `adoptedStyleSheets` y `CSSStyleSheet`. Así caen `ref.current.innerHTML`,
  `ref.current["inner" + "HTML"]`, `Reflect.set(el, "innerHTML", …)`, `Object.assign(el, { innerHTML })`,
  `globalThis["ev" + "al"]` y `Function(` con o sin `new`.
- `document.write` y `writeln`; un nombre armado sobre `globalThis`, `window`, `self`, `document`,
  `top`, `parent` o `frames` (`window[x]`).
- `setTimeout` y `setInterval` cuyo primer argumento no es una función escrita ahí (flecha o
  `function`): un texto o una variable caen.
- `import()` de algo que no es una ruta escrita.
- `createElement` y `createElementNS` de `script`, `iframe`, `frame`, `object`, `embed`, `base`,
  `link`, `meta`, `style` o de un nombre armado; esos mismos elementos escritos en JSX.
- `setAttribute`, `setAttributeNS` y `toggleAttribute` de un `on*`, de `style`, de una dirección,
  de un nombre de la lista o de un nombre armado; `setAttributeNode`.
- El estilo por CSSOM: cualquier `.style` o `["style"]`, y el atributo `style` en JSX.
- Una dirección (`href`, `src`, `srcSet`, `action`, `formAction`, `poster`, `data`, `codebase`,
  `xlinkHref`): asignada a una propiedad (`s.src = url`) o, en JSX, armada fuera de un texto escrito
  (`href={base + x}`). La única dirección armada que pasa es la que sale de `safeLink` (en la tabla,
  solo `http` y `https`), llamada ahí o guardada en una constante del mismo archivo.
- Un manejador `on*` escrito como texto en JSX.
- Atributos esparcidos en JSX (`{...x}`) desde algo que no se ve en el archivo: `{...rest}` y
  `{...props}` caen. Pasa un objeto escrito ahí, o una constante del archivo que lo es, también
  dentro de un `? :`, y sus claves se revisan como atributos.
- Los comentarios no cuentan: el árbol no los tiene. El mismo árbol quita los comentarios para las
  otras reglas del archivo (colores, textos, medidas), así que un `"/*"` o un `"a//b"` en un texto
  ya no esconden una línea a ninguna.

**Qué no ve** (y por eso es un aviso en el repo, no la garantía):

- Un nombre armado en tiempo de ejecución con algo que no es un texto fijo: `[...].join("")`,
  `String.fromCharCode`, un nombre que viene de los datos o de las opciones.
- Un objeto global guardado en otra variable (`const w = window; w[x]`) o alcanzado de otro modo
  (`el.ownerDocument.defaultView`).
- El alcance de los nombres: las constantes se buscan por nombre en el archivo, así que una
  variable que tapa a otra del mismo nombre puede engañarla; y cualquier función que se llame
  `safeLink` se toma por la de la tabla.
- Una etiqueta dinámica (`const Tag = …; <Tag>`): ve sus valores solo si pasan por `createElement`.
- El código que no es de un widget: `@mixto/ui`, `@mixto/charts`, `apps/web` y las librerías.

**La defensa de fondo es del navegador: Trusted Types** (`require-trusted-types-for 'script'`,
extensión del 0058), que cierra `innerHTML`, `srcdoc`, `script.src`, `eval` y `setTimeout` con
texto en todo el código, librerías incluidas. Es otro pendiente, aparte de esta tarea; lo primero que
tiene que medir es cuánto la soportan hoy Next, React y los navegadores.

## Lo que se prueba

- `widget-text/src/component.test.tsx`: doce intentos de meter código (etiquetas, atributos de
  evento, `javascript:` y `data:` en HTML y en Markdown, Markdown con HTML, plantillas, texto ya
  escapado), en párrafos con y sin negrita y cursiva, en títulos y en listas. El HTML dibujado solo
  puede tener las etiquetas del texto (`div p h3 ul ol li span strong em`) con `class` y
  `data-mx-text-value`, y el texto llega entero, escapado. También un valor de los datos con HTML,
  un campo con HTML en su nombre y bloques de clases que no existen con atributos peligrosos.
- `widgets-kit/src/rules.test.ts`, la regla común del punto 4, sobre todo `widget-*/src` y la
  pieza común, con sus subcarpetas: las 18 formas del sondeo de la revisión y otras 20 de
  la misma familia caen; lo que los widgets escriben hoy sin peligro pasa. Para el texto, la sección
  y las pestañas pide además que no haya ninguna dirección, ni escrita a mano. Reemplaza a
  `widget-text/src/sin-direcciones.test.ts`, que no bajaba a subcarpetas ni veía un `{...rest}`.
- `widget-text/src/options.test.ts`: el esquema rechaza `html`, `markdown`, `link`, `image`, claves
  de más y un valor que no es referencia; la lectura del navegador da lo mismo que el esquema.
- La suite de contrato de los tres; las pestañas en es y en en, con su variable, `sticky` y un
  nombre con HTML; la sección con y sin hijos.
- Recorrido `apps/web/e2e/contenido.spec.ts` y `contenido-telefono.spec.ts`: un lector abre la
  página publicada; ningún ataque corre (ni diálogo, ni marca en `window`, ni violación de la
  política de contenido) y no hay etiquetas activas en la celda; el valor sale de la fuente; la
  sección dibuja su hijo; las pestañas se manejan con flechas, Fin, Tab y clic; la abierta queda
  en la dirección, un enlace abre en ella y atrás vuelve.

## Lo que queda

- **La imagen** (otro cambio antes). Pregunta al orquestador: si la construye esta misma tarea después, o si la imagen pasa a una tarea propia que depende de otro cambio; y si otro cambio cubre también la
  dirección escrita por el autor en las opciones, no solo la que viene en los datos.
- **Enlaces en el texto**: versión 2 del tipo cuando el contrato tenga la forma de una dirección.
- **Un valor cuyo campo no está en la ranura** se ve como «falta» en vez de avisarse al guardar.
  Lo puede avisar el editor (F3) o el guardado (tarea 5) con el registro; el contrato no relaciona
  una referencia de opciones con una ranura.
- **El aspecto** (marco de la sección, barra de pestañas, títulos anidados todos `h2`) es del
  rediseño: no se pulió.

## Frente a la base del rediseño (ADR 0198)

Desde el 29-nov-2026 lo visible se hace con la base de `docs/brand/rediseno/` (regla del equipo). Los
tres widgets usan solo clases del tema; la base todavía no está en el tema (otros cambios abiertos),
así que lo que pide y falta no se escribió a mano. Capturas: `docs/brand/widgets/contenido/`
(`CAPTURAS_DEL_VISOR=<carpeta>` con el recorrido), comparadas con `capturas/sistema-claro.png`.

- **Se parece:** el texto en 14/20 peso 400 (`text-body`), negrita y cursiva sin color propio, el
  valor en tinta y no en color de serie; las pestañas como texto con una raya de 2 px bajo la
  abierta y una línea fina debajo de todas, la abierta en peso más fuerte y las demás en tinta 2.
- **No se parece, y la pieza que falta:**
  - Título de pieza 15/22 peso 600: el tema tiene 14/20 y 16/24; el título del texto usa
    `text-body-large font-strong` (16/24, 600). Falta el paso 15/22.
  - Título de sección 18/26 peso 650: el tema tiene 18/28 y pesos 300 a 600. El título de la
    sección es el de la celda del visor (`text-body-large`, 600). Faltan el paso y el peso 650.
  - Pestañas: la base las separa 24 px, sin relleno a los lados, y la raya de la abierta va en tinta;
    `Tabs` de `@mixto/ui` usa `gap-1 px-3` y la raya en `primary`. Es la pieza de pestañas de los
    controles de la base, que cambia todas las pestañas de la app a la vez; aquí no se tocó.
    La base pide espacios múltiplos de 4 y la unidad del tema es 5 px.
  - «Sin marco dentro del marco»: los hijos de una sección o de una pestaña van en su propia caja
    con borde dentro de la caja del contenedor, y un hijo de una fila queda con alto vacío debajo.
    La caja y el alto de la celda son del visor (otro cambio: la celda como hoja y sin alto fijo de fila).
  - Fondo, hoja, esquinas, letra y filo: siguen los del tema de hoy (Tinta) hasta otro cambio.
