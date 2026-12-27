# 0085. El tope de la cola se mide por el máximo a la vez, no por cuántas terminan en una llamada

Fecha: 2026-11-21. Estado: aceptada, revisada.

## Qué pasó

La prueba "varias a la vez sobre una conexión con tope 2 nunca pasan del tope"
(`query-jobs.test.ts`) falló con `expected 3 to be 2` cuando la máquina estaba cargada. Se temió un
defecto del tope de la cola (ADR 0034).

## Qué era

**Era de la prueba, no del tope.** La prueba lanzaba cinco consultas en una misma llamada y
afirmaba que `succeeded` valía exactamente 2 y `waiting` 3. Pero ese número no es lo que promete
el tope. El tope promete que nunca hay más de 2 lugares `running` a la vez en la conexión, y eso
lo garantiza la base: `acquireSlot` toma el lugar en una transacción corta bajo
`select … for update` de la fila de la conexión (`query-slots.ts`), cuenta los `running` y recién
ahí inserta. Nada depende del orden de los eventos.

Las cinco consultas de una llamada corren a la vez (`Promise.all` en `runQueryJobs`), cada una por
su camino. Si una de las dos primeras termina y suelta su lugar antes de que una tercera llegue a
pedir el suyo, la tercera lo encuentra libre y también termina en esa misma llamada: 3 de 2, sin
que ninguna vez hubiera más de 2 corriendo. En una máquina rápida las cinco piden su lugar casi al
mismo tiempo y salen 2 y 3; con la máquina lenta se escalonan y salen 3, 4 o 5.

## Cómo se comprobó

- Un vigilante en la base de la prueba (un disparador sobre `query_slot` que, a cada cambio, anota
  el máximo de lugares `running` de esa conexión): el pico fue 2 o menos en todas las corridas, 32
  de ellas con la CPU cargada a propósito (24 procesos de bucle propios, detenidos por su número).
- La reproducción a propósito: tres de las cinco consultas esperan, por un hecho (las dos primeras
  ya cerraron) y no por un plazo, antes de pedir su lugar. Resultado: más de 2 terminan en la misma
  llamada y el pico sigue en 2. Es exactamente el "3 de 2", hecho a la fuerza.

## Decisión

1. La prueba del tope afirma el pico del vigilante (`≤ 2` y `> 0`) y que las cinco terminan a
   fin de cuentas. No afirma cuántas terminan en una llamada. El vigilante no usa ningún plazo.
   (La revisión volvió a afirmar el 2 y el 3 exactos, reteniendo en la fuente a las que toman
   lugar: ver "Cambios de la revisión".)
2. Se agrega la prueba escalonada, que hace con un hecho lo que la máquina lenta hace con el reloj.
3. El código de la cola no cambia: el tope ya estaba garantizado por la base.
4. Las pruebas de `account.test.ts` pagan una clave con hash lento a propósito, hasta 2,3 s solas;
   con la máquina cargada pasaban de los 5 s. Llevan `{ timeout: 30_000 }` por `describe`, como
   manda el ADR 0042 (punto 2) y como ya hace `auth.test.ts`.

## Para las tareas que siguen

- Una prueba que quiere comprobar un tope, un orden o "nunca más de N" no cuenta lo que devolvió
  una llamada suelta: cuántas terminan en una llamada depende de la velocidad. O retiene a las
  que tomaron lugar hasta haber mirado (la compuerta `withGate` de `query-jobs.test.ts`), y
  entonces lo que se afirma es exacto, o mide el máximo con el vigilante.
- El vigilante (`installSlotWatcher`) se puede copiar, pero entero: los que anotan van en fila
  con su propio candado. Un disparador que solo cuenta ve lo confirmado y lo suyo, y anota de
  menos justo cuando dos toman lugar a la vez (ver "Cambios de la revisión").
- Para forzar un orden que la máquina lenta produce sola, esperar un hecho (`until` sobre la
  base), no un plazo corto. Y que sea el hecho correcto: una consulta se cierra y después suelta
  su lugar, en dos escrituras. Quien va a mirar los lugares espera las dos.
- Un plazo propio de 30 s es para una prueba que hace un trabajo lento a propósito (ADR 0042,
  punto 2). Si la prueba falla a veces sin ese trabajo, se busca la causa.

## Cambios de la revisión (2026-11-21)

Otra sesión revisó el cambio desde cero, rompiendo a propósito lo que cada prueba cuida. La
conclusión se sostiene: el "3 de 2" era de la prueba. Se leyó cada camino que toma o suelta un
lugar (tomar, esperar turno, cancelar, vencer, la llamada que muere, la que se retoma, soltar dos
veces) y no hay un orden que deje tres lugares tomados con tope 2: todo cambio a `running` pasa
por `step`, bajo el candado de la conexión, y lo demás solo borra filas o acorta su vencimiento.
Lo que sí cambió, todo en `query-jobs.test.ts`:

