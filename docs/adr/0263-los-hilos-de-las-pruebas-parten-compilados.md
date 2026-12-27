# 0263. Los hilos de las pruebas parten ya compilados

Fecha: 2026-12-27. Estado: aceptada. Toca solo pruebas: ni el producto, ni
`pnpm-lock.yaml`, ni migraciones.

## Contexto

En el control, `query-shape` :: «varias formas salen de un resultado…» se cortó a los
5 s con sus vecinas en 150 ms o menos. Es la primera del archivo que pide una forma, y las formas
corren en un hilo (ADR 0175).

En las pruebas ese hilo cargaba TypeScript con `tsx`, así que al partir resolvía y compilaba todo
lo que importa antes de atender. Medido en la nube (4 núcleos):

| Cómo parte el hilo de las formas      | Sin carga    |
| ------------------------------------- | ------------ |
| Hilo vacío                            | 40 a 60 ms   |
| Con `tsx`, cargando `shape-worker.ts` | 670 a 880 ms |
| Ya compilado en un archivo            | 90 a 130 ms  |

Con 32 quemadores de CPU, la primera forma del archivo tardó 3,9 a 4,2 s y las siguientes 2 a
28 ms. Con 40, la prueba se cortó con el mismo error del control, `Test timed out in 5000ms`. El
costo se paga de nuevo cada vez que un hilo se termina y parte otro: en una de esas corridas cayó
así también «la misma consulta en tres conexiones…».

No es una espera sin fin ni una falla del producto: con más plazo terminaba siempre, y la app no
usa `tsx` (Next entrega el hilo compilado).

## Decisión

`server/testing/compiled-worker.ts` compila el hilo con `esbuild` al cargar cada archivo de
pruebas, fuera del plazo de cualquier prueba, y devuelve un `--import` que le entrega a Node lo
compilado cuando el hilo pide su fuente. Todas las pruebas de la app que arrancan un hilo lo usan.

- El producto no cambia: sigue pidiendo `new URL("./shape-worker.ts", import.meta.url)`.
- Lo compilado viaja en los argumentos del hilo y no se escribe en disco.
- Una guarda (`compiled-worker.test.ts`) falla si un archivo de pruebas que arranca hilos nombra
  el cargador de `tsx` entre comillas. Mira el texto: un nombre armado por partes se le escapa.

No se subió ningún plazo.

## Lo que se supone

- **Que `esbuild` compila el hilo como lo hace la app.** Los recorridos siguen probando el hilo que
  arma Next.
- **Que lo que queda cabe en 5 s.** Con 40 quemadores, la primera prueba de `query-shape` pasó de
  4,5 a 6,5 s (dos cortes en cinco corridas) a 2,9 a 3,6 s (ninguno). El resto es trabajo de la
  prueba: con una máquina bastante más cargada igual se cortaría, como cualquiera.

## Lo que sigue sin causa

`query-run` :: «con tope 1, la segunda consulta espera a la primera…» (control) no usa
hilos. No se reprodujo: 1,4 a 2,2 s en 48 corridas con quemadores y bases creándose y borrándose,
y 1,5 s con la suite entera de la app cargada. Leyendo el reparto de lugares no se encontró una
espera sin salida. Ahora, si cae, anota qué consultas terminaron, qué lugares quedaron tomados y en qué estaba cada
sesión de la base, leída por una conexión aparte.
