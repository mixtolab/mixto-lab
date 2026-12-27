# 0042. Plazos de las pruebas

Fecha: 2026-11-18. Estado: propuesta del constructor, pendiente de revisión. Mantención. Todo lo de abajo es propuesta: nadie pidió una regla de plazos.

## Qué pasó

Varias pruebas fallaban a veces con "Test timed out in 5000ms" en equipos cargados y en la
revisión automática, y pasaban solas o al repetirlas: la de migraciones simultáneas de
`@mixto/db`, la del tope de trabajo del analizador de `@mixto/query`, la de bytes guardados de
`@mixto/platform` y la de primer arranque de `apps/web`. Frenaban PRs sanos.

Se midió cada una sola y con todo el repo corriendo a la vez (`pnpm test --force`, Mac cargado
con otras sesiones y varias bases en el mismo Docker). Ninguna era una carrera ni una espera sin
plazo:

- **Migraciones simultáneas** (se reprodujo aquí en cada corrida completa antes del arreglo).
  Sola, 0,4 s; con todo el repo, de 3,4 a 9 s. Las cuatro instancias terminaban con menos de
  0,2 s de diferencia y el conteo de migraciones era el correcto: el candado funciona, la
  primera aplica y las demás no encuentran nada pendiente. El candado vale por base (se
  comprobó: tomado en una base, otra base lo toma sin esperar), así que cada prueba usa el suyo.
  Lo lento es crear, migrar y borrar bases de prueba con muchas a la vez. Se probó apagar
  `synchronous_commit` en las bases de prueba y no dio una mejora que se pueda separar del ruido
  de la máquina (de 3,9 a 9 s según la corrida, con y sin), así que no se deja.
- **Primer arranque** (`apps/web`, `audit.test.ts`): crea y migra una segunda base dentro de la
  prueba. 2,4 s solo; pasó de 5 s con todo el repo corriendo.
- **Tope de trabajo del analizador**: 0,3 a 0,4 s solo, 0,6 a 0,9 s con carga aquí. No se
  reprodujo la falla localmente. En la revisión automática (pocos núcleos, todos los paquetes a
  la vez) la misma prueba tardó 5,2, 7,6 y 8,1 s, y el archivo entero 37 s contra 2,4 s aquí:
  es el procesador compartido, no esta prueba en particular. Era además un riesgo mayor del que
  parecía: su tope interno de 10 s dejaba apenas el doble de margen sobre los 8,1 s vistos.
- **Bytes guardados**: 0,4 a 0,9 s solo, hasta 1,7 s con carga aquí; 5,5 s en la revisión
  automática. No se reprodujo la falla localmente. Parte del costo era `toEqual` sobre 3
  millones de bytes (unos 250 ms de procesador, contra 0 ms con `Buffer.equals`).

## Decisión

1. **El plazo global de 5 s no se toca.** Un plazo corto avisa cuando algo se cuelga; subirlo
   para todos taparía esas fallas.
2. **Una prueba que de verdad necesita más tiempo lleva su propio plazo** (`{ timeout: 30_000 }`
   en la prueba o en su `describe`) y un comentario corto con el porqué: crea y migra su propia
   base dentro del cuerpo, repite decenas de entradas con clave (hash lento a propósito) o es
   trabajo de procesador a propósito. Los 30 s son los mismos del `hookTimeout` de los paquetes
   con base. La del analizador lleva 60 s, y su tope interno de 10 s pasa a 30 s: ese tope busca
   un trabajo que se dispara, no medir la máquina.
3. **Una prueba que espera algo sin plazo se arregla en la causa**, con una prueba que lo
   demuestre, no con más tiempo. Ninguna de las de esta tarea era de ese tipo.
4. **`@mixto/db` tiene su `vitest.config.ts`** con `hookTimeout` de 30 s, como los demás paquetes
   con base: crear y borrar una base con carga pasaba de los 10 s de Vitest (le pasó a
   `migration-0005.test.ts`).
5. **La comparación de 3 MB** de la suite del almacén de archivos usa `Buffer.equals`.

## Cómo encontrar las que siguen

Correr un paquete con `vitest run --testTimeout=1500` muestra las pruebas que solas pasan de
1,5 s en el cuerpo (los hooks tienen su propio plazo). Las que salen y se pueden acercar a los
5 s con carga reciben el mismo trato: plazo propio y su porqué.

## Riesgo que queda

El tope interno del analizador (30 s) y los plazos de 30 s son holguras, no garantías: una
máquina 50 veces más lenta que la de la revisión automática volvería a fallarlas.

## Revisión (2026-11-18)

Otra sesión revisó el cambio desde cero, rompiendo a propósito lo que cada prueba cuida.

- **Los 10 s del analizador no eran el tope del producto.** El tope del producto es
  `LEX_WORK_LIMIT`: 10 millones de lecturas por caracteres (ADR 0030), y este cambio no lo toca.
  Los 10 s, ahora 30 s, son una medida de reloj dentro de la prueba. Pero la prueba solo
  encerraba el tope entre 9,6 y 82 millones: se podía subir hasta 8 veces y solo el reloj lo
  habría notado, y el reloj quedó tres veces más holgado. Se agregó el borde exacto, sin reloj:
  2442 caracteres por 4096 lecturas (10 002 432) se rechazan con `too_complex`. Comprobado: con
  el tope subido un 1 % o 8 veces, la prueba de antes pasa y la nueva falla.
- **Lo que el reloj sigue cuidando** es el costo de cada lectura. El ADR 0030 dice que el peor
  caso aceptado tarda menos de un segundo; con 30 s, un retroceso de hasta unas 100 veces en un
  equipo rápido pasaría. Se deja así: volver a 10 s cambia la falla por plazo por una falla de
  la medida (en la revisión automática se vieron 8,1 s).
- **Migraciones simultáneas: no es una carrera.** Sin el candado, la prueba falla al instante
  (el esquema `drizzle` se crea dos veces), tres de tres veces; con el candado pasa. Una carrera
  aquí se ve como error, no como espera: lo que pasaba del plazo era lentitud.
- **`Buffer.equals` sigue viendo diferencias.** Con el almacén en disco cambiado para devolver
  el último byte alterado, o un byte menos, la prueba falla. Si falla, el mensaje dice solo
  `false`. El tipo de lo que devuelve lo fija `FileStore` y lo miran las otras dos comparaciones
  del mismo bloque.
- **Plazos.** El global de 5 s no se tocó: ninguna configuración trae `testTimeout`. Se comprobó
  que el plazo de un `describe` llega a sus pruebas. Ninguna prueba tocada espera un reloj real:
  la de límite de intentos usa un reloj propio.
- `synchronous_commit` no queda en el código, solo en este texto.
- El número 0039 ya lo usaba otro trabajo en paralelo: este ADR pasa a 0042 (0040 y 0041
  también están tomados).
