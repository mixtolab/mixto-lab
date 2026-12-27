# 0124. Cómo se mide cada criterio de aceptación de F1

Fecha: 2026-11-23. Estado: en main, sin revisar. Tarea 21 de F1, en modo preparación (N2). No
cierra otro cambio: deja las herramientas y las cifras provisionales; la medición que cuenta se hace al final,
con el código terminado. No toca rutas sensibles. Lo marcado como propuesta no estaba pedido.

## Qué se decidió

La tarea 21 mide los once criterios de aceptación del registro interno sobre el código terminado y va al
final. Faltan trabajos que cambian justo lo que se mide, así que se
adelantó lo que no depende de ellos: cómo se mide cada criterio, con las herramientas listas, para que al
final solo quede correrlas y anotar. El detalle por criterio está en
el registro interno; aquí van las decisiones.

### 1. Lo que depende del reloj va en los guiones, no en la suite

Ninguna prueba de la suite espera ni mide un plazo. Lo que se juzga con milisegundos (la respuesta desde
caché, el costo del motor, los cuadros de la grilla) va en guiones de medición que se corren a mano
(`pnpm --filter @mixto/web medir:f1`). A la suite entran solo comprobaciones que no dependen del reloj:
las filas que la grilla pone en el árbol, que cada acción de auditoría se nombre en una prueba, que ningún
conector traiga interfaz, y el plan de las corridas por adaptador de caché.

### 2. Toda cifra, dentro del turno y con tres corridas

Una medición corre dentro del turno del control local (`lockf -k ~/.mixto/ci-local.turno ...`): fuera de
él, otro hilo puede estar cargando la máquina. Cada medición se repite en 3 corridas de 100 repeticiones
(`MEDIR_CORRIDAS`, `MEDIR_REPETICIONES` para depurar) y la cifra que se anota es **la mediana de los
percentiles 95 de las corridas**. Cada salida lleva la fecha, la revisión de git, la máquina y la carga del
equipo al empezar y al terminar; si la carga pasó de la mitad de los núcleos, la salida dice que las
cifras no valen. Todo corre en su propia base y en un puerto que pide el sistema, nunca en los de los
recorridos (`e2e/env.ts`).

### 3. Qué es cada cifra de "Velocidad"

- **Respuesta desde caché (p95 < 100 ms "en el servidor").** Es el tiempo de respuesta HTTP de la ruta de
  ejecutar un dataset publicado con política por duración, medido desde la misma máquina, con una persona,
  después de comprobar que la respuesta sale de la caché (`origin: "cache"`) y trae todas sus filas. Incluye
  la sesión, los permisos y leer la caché; no incluye red. Se juzga en 1.000 filas (**propuesta**: el plan
  no dice cuántas); 100 y 100.000 filas y 10 y 100 personas a la vez van como dato.
- **Costo propio del motor (< 50 ms, descontando la fuente).** Medición en proceso (`e2e/medir-motor.ts`)
  con lo de verdad menos la fuente: la base de la app, los lugares, el historial, los permisos y la
  política "sin caché". Lo único inventado es la fuente (en memoria, datos inventados) y se mide el tiempo
  que pasa dentro de ella: abrir, ejecutar, leer cada tanda y cerrar. Costo del motor = `runQuery` entero
  menos eso. Se juzga en 1.000 filas, por el dataset publicado; la consulta suelta y los tamaños de 10 y
  10.000 filas van como dato. Por HTTP se mide aparte, como dato, no como criterio.
