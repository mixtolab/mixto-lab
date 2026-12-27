# 0207. Las pruebas gastan la CPU que necesita lo que prueban

Fecha: 2026-11-29. Estado: aceptada. Amplía el ADR 0096 («Las pruebas»).

## Qué pasaba

Dos archivos de pruebas de `apps/web` pasaban el plazo de 5 s de vitest con la máquina cargada, ya
por tercera vez el 29-nov: `src/server/auth/password-reset.test.ts` (hasta 11 pruebas en una
corrida) y `src/server/page-review-pool.test.ts` (dos pruebas). Medido dentro del turno:

- **`password-reset.test.ts`**: sus 44 pruebas sumaban 38 s sin carga, 52 s con la suite al lado y
  57 s con un quemador por núcleo (la más lenta, 2,6 s, 3,5 s y 4,0 s). Con el mismo código y el
  costo chico del hash, 1,0 s, 1,4 s y 2,4 s: más del 95 % del tiempo era scrypt con el costo de la
  app (unos 280 ms por transformación sin carga, 128 MiB). Cada
  persona nueva y cada entrada transforman una vez, y las pruebas de «usar el enlace» crean dos o
  tres personas y entran varias veces. No era espera a la base ni al freno de intentos.
- **`page-review-pool.test.ts`**: arrancar un hilo con el cargador de TypeScript cuesta unos 150 ms
  sin carga y 300 ms con un quemador por núcleo; no es la causa. Lo que cuesta es la página de la
  prueba: 60 widgets pesados, que se revisan en 1,6 s sin carga y 3,4 s con un quemador por núcleo,
  y la prueba de ceder el hilo revisa esa página y otra. Más carga que eso y pasa los 5 s.

En los dos casos la prueba no mide tiempos: mira el orden de las cosas o lo que queda en la base.
El tiempo lo ponía el tamaño del trabajo, que no hacía falta para lo que prueban.

## Decisión

1. **Una prueba gasta la CPU que necesita lo que prueba, no más.** Si mira el orden, el estado o la
   base, el trabajo que hace en el camino es el mínimo que lo muestra. No se suben plazos para
   cubrir un trabajo que la prueba no necesita.
2. **El costo de la app en el hash lo prueban los archivos que lo miran**: `password-hash.test.ts` y
   `password-storage.test.ts`, este último también al crear, al cambiar y al restablecer con un
   enlace. Los demás archivos que crean cuentas o entran ponen el costo chico con el `vi.mock` de
   `testing/cheap-password-hash.ts`, como ya hacían los que cuentan intentos (ADR 0096). Reemplaza
   la regla del ADR 0096 «todo lo demás usa el costo real». El código de la app no cambia: el costo
   sigue siendo `SCRYPT_COST`, y lo de prueba solo existe en los archivos de prueba.
3. `password-reset.test.ts` pasa al costo chico, y deja de usar `better-auth/crypto` para armar un
   hash (ADR 0096, «Para las tareas que siguen»).
4. `page-review-pool.test.ts` revisa una página de 6 widgets pesados en vez de 60. Cada uno sigue
   siendo el mismo (11 formas sobre 400 columnas). Lo que prueban «mientras revisa, el proceso
   sigue atendiendo» y «una revisión larga le cede el hilo» no depende de cuántos son mientras sean
   al menos tres, más que los de la página rota de la misma prueba (2); la prueba lo exige.

