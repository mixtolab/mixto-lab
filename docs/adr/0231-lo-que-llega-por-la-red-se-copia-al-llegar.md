# 0231. Lo que llega por la red se copia al llegar

Fecha: 2026-12-26. Estado: propuesta. Sigue a la revisión del ADR 0212.

## Qué pasaba

Todo lector acotaba los bytes que leía, pero guardaba cada trozo tal como llegaba (`chunks.push`) o
sumaba el texto trozo a trozo. El tamaño de cada trozo lo elige quien manda, y cada uno cuesta
cientos de bytes aunque traiga uno solo. Con trozos de un byte, el tope de bytes no acota la memoria.

Medido en la nube (Node 24), con un cuerpo de 4 MiB de a un byte, cuánto creció el proceso:

| Lector                                   | Antes   | Ahora  |
| ---------------------------------------- | ------- | ------ |
| Solo leer y tirar (lo mínimo posible)    | 173 MB  | 187 MB |
| Conector de API                          | 1,2 GB  | 216 MB |
| Conector de planilla en línea            | 1,35 GB | 265 MB |
| `source-kit` (lectura de una respuesta)  | 1,8 GB  | 393 MB |
| BigQuery (tope de 64 MiB)                | 840 MB  | 266 MB |
| Libro de Excel (tope de 100 MiB)         | 1,8 GB  | 387 MB |
| Cuerpo de una petición (`server/api.ts`) | 1,95 GB | 220 MB |

Y lo peor estaba antes del código del producto. **Next copia el cuerpo de cada petición** para que
`proxy.ts` pueda leerlo, y guarda cada trozo en las dos copias. Pasa en cualquier ruta, también sin
sesión y aunque la ruta no exista. En la app armada, 4 MiB de a un byte a `/api/auth/oidc/start`
subían el proceso 1,8 GB. El tope de esa copia es de 10 MB, así que una sola petición podía llegar
a unos 4,5 GB (calculado, no medido).

Aparte, `FLOAT_TEXT` (`connectors/values.ts`) y `NUMBER_TEXT` (`widgets-kit/numbers.ts`) tardaban
un tiempo que crecía con el cuadrado del largo: 100.000 cifras y una letra frenaban 4,6 segundos.

## El tope de memoria de los hilos

Lo vio el hilo del CI. Si el proceso arranca con `--max-old-space-size` (o `--max-heap-size`), a
mano o en `NODE_OPTIONS`, V8 usa esa cifra en todo heap nuevo y no mira el `resourceLimits` de un
hilo. Medido: con 8192 MB en el proceso, un hilo con tope de 64 MB llegó a 3 GB. El tope de los
hilos de las formas (ADR 0175) no valía, y fallaban tres pruebas de `apps/web` en la nube.

Antes de crear cada hilo, el grupo pone los dos argumentos en 0 (`worker-heap.ts`): el heap
principal ya está armado y conserva su cifra, y el hilo vuelve a tener la suya. Cambiar un
argumento de V8 con el proceso andando no está prometido por Node, así que `worker-heap.test.ts`
lo comprueba en un proceso aparte: si una versión nueva deja de hacerlo, cae ahí. Se descartó
pedir que nadie use el argumento (es común en una instalación) y pasar las formas a procesos
aparte (cambio grande para lo mismo). Un hilo sin tope propio, creado después, queda con el
máximo normal de Node y no con el del proceso; el producto no tiene ninguno.

## Lo que se decidió

1. **Los lectores copian cada trozo al recibirlo** a un bloque que crece al doble, sin pasar del
   tope: `ByteCollector`, en `@mixto/connectors`. El texto se decodifica una sola vez al final.
2. **Next va parcheado** (`patches/next@16.4.6.patch`, como en el ADR 0218): la copia junta los
   trozos en bloques de 64 KiB. Con el parche, los mismos 4 MiB suben 18 MB y 12 MiB suben 41 MB.
   La versión más nueva de Next al escribir esto (16.6.0-canary.36) hace lo mismo que 16.4.6.
3. **Las dos expresiones** piden las cifras después del punto en un grupo aparte. Aceptan lo mismo.

## El formulario de entrada por proveedor

Lo encontró la revisión. `/api/auth/oidc/start` leía su formulario con `request.formData()`, sin
sesión y sin tope propio. Con un cuerpo `application/x-www-form-urlencoded` de muchos campos, esa
lectura crece con el cuadrado del largo y ocupa el hilo principal: 512 KiB eran 0,7 segundos, 1 MiB
2,5 y 2 MiB 11 sin atender a nadie. Ahora se lee con un tope de 16 KiB (trae dos campos cortos) y
con `URLSearchParams`, que no crece así. Un cuerpo que no cabe, o que no es de ese tipo, se trata
como un formulario vacío. Medido en la app armada: con 9 MiB, la peor espera de otra petición fue
de 40 ms.

Era la única ruta que usaba `formData()`. Las acciones del servidor no tienen este problema: Next
no procesa las de formulario codificado en la URL, y las de varias partes tienen tope de 1 MB y
crecen en línea recta (48 ms con 1 MiB).

## Lo que se pensó

- **Bajar el tope de la copia** (`proxyClientMaxBodySize`). Las partes de un archivo son de 4 MiB,
  así que no baja de ahí: seguirían siendo casi 2 GB por petición.
- **Confiar en el intermediario de delante** (Caddy). Puede juntar trozos o no, y una instalación
  puede poner otro. La app tiene que aguantar sola.
- **Sacar de `proxy.ts` las rutas que reciben cuerpo.** Ahí están las cabeceras de seguridad y el
  rechazo de lo que viene de otro sitio.

## Qué hay que cuidar

- **Al subir Next** hay que rehacer el parche. `pnpm install` falla si no calza, y
  `next-body-patch.test.ts` cae si la copia vuelve a guardar los trozos.
- **Un lector nuevo** de algo que viene de afuera usa `ByteCollector` o procesa trozo a trozo sin
  guardarlos. Nada lo obliga solo: lo mira la revisión.
- **No usar `request.formData()`** en una ruta: se lee con `readBytes` y un tope chico.

## Lo que no se cambió

- La descarga de un archivo remoto (`connector-remote-file/content.ts`) junta trozos, pero nunca
  más de un bloque de 256 KiB. Medido: no crece con el archivo.
- El almacenamiento propio (`platform/files/s3.ts`) y las lecturas del navegador van contra
  servidores de la misma instalación.
- El controlador de Postgres ya copia lo que le llega a un bloque propio. No se midió.
- Muchas peticiones a la vez siguen sumando su memoria: aquí se acota lo que cuesta cada una.
