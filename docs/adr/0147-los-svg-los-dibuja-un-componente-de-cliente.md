# 0147. Los dibujos SVG los hace un componente de cliente

Fecha: 2026-11-25. Estado: en main, sin revisar. Arreglo.

## Qué pasaba

`/settings/appearance` traía a veces un `style="display:none"` en el HTML, que la política de
contenido bloquea (ADR 0058). No lo escribe la app: lo escribe React.

1. Lo que un componente de servidor escribe viaja en filas (el payload de componentes). Pasados
   3200 caracteres serializados en una fila, React manda lo que sigue en filas aparte
   (`deferTask` en `react-server-dom-turbopack-server`, Next 16.4.6). En las dos páginas de
   apariencia, el `<rect>` de algunas muestras quedaba así: `<svg …>` con `"children":"$L29"`.
2. Al armar el HTML, esa fila puede no haber llegado todavía. Es cuestión de cómo caigan los
   pedazos, y por eso pasaba solo a veces.
3. Si lo que rodea al dibujo ya se envió (hay un límite de carga: `w/[slug]/loading.tsx`), React
   manda la parte que falta después, dentro de un contenedor oculto. En HTML es `<div hidden>`, que
   la política deja pasar. Dentro de un `<svg>` es `<svg aria-hidden="true" style="display:none">`,
   y dentro de un `<math>`, `<math … style="display:none">` (`writeStartSegment` en
   `react-dom-server`, React 19.3.1).

A una persona le pasaba lo mismo que al recorrido. Sin su estilo, el contenedor queda a la
vista hasta que el script de React mueve su contenido: un `<svg>` sin tamaño propio puede ocupar sitio un
momento. No se pierde ni se muestra ningún dato de más: lo que lleva dentro es la propia muestra.

## Qué se decidió

**Un `<svg>` o un `<math>` va en un archivo con `"use client"`.** Así al payload viajan solo sus
datos y el dibujo se arma entero al hacer el HTML: no hay una parte suya que pueda llegar tarde. Si
lo que llega tarde es el componente entero, se espera en contexto HTML (`<div hidden>`). Las
muestras de color pasan a `components/color-swatch.tsx`, que usan la página de apariencia y el
catálogo. Que tenga poco o nada de interactivo no importa: la directiva está por esto.

La política de contenido no cambia, no hay `unsafe-inline` y las páginas siguen en la revisión de
avisos de los recorridos.

Se descartó:

- **Aflojar la política** (`unsafe-inline` o la huella de `display:none` con `unsafe-hashes`):
  abre atributos `style` en todas las páginas.
- **Achicar la página** para que no pase de 3200 caracteres: depende de cuántos tokens haya.
- **Quitar `loading.tsx`**: React usa el mismo contenedor bajo cualquier otro límite de carga.
- **Parchar React**: cambia `pnpm-lock.yaml` y hay que sostenerlo en cada versión.

## Cómo se comprueba

- `app/w/[slug]/settings/appearance/partes-tarde.test.tsx` provoca el caso siempre: entrega tarde,
  de a una tanda y con lo de afuera ya enviado, todo lo que sale de un componente de servidor de las
  dos páginas reales, con el React de la app. Una prueba de control fija el supuesto sobre React.
  Qué es de cliente lo dice una lista de la prueba.
- `e2e/apariencia-en-partes.spec.ts` comprueba en la app construida que las pantallas bajo
  `w/[slug]/loading.tsx` no mandan en partes ningún `<svg>` ni `<math>`.
- `src/svg-de-cliente.test.ts` no deja escribir uno en un archivo sin `"use client"`.

## Lo que se asume

- **Los íconos de `lucide-react` están a salvo** porque la librería dibuja el SVG en un módulo con
  `"use client"`. Si una versión deja de hacerlo, el recorrido da rojo en las pantallas que mira.
- **`components/logo.tsx` queda como excepción** de la regla: lo usan el armazón, que es de cliente,
  y el layout público, que no tiene un límite de carga encima (Next solo pone uno donde hay
  `loading.tsx`), así que el HTML espera a que llegue entero. La misma prueba da rojo si aparece
  `app/loading.tsx` o un `Suspense` en el layout raíz. Si fallara, lo que pasa es este mismo aviso.

## Para las tareas que siguen

- **Un dibujo nuevo** va en un componente de cliente, y no recibe del servidor elementos
  (`children`) para meterlos dentro: viajarían en partes igual. La regla de texto no ve ese caso.
- **Gráficos (F2):** lo que se dibuje en SVG en el servidor cae en esta regla.
- **El logo:** cuando se pueda tocar, lo más simple es que cumpla la regla y quitar la excepción.
  Antes hay que ver que `(public)/layout.tsx` lo siga pudiendo dibujar.
- **Si React deja de usar `style` en esos contenedores**, la prueba de control de
  `partes-tarde.test.tsx` da rojo, y ahí se puede revisar la regla.