5. **Cada lugar que transforma o escribe una contraseña se recorre con el costo de la app, y la
   lista sale del código**. El punto común es `hashPassword` de `password-hash.ts`, lo único
   que arma el hash que se guarda. `testing/password-writers.ts` lee `src` y encuentra quién lo
   llama y cada escritura de `account.password` (`update(account).set({ password })` o
   `insert(account).values({ password })`; una transformación puede terminar en dos escrituras,
   como al restablecer). No usa nombres de funciones: el lugar es el archivo y la línea.
   `password-storage.test.ts` observa sin reemplazar (`hashPassword` pasa al de la app y
   `update`/`insert` de drizzle siguen siendo los mismos) desde qué línea de la app se llamó a cada
   uno, y su último bloque exige haber pasado por todos. Un camino nuevo da rojo ahí hasta que se
   le suma su caso. `password-writes.guard.test.ts` cuida lo que el lector supone: que nadie más
   transforma (scrypt, `createPasswordHasher`, `better-auth/crypto`), que no hay escrituras a mano
   en SQL ni en los paquetes, que la tabla `account` no se usa con otro nombre, que de better-auth
   se llama solo a lo que no escribe contraseñas, que la app no importa nada de `testing/`, y que
   `password-storage` sigue sin el costo chico.
   Se eligió la prueba que corre y no una lista escrita a mano: la lista se quedaría atrás, y leer
   el código solo no dice si una prueba pasó de verdad por ese lugar.

   **Lo que el lector no ve se prohíbe, no se intenta leer**.
   `forbiddenPasswordForms` en `testing/password-writers.ts` da rojo, en la app y en los paquetes,
   con cada una de estas formas:
   - `update(account)`/`insert(account)` que no sigue con `.set(`/`.values(` en la misma cadena
     (`const q = tx.update(account); q.set(…)`);
   - un `.set(`/`.values(` sobre `account` cuyo objeto no está a la vista: sin `{` (una variable,
     un ternario, una lista), con `...`, o con una clave entre comillas o calculada
     (`{ "password": x }`, `{ [columna]: x }`);
   - `onConflictDoUpdate` sobre `account`: su `set` escribe sin pasar por `.set(`;
   - SQL a mano: una plantilla `sql` que nombra `account` y `password`, o cualquier cadena que diga
     `update … account` (también `public.account` o `"account"`), `insert into … account` o
     `set … password =` (también como segunda columna);
   - el `internalAdapter` de better-auth fuera de su lista (`INTERNAL_ADAPTER_USES`: hoy
     `start-session.ts` con `findUserById`, `createSession` y `findSession`), y la función de
     contraseñas de la librería (`ctx.context.password`, `password.hash(`, `auth.$context`).

   Por qué prohibir y no leer: cada forma que el lector aprendiera a leer abre la siguiente (un
   `...cambios` armado en otro archivo, una cadena repartida en funciones, SQL con columnas
   calculadas). Seguirlas hasta el final es escribir un analizador de TypeScript, y aun así no
   sabría qué hay en una variable. Hoy la app no usa ninguna de estas formas sobre `account`
   (medido: cero en 355 archivos de la app y 448 de los paquetes), así que prohibirlas no cuesta
   nada y deja al lector con lo único que sabe ver. Quien necesite una de ellas cambia esta regla
   aquí, con su prueba. Cada prohibición tiene su ejemplo en `password-writes.guard.test.ts`, que
   exige que el ejemplo, solo, dé rojo; y lo que el lector sí ve pasa.