1. **El vigilante anotaba de menos justo cuando el tope falla.** Contaba los lugares con la vista
   de su propia transacción, y una transacción no ve lo que otra todavía no confirmó: dos lugares
   tomados a la vez sin candado quedaban anotados como 1. Las 32 corridas con pico de 2 o menos no
   podían mostrar la falla que se temía. Ahora los que anotan van en fila, con un candado propio
   por conexión que dura hasta confirmar, y el vigilante tiene su prueba: dos transacciones toman
   lugar sin verse y tiene que anotar 2. Con el vigilante de antes esa prueba da `expected 1 to
   be 2`.
2. **Sin el candado de la conexión, las dos pruebas del tope podían dar verde.** Quitando el
   `for update` de `query-slots.ts`: verde 6 de 6 en una tanda y 4 de 10 en otra. Las cinco
   consultas llegaban a pedir lugar con unos milisegundos de diferencia y se ponían en fila solas.
   La prueba del tope ahora hace dos cosas. Las cinco piden su lugar juntas (ninguna pasa hasta
   que llegaron todas). Y las que toman lugar quedan retenidas en la fuente hasta que la prueba
   miró: con eso se espera un hecho (cada una está retenida o volvió a la cola) y se afirma lo
   exacto, como antes: 2 corriendo, 3 en la cola, `succeeded: 2` y `waiting: 3`. Ya no
   depende de la máquina, porque las dos primeras no sueltan su lugar hasta que las otras tres ya
   se fueron. Comprobado: sin el candado, rojo 15 de 15 (lo anota el vigilante, en esa llamada o
   en las que siguen); con tope 3, rojo; con la cola sin mirar el tope propio de la conexión,
   rojo (4 corriendo). `query-slots.test.ts` ya cuidaba el candado por su lado (rojo 10 de 10 sin
   él).
3. **La prueba escalonada dependía de cuál escritura ganaba.** `finish` cierra la consulta y
   después suelta su lugar: son dos escrituras. Las tardías esperaban solo el cierre, y si
   llegaban antes de que el lugar se soltara no encontraban lugar y la prueba fallaba con
   `expected 2 to be greater than 2`. Ahora esperan los dos hechos, y la prueba hace lento el
   soltar a propósito (un disparador que espera 0,1 s antes de borrar el lugar): con la espera de
   antes falla siempre; con la de ahora pasa.
4. **"Con proceso residente también" tenía esa misma carrera, y más plazo no la quitaba.** La
   prueba esperaba el cierre y enseguida exigía que no quedara ningún lugar. Con el soltar lento
   falla siempre con `expected [ … ] to have a length of +0 but got 1`, con 5 s o con 25 s de
   espera. Ahora espera los dos hechos. El issue decía que falló 1 de 3 corrida sola. Que esa
   falla haya sido esta carrera es lo más probable, pero no está probado: no se logró reproducir
   la falla natural (0 de 30 sola y 0 de 20 con 36 procesos de carga) y la causa se demostró
   provocándola. Si era otra cosa, la prueba vuelve a fallar a veces, con el plazo de 5 s.
5. **Plazos que se quitaron.** Los 30 s del `describe` de los plazos del conductor, los
   30 s de "un tiempo máximo corto la corta" y de "una consulta larga dura más que el tiempo de
   una petición", y los 25 s de la espera del proceso residente. No eran holgura para un trabajo
   lento (ADR 0042, punto 2): con 60 procesos ocupando la máquina (carga de 81 en 12 núcleos)
   esas pruebas tardan 1,3 s como máximo. Y aflojaban una comprobación: las pruebas
   dicen que el tope de cuánto tarda en cerrar una consulta con plazo de 1 s es el de Vitest.
   Este punto no lleva una prueba que dé rojo: lo respaldan las mediciones.
6. **Lo que se dejó.** Los 30 s de `account.test.ts` sí son holgura para el hash lento: con esa
   misma carga dos de sus pruebas tardaron 6,6 s y 5,2 s. Ninguna comprobación del archivo cambió.
7. **El plazo de 1 s del producto.** Las pruebas necesitan llegar a la llamada colgada
   antes de que se cumpla el segundo. Solas llegan en 7 a 71 ms; con 60 procesos de carga, en 31
   a 117 ms. Queda como riesgo anotado, no como falla: haría falta una máquina unas ocho veces
   más lenta que esa. La falla "por un plazo de 1 s" que nombra el issue sigue sin identificar.

Corridas de la versión revisada: `query-jobs.test.ts`, `account.test.ts` y `query-slots.test.ts`
(84 pruebas) 20 de 20 con 36 procesos propios ocupando la máquina (carga de 56 a 85 en 12
núcleos), detenidos por su número. Con la suite entera de `apps/web` corriendo a la vez sobre la
misma base, las pruebas a las que se les quitó el plazo tardaron 1,3 s como máximo.