- **"Sin trabarse" con 100.000 filas** (la regla es del equipo, 23-nov-2026, con la carga incluida):
  1. como máximo **200 filas en el árbol** de la página con 100.000 cargadas, en cualquier posición y con
     ventanas muy altas: es determinista y va como **prueba** (`results-grid-100k.test.tsx`);
  2. al desplazarse, el **cuadro p95 ≤ 33 ms** (dos cuadros a 60 Hz; 50 ms serían 20 cuadros por segundo);
  3. **ninguna tarea del navegador de más de 100 ms** (responder a la persona en menos de 100 ms), mientras
     se desplaza **y mientras llegan y se dibujan las 100.000 filas**: una grilla que se congela al recibir
     el resultado también está trabada. De la llegada se anota además el tiempo hasta las primeras filas.
     Los puntos 2 y 3 se miden en Chromium (`e2e/medir-vara-f1.ts`). Un control comprueba que el observador de
     tareas largas ve una tarea de 150 ms puesta a propósito; si no la ve, la medición se detiene en vez de
     anotar ceros. El navegador avisa las tareas de 50 ms o más, que alcanza para juzgar las de 100 ms.

### 4. La comparación con F0 es de método, no de cifras

F0 se midió en una máquina de la nube de 4 núcleos y 16 GB; esta medición, en el Mac del control local.
Los valores absolutos **no se comparan**. Lo que se conserva es el método (la app construida y servida
desde su salida `standalone`, una instancia, cliente en la misma máquina, 100 repeticiones, mediana y p95
por rango más cercano) y se repiten las pantallas del armazón de F0 en la misma corrida, para tener "el F0
de hoy" en esta máquina.

### 5. Portabilidad: la matriz ahora, la corrida completa al final

Una corrida de los recorridos levanta las instalaciones en modo servidor y, con S3, las de serverless. La
combinación del criterio (modo × adaptador de caché) es una de esas corridas con un adaptador distinto:
`scripts/recorridos-por-combinacion.mjs`. Hoy las instalaciones fijan `CACHE_DRIVER=postgres` en
`apps/web/e2e/env.ts` (archivo de otro cambio, que no se toca aquí): el guion **no corre** los demás adaptadores
mientras `env.ts` no lea `FLOWS_CACHE_DRIVER`, porque darían un verde que no dice nada. El cambio que hay
que hacer allí está en el propio guion (`ENV_TS_CHANGE`) y en "Queda abierto" del PR.

## Qué se supone, y qué pasa si falla

- **Que la fuente en memoria represente a una fuente real descontada.** Si una fuente real tardara
  distinto, no cambia el costo del motor: se descuenta lo que se mide dentro de ella. Si el conector
  dejara trabajo fuera de sus llamadas (por ejemplo, en un temporizador propio), ese tiempo se le cargaría
  al motor: la cifra sale más alta, nunca más baja. No se pierde ni se corrompe ningún dato: la medición
  corre en una base propia que borra al terminar.
- **Que el equipo esté quieto.** Si no lo está, la salida lo marca y las cifras no valen. Se repite.
- **Que el observador de tareas largas del navegador vea lo que pasa.** Lo comprueba su control; si
  Playwright dejara de dar el número de forma confiable, se dice en el documento, no se cambia por otro más
  fácil.

## Para las tareas que siguen

- Al cerrar F1 (tarea 21 completa): correr `pnpm --filter @mixto/web build` y, dentro del turno,
  `pnpm --filter @mixto/web medir:f1`, y anotar las cifras en el registro interno con la
  revisión de main. La lista de lo que se vuelve a medir y por qué está en ese documento.
- Quien cambie lo que se mide (la cola, el motor de consultas, la grilla de resultados, lo que cada petición
  hace antes de responder) puede volver a correr `medir:f1` para ver el efecto; si una cifra queda sobre su
  umbral, no se sube el umbral: se arregla la causa.
- Cuando entre otro cambio, sumar a `env.ts` lo que dice `ENV_TS_CHANGE` y correr
  `node scripts/recorridos-por-combinacion.mjs` (con `--comando="$HOME/.mixto/e2e-con-turno.sh"`).
- Una acción de auditoría nueva se suma a `AUDIT_ACTIONS` con su prueba: `audit-coverage.test.ts` da rojo
  si se queda sin ella.
- Un conector nuevo no trae `.tsx`, `.css` ni librerías de interfaz: `sin-interfaz-por-conector.test.mjs`
  da rojo.