6. **El costo real va solo donde se prueba el costo, y lo vigila una pieza que corre siempre**. `testing/real-cost-watch.ts` va en `setupFiles` de `apps/web`. Cuenta cada llamada a
   `scrypt` o `scryptSync` con trabajo del costo de la app, mirando scrypt mismo y no
   `password-hash.ts`. Así no reemplaza nada, y un archivo que carga copias reales del módulo sigue
   probando lo mismo. Al terminar cada archivo,
   si transformó con el costo de la app y no está en `testing/real-cost.ts`, el archivo falla y
   dice qué hacer. Hoy la lista tiene tres archivos, cada uno con su porqué:
   - `password-hash.test.ts`, que prueba el costo;
   - `password-storage.test.ts`, que prueba que cada lugar que guarda usa el costo de la app (punto
     5);
   - `password-queue-copies.test.ts`, que carga dos copias reales del módulo con
     `vi.resetModules`, donde un `vi.mock` reemplazaría lo que prueba.

   Lo que escribe contraseñas se cubre en `password-storage` (punto 5). Lo demás va con el costo
   chico, como lo arme cada archivo (`withCheapCost`, o `CHEAP_COST` en `password-queue`): lo que
   cuenta es lo que corre, y eso lo ve `real-cost-watch`. Probado con un archivo que transformaba
   una vez sin la lista: cayó con el aviso.

   Cómo se cuida al vigía mismo:
   - **El umbral se mide contra `SCRYPT_COST`, no contra el costo chico**: cuenta la llamada que
     hace al menos la mitad del trabajo de la app (`isRealCostWork`, en `testing/real-cost.ts`).
     Subir el costo chico no lo apaga. La mitad porque toda operación con el costo de la app tiene
     una llamada así: transformar es una con todo el trabajo, y comparar hace el de hoy en una o
     dos (lo guardado y el relleno), y de dos que suman el total una es al menos la mitad. Con el
     formato viejo son 1/4 y 3/4. Comparar un hash viejo con el costo chico (1/4 del de hoy) ya no
     cuenta: es el costo de lo guardado, no el de la app.
   - Para leer `SCRYPT_COST` sin cargar `password-hash.ts`, el costo vive en `password-cost.ts`,
     que no importa nada, y `password-hash.ts` lo vuelve a exportar. Un módulo que carga el
     arranque de las pruebas queda guardado, y el `vi.mock` del costo chico ya no lo reemplazaría.
   - **Nada lo deja mudo sin dar rojo**: `password-hash.test.ts` transforma y compara con el costo
     de la app y exige que el contador suba, con `scrypt` y con `scryptSync`, y que el costo chico
     quede bajo el umbral. Si `password-hash.ts` dejara scrypt de `node:crypto` por otra cosa, esa
     prueba cae.
   - **Va primero en `setupFiles`**, antes del arranque de la compuerta de conexiones. Vitest corre
     los `afterAll` de los arranques al revés y deja de correr los que siguen apenas uno lanza:
     primero en la lista, el del vigía corre al final, y aunque falle la compuerta ya soltó su
     reserva y dio su informe. El guardia exige ese orden.
   - El contador se pone en cero arriba de todo en `real-cost-watch.ts`, que corre antes de cargar
     cada archivo, y no en un `beforeAll`: así cuenta también lo que se transforma al cargarlo.

   `src/ops/reset-link.test.ts` pasa al costo chico. Transformaba 14 veces en el proceso de la
   prueba, al crear personas y al restablecer; el comando, en el proceso hijo, no transforma. No
   miraba el costo ni el formato de lo guardado: eso lo prueba `password-storage` (bloque 2). Sus
   15 pruebas sumaban de 4,6 a 5,0 s sin carga y de 5,7 a 6,0 s con 8 quemadores; ahora 0,5 s y de
   1,0 a 1,2 s (3 corridas de cada una).

## Lo que no cubre

- Las prohibiciones del punto 5 leen el texto: no ven `account` pasado por otra variable
  (`const t = account`) ni sacado de un objeto (`schema.account`). Lo que sí cuidan es que el
  nombre no cambie con `as`. Tampoco miran fuera de `src` ni de los paquetes (`scripts/`,
  `deploy/`), que hoy no escriben contraseñas.
- `real-cost-watch` no ve un proceso hijo. Hoy los hijos que se lanzan en las pruebas no
  transforman (`reset-link`) o comprueban un hash guardado con el costo chico
  (`session-cap-processes`).
- `oidc.test.ts` › «confirmar dos veces a la vez deja un solo enlace» cayó por 5 s en el control, con carga 11. No es el costo del hash: el archivo ya usaba el chico, y la prueba tarda
  23 ms sin carga y de 62 a 77 ms con 8 quemadores (3 corridas de cada una). Tres entradas a la vez
  de la misma persona se esperan entre sí (ADR 0112), y con la suite al lado algo las deja
  esperando más de 5 s. Queda en otro cambio.
- Las otras pruebas que otro cambio nombra (`query-cache-stale`, `redis.test.ts` y las demás) no se
  miraron aquí.
