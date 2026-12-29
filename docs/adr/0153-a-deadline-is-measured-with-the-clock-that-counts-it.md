# 0153. El plazo de una consulta larga se comprueba con el reloj que lo cuenta

Fecha: 2026-11-25. Estado: aceptada, revisada. Arreglo (N3). Toca una
ruta sensible: cambia `query-jobs.test.ts`, que la fila «El motor, la caché y la cola» de
`sensitive-routes.md` cubre, con sus pruebas cambiadas (revisión).

## Contexto

La compuerta de la tarea 27 dio rojo una vez en «un `start` que contesta tarde…»: según las horas
de la fila, la consulta se cerró 20 ms antes de su plazo y la prueba admite 5 ms
(`expected 1795637702353 to be greater than or equal to 1795637702368`).

La prueba restaba `finished_at - deadline_at`. Las dos son del reloj de pared de Postgres
(`now()`), pero lo que pasa entre las dos lo cuenta otro reloj:

1. La cola escribe `deadline_at = now() + plazo` y la base devuelve cuánto queda.
2. El conductor arma su plazo después, con el reloj monótono de Node:
   `performance.now() + remainingMs`. En una fuente colgada lo único que corta es un `setTimeout`.
3. `finished_at` es el `now()` de la transacción que cierra.

Como el paso 2 empieza después que el 1, en tiempo real la consulta no puede cerrar antes de
`deadline_at` salvo que el temporizador venza antes de lo pedido. Para que las horas de la base
digan lo contrario, su reloj de pared tiene que avanzar menos que el tiempo real durante la
consulta. En el equipo de desarrollo, Postgres corre en la máquina virtual de Docker y Node fuera
de ella.

## Lo que se midió

Con Node 24.22.3 (`node -v`), Postgres 16 en Docker Desktop con motor 29.6.1 (`docker version`), en
macOS con 12 núcleos (`sysctl -n hw.ncpu`). Los guiones están al final, en «Cómo repetir». Son medidas
de relojes: repetir el comando no da las mismas cifras.

| Qué (guion)                                                                                                           | Resultado                                                                               |
| --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Avance de la base menos el de Node, en ventanas de 1 s, sin carga, 3 min (`relojes.mjs 180`)                          | de −3,25 a +3,97 ms (sin registro guardado; ver «Cambios de la revisión»)               |
| Lo mismo con la carga de la compuerta, durante 30 corridas de las pruebas del plazo (`relojes.mjs`)                   | de −4,94 a +4,92 ms                                                                     |
| 40 min seguidos, con lo que la máquina tuviera corriendo (`relojes.mjs 2400`): 20019 muestras, ida y vuelta ≤ 20,2 ms | **de −102,52 a +25,32 ms**; la base quedó atrasada más de 5 ms en 69 de 20009 ventanas  |
| En esos 40 min, la hora de la base menos la del equipo                                                                | entre −36,4 y +101,9 ms                                                                 |
| Otra tanda de 30 corridas con carga (4127 muestras)                                                                   | de −15,07 a +3,45 ms, y un salto de −14,5 ms entre dos muestras seguidas, a los 187,6 s |
| En esa tanda, reloj de pared del equipo menos el monótono de Node                                                     | de −14,7 a +2,6 ms                                                                      |
| `setTimeout` de 200 ms pedido tras 0 a 50 ms de trabajo síncrono, desde la lectura de un archivo (`temporizador.mjs`) | a lo más 0,59 ms antes de lo pedido (revisión, 4 corridas)                              |

**La causa.** El reloj de pared se corrige mientras la consulta corre, y el monótono no. En una de
las tandas, la base retrocedió 14,5 ms de golpe respecto de Node, y en la misma tanda el reloj de
pared del equipo se separó otro tanto del monótono: se lee como una corrección de la hora de la
máquina, que la de Docker también recibe. Es del orden de la falla (20 ms antes del plazo).
En los 40 min hubo desvíos mayores: no se puede contar con que dos relojes de pared digan lo mismo.

**Hasta dónde está probado.** El salto se vio en las medidas, no en la corrida que falló, y la falla
no se volvió a dar en una tanda de 30 corridas con carga con el archivo de prueba que tenía `main`.
Que aquella corrida cruzó una corrección así se concluye de tres cosas: el temporizador de Node no se
adelantó más de 0,59 ms en las medidas; el producto arma su plazo después de que la base fijó el suyo; y moviendo a
propósito el reloj de la base mientras la consulta corre, la comprobación vieja da el mismo error con
el producto sin cambios. De dónde sale la corrección en macOS no se averiguó.

## Decisión

1. **El producto no cambia: no corta antes.** Una duración dentro de un proceso se cuenta con un
   reloj monótono, que ninguna corrección de hora mueve. `deadline_at` sigue siendo de la base,
   porque es lo que comparten las llamadas y las instancias: cada llamada lee de ella cuánto queda y
   lo cuenta con su reloj.
2. **La prueba mide con ese mismo reloj** (`expectEndedByDeadline`), y mide un tramo que queda dentro
   del que medían las horas de la base:
   - **inicio:** cuando contesta el `update` que fija `deadline_at`. Es después de que la base fijó el
     plazo y antes de que el conductor arme el suyo, así que un producto correcto no puede dar menos;
   - **final:** lo que pase primero de dos cosas. Una, que se active la señal de la llamada colgada
     (`estimate`, `start` o `check`): `withinTime` la activa dentro de su temporizador, antes de
     detener la fuente y de cerrar. En el producto de hoy es la que llega primero: `runQuery` no pone
     otro plazo alrededor del conductor (el de `executeQuery` corre cuando el conductor ya entregó la
     sesión). La otra, que se pida la transacción que cierra la consulta, antes de que la base ponga
     `finished_at`: así un producto que cerrara por otro camino tampoco se escapa.

   Con el reloj de la base quieto y el plazo entero por delante (el caso de estas pruebas), lo nuevo
   menos el plazo nunca es más que `finished_at − deadline_at`: **lo que la comprobación vieja habría
   rechazado, la nueva también**, en cuándo dejó de esperar y cerró. No depende de cuánto tarde la
   máquina, sino del orden de los hechos. El margen sigue en 5 ms. La hora que guarda el cierre no la
   lee: la cuida el caso del reloj quieto del punto 3 (revisión).

3. **Tres casos mueven el reloj de la base:** 20 s atrás, 20 s adelante, y quieto en el plazo (este,
   de la revisión). Un `now()` propio va en un
   esquema que solo unas conexiones tienen primero en su `search_path`, y lo corre un disparador de la
   base en la misma sentencia que fija `deadline_at`: la prueba no compite con el plazo para moverlo.
   Comprueban además que las horas de la base sí se movieron. Con el reloj quieto, la hora de cierre
   guardada tiene que ser el plazo mismo: es la única comparación de horas de la base que no cruza
   una corrección del reloj, porque el reloj no avanza.

**Descartado:**

- Que el conductor, al vencer su temporizador, pregunte a la base si ya es la hora y siga esperando
  si no. Haría depender la espera de un reloj de pared: si la base atrasa una hora, la consulta
  espera una hora de más.
- Subir el margen: un salto más grande volvería a fallar.
- Marcar el inicio antes del `update` y el final en el registro `query.job.failed` (la primera versión
  de esta rama). Incluía la preparación y todo el cierre: era más floja que la comprobación vieja.

## Supuestos

- El temporizador de Node no vence más de 5 ms antes de lo pedido. Si fallara, las pruebas del plazo
  darían rojo; no toca datos.
- La preparación de la consulta tarda menos que el plazo de 1 s, así que alguna llamada llega a
  quedar colgada. Si tarda más, `withinTime` falla sin hacer la llamada, no hay señal que activar y
  la prueba da rojo (`expected NaN`), nunca verde. Provocado con una pausa de 1100 ms al abrir la
  sesión (comando abajo). No toca datos.
- El inicio se anota envolviendo `execute` del `update`: en la versión de drizzle de este repo,
  esperar la consulta lo llama, y `where` y `returning` devuelven el mismo objeto. Si cambia, no hay
  marca y la prueba da rojo (`expected NaN`). Provocado (comando abajo).
- La consulta se cierra con una transacción de `deps.db` que escribe `finishedAt`. Si deja de ser
  así, no hay marca de cierre y la prueba da rojo (`expected NaN`). Provocado quitando la marca.
- En Postgres, una función `now()` de un esquema puesto antes de `pg_catalog` en `search_path`
  reemplaza a la de fábrica en las consultas sin esquema. Lo comprueba la propia prueba: si no fuera
  así, las horas de la base no se moverían y daría rojo.

## Consecuencias

La comprobación ve que el producto corte antes cuando el adelanto es mayor que el margen más lo que
va desde la respuesta del `update` hasta que el conductor arma su plazo (ahí se lee quién pidió).

Con el plazo del conductor adelantado a propósito en `query-jobs.ts`, de las 10 pruebas del grupo
(9 miden el plazo; la de cancelar, no):

| Adelanto | Comprobación nueva | Comprobación vieja                                                          |
| -------- | ------------------ | --------------------------------------------------------------------------- |
| 100 ms   | rojo en las 9      | rojo en 7, todas entre esas 9; una es «atrasa», roja también sin tocar nada |
| 500 ms   | rojo en las 9      | rojo en 8, todas entre esas 9; deja en verde «adelanta» (revisión)          |

Con un producto que deja de esperar 100 ms antes **por otro camino**, activa la señal después, a su
hora, y tarda en volver (`otro-camino.py`, abajo): mirando solo la señal, las 10 quedan en verde; con
la marca del cierre, rojo en 8. Por eso el final son las dos.

Con 100 ms en el plazo del conductor, la vieja deja en verde el caso del reloj adelantado y el de la fuente que tampoco contesta
al detener: sus 200 ms de gracia quedaban dentro de lo medido.

## Para las tareas que siguen

- Para comprobar una duración, restar dos lecturas del reloj que la cuenta. No restar horas de la
  base para saber cuánto esperó un proceso, ni mezclar `Date.now()` con horas guardadas.
- `expectEndedByDeadline` supone la primera llamada con lugar, con el plazo entero por delante. Una
  prueba de una consulta que sigue en otra llamada espera menos que el plazo entero y tiene que
  comparar con lo que quedaba.
- Entre llamadas, lo que queda del plazo sale del reloj de pared de la base: si ese reloj se corrige,
  el plazo de una consulta que sigue en otra llamada se alarga o se acorta en lo mismo. Es lo que
  cuesta tener un reloj común a las instancias.

## Cómo repetir

Todo, desde la raíz del repo, con el entorno de pruebas puesto (`TEST_DATABASE_URL`) y después de
`pnpm install --frozen-lockfile` y `node scripts/generate-connectors.mjs apps/web`. Los guiones se
guardan fuera del repo.

Las pruebas del plazo, una corrida (`PLAZO`, en lo que sigue):

```sh
(cd apps/web && pnpm exec vitest run src/server/query-jobs.test.ts -t "el plazo del conductor" \
  --expect.requireAssertions=true --allowOnly=false --retry=0)
```

Las 30 corridas con la carga de la compuerta: `node con-carga.mjs bash treinta.sh`, donde
`treinta.sh` es `PLAZO` en un `for i in $(seq 30)`. Para la tanda de comparación se corrió con el
archivo de prueba de `main`. `con-carga.mjs`:

```js
// Corre un comando con la carga de la compuerta y la detiene al terminar.
import { spawn } from "node:child_process";
const { arrancarCarga } = await import(process.cwd() + "/scripts/compuerta/carga.mjs");
const [cmd, ...args] = process.argv.slice(2);
const carga = await arrancarCarga({ env: process.env });
console.log(`carga: ${carga.cuantos} procesos ${carga.pids.join(",")}`);
let code = 1;
try {
  code = await new Promise((res) =>
    spawn(cmd, args, { stdio: "inherit" }).on("exit", (c) => res(c ?? 1)),
  );
} finally {
  console.log(`carga entera hasta el final: ${carga.entera()}`);
  carga.detener();
  await new Promise((r) => setTimeout(r, 500));
  const vivos = carga.pids.filter((p) => {
    try {
      process.kill(p, 0);
      return true;
    } catch {
      return false;
    }
  });
  console.log(`procesos de carga vivos al salir: ${vivos.length}`);
}
process.exit(code);
```

Relojes (`node relojes.mjs <segundos>`; durante una tanda, hasta que exista el archivo de `PARAR`):

```js
// Mide el reloj de Postgres (clock_timestamp) contra el reloj monótono y el de pared de Node.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(process.cwd() + "/packages/db/package.json");
const { Client } = require("pg");
const seconds = Number(process.argv[2] ?? 180);
const c = new Client({ connectionString: process.env.TEST_DATABASE_URL });
await c.connect();
async function sample() {
  let best;
  for (let i = 0; i < 5; i++) {
    const a = performance.now();
    const w = Date.now();
    const r = await c.query("select (extract(epoch from clock_timestamp())*1000)::float8 as t");
    const b = performance.now();
    const rtt = b - a;
    if (!best || rtt < best.rtt)
      best = { rtt, mono: (a + b) / 2, wall: w + rtt / 2, db: r.rows[0].t };
  }
  return best;
}
const all = [];
const end = performance.now() + seconds * 1000;
const stop = () => process.env.PARAR && existsSync(process.env.PARAR);
while (performance.now() < end && !stop()) {
  all.push(await sample());
  await new Promise((r) => setTimeout(r, 100));
}
await c.end();
const rel = all.map((s) => s.db - s.mono);
const wallRel = all.map((s) => s.db - s.wall);
const hostRel = all.map((s) => s.wall - s.mono);
const range = (v) =>
  `min=${Math.min(...v).toFixed(1)} max=${Math.max(...v).toFixed(1)} rango=${(Math.max(...v) - Math.min(...v)).toFixed(1)}`;
console.log(`muestras=${all.length} rtt_max=${Math.max(...all.map((s) => s.rtt)).toFixed(1)}ms`);
console.log("db - monotono de Node (relativo):", range(rel.map((v) => v - rel[0])));
console.log("db - pared del equipo (absoluto):", range(wallRel));
console.log(
  "pared del equipo - monotono de Node (relativo):",
  range(hostRel.map((v) => v - hostRel[0])),
);
// Ventanas de ~1 s: cuánto avanzó la base menos cuánto avanzó el monótono de Node.
const diffs = [];
for (let i = 0, j = 0; i < all.length; i++) {
  while (j < all.length && all[j].mono - all[i].mono < 1000) j++;
  if (j >= all.length) break;
  diffs.push(all[j].db - all[i].db - (all[j].mono - all[i].mono));
}
const sorted = [...diffs].sort((a, b) => a - b);
const q = (p) => sorted[Math.floor(p * (sorted.length - 1))].toFixed(2);
console.log(
  `ventanas de 1 s (avance base - avance Node), ms: min=${q(0)} p01=${q(0.01)} p50=${q(0.5)} p99=${q(0.99)} max=${q(1)}`,
);
console.log(
  `ventanas con la base atrasada más de 5 ms: ${diffs.filter((d) => d < -5).length} de ${diffs.length}`,
);
// Saltos entre muestras seguidas.
const steps = [];
for (let i = 1; i < all.length; i++) {
  const d = rel[i] - rel[i - 1];
  if (Math.abs(d) > 4)
    steps.push(`t=${((all[i].mono - all[0].mono) / 1000).toFixed(1)}s salto=${d.toFixed(1)}ms`);
}
console.log(`saltos > 4 ms entre muestras seguidas: ${steps.length}`);
console.log(steps.slice(0, 40).join("\n"));
```

El temporizador (`node temporizador.mjs`):

```js
import { readFile } from "node:fs";
for (const busy of [0, 5, 20, 50]) {
  const early = [];
  for (let i = 0; i < 5; i++) {
    await new Promise((done) => readFile(new URL(import.meta.url), done));
    for (const end = performance.now() + busy; performance.now() < end; );
    const asked = performance.now();
    await new Promise((done) => setTimeout(done, 200));
    early.push(performance.now() - asked - 200);
  }
  console.log(busy, Math.min(...early));
}
```

El plazo del conductor adelantado 100 ms (para 500, cambiar la cifra). Se corre `PLAZO` y se deshace
con `git checkout apps/web/src/server/query-jobs.ts`:

```sh
sed -i '' 's|performance.now() + time.remainingMs;|performance.now() + time.remainingMs - 100;|' \
  apps/web/src/server/query-jobs.ts
```

La comprobación vieja puesta de vuelta, sola o junto con lo anterior (`T` es
`apps/web/src/server/query-jobs.test.ts`). Sin tocar el producto da rojo solo «atrasa»
(`expected -19996 to be greater than or equal to -5`; los últimos dígitos cambian):

```sh
sed -i '' \
  -e 's|const waitedMs = .*;|const waitedMs = (row.finishedAt?.getTime() ?? 0) - (row.deadlineAt?.getTime() ?? Number.POSITIVE_INFINITY);|' \
  -e 's|expect(waitedMs).toBeGreaterThanOrEqual(max - 5);|expect(waitedMs).toBeGreaterThanOrEqual(-5);|' $T
```

El producto que cierra antes por otro camino: `python3 otro-camino.py`, `PLAZO`, y deshacer con
`git checkout apps/web/src/server/query-jobs.ts`. Para mirar solo la señal, además:
`sed -i '' 's|const endedAt = .*;|const endedAt = faults.cutAt ?? Number.NaN;|' $T`. `otro-camino.py`:

```py
p='apps/web/src/server/query-jobs.ts'
s=open(p).read()
def sub(old,new):
    global s
    assert s.count(old)==1,old
    s=s.replace(old,new)
# 1: deja de esperar 100 ms antes por otro camino; la señal de la llamada se activa después, a su hora.
sub('''    ): Promise<T> =>
      withinTime(
        time.totalMs,
        signal,
        (callSignal) => work({ signal: callSignal }),
        late,
        time.totalMs - left(),
      );
''','''    ): Promise<T> =>
      Promise.race([
        withinTime(
          time.totalMs,
          signal,
          (callSignal) => work({ signal: callSignal }),
          late,
          time.totalMs - left(),
        ),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(limitError("timeout", "time", time.totalMs)), left() - 100),
        ),
      ]);
''')
# 2: después de cerrar tarda 150 ms en volver, así la señal alcanza a activarse.
sub('''  wakeConnection(deps);
  if (closed.length === 0) {''','''  await new Promise((done) => setTimeout(done, 150));
  wakeConnection(deps);
  if (closed.length === 0) {''')
open(p,'w').write(s)
```

Los tres supuestos provocados, cada uno por separado (rojo en las 9):

```sh
sed -i '' 's|            if ("finishedAt" in values) closingAt ??= openedAt;|            if ("finishedAt" in values) closingAt = undefined;|' $T
sed -i '' 's|      const session = await inner.open(config, context);|      await new Promise((done) => setTimeout(done, 1100));\
&|' $T
sed -i '' 's|                grantedAt = performance.now();|                grantedAt = undefined;|' $T
```

## Cambios de la revisión

Revisó: Opus 5.5, esfuerzo alto (2026-11-25, sobre `85327b4`). No se encontró una forma de que el
producto cierre antes del plazo, la comprobación nueva quede en verde y la vieja lo ataje. Sí una de
que guarde una hora de cierre falsa: ese es el grave de la revisión, con su arreglo. Además cambian
cifras de este ADR que no se reproducían.

**El grave: la nueva dejó de leer la hora de cierre guardada.** La vieja comparaba `finished_at` con
`deadline_at`; la nueva mide la espera con el reloj de Node y solo miraba `finished_at` en los dos
casos del reloj corrido, por el signo y los 10 s. Con el producto cerrando a su hora pero guardando
`finished_at` 100 ms antes (`finishedAt: sql\`now() - interval '100 milliseconds'\``en`closedFields`), la nueva daba verde en las 10 y la vieja rojo en 7. Ninguna otra prueba lo atajaba:
`query-jobs`, `query-jobs-access`, `query-signal`y`query-cache-stale` (321 pruebas) en verde con esa
mutación. Volver a restar las dos horas del reloj de pared no es el arreglo: es la falla. El
arreglo es un tercer caso, con el reloj de la base quieto en el plazo (`fijo = new.deadline_at` en el
mismo disparador). Ahí la hora guardada tiene que ser el plazo mismo (`toBe(0)`), y ningún reloj se
corrige en medio porque no avanza. Con la mutación da rojo (`expected -100 to be +0`). Sin ella da
verde, y con el corte de 100 ms da rojo, junto con las otras 9.

**Nueva contra vieja.** Cada fila es una corrida de `PLAZO` con la mutación puesta, y cada mutación se
comprobó aplicada antes de correr. En todas, lo que la vieja da en rojo la nueva también lo da en rojo,
salvo «atrasa», que la vieja da en rojo sin tocar nada, y salvo la última fila, que es el grave.
Las filas son de antes del caso nuevo (10 pruebas):

| Mutación del producto                                          | Nueva                                                           | Vieja                               |
| -------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------- |
| ninguna                                                        | verde las 10                                                    | rojo solo «atrasa»                  |
| plazo del conductor 100 ms antes                               | rojo en 9                                                       | rojo en 7                           |
| plazo del conductor 500 ms antes                               | rojo en 9                                                       | rojo en 8 (verde «adelanta»)        |
| `otro-camino.py`                                               | rojo en 8                                                       | rojo en 7 (además verde «adelanta») |
| una carrera de 100 ms menos alrededor de `runQuery`, sin señal | rojo en 9                                                       | rojo en 9                           |
| fijar el plazo y leer lo que queda en dos sentencias           | rojo en «adelanta»                                              | rojo en «atrasa» y «adelanta»       |
| guardar `finished_at` 100 ms antes, cerrando a su hora         | verde las 10 (con el caso nuevo: rojo en «detiene en el plazo») | rojo en 7                           |

La de `runQuery` es otro camino que el de `otro-camino.py`: cierra la consulta antes sin activar
ninguna señal. Con solo la señal (`senal`), también da rojo en 9, porque la carrera deja la llamada
colgada hasta su hora. La de dos sentencias no adelanta el corte: con el reloj atrasado lee que queda
más tiempo, y `withinTime` no espera más que el plazo entero, así que «atrasa» queda en verde con
razón. Los tres supuestos provocados dan rojo en 9, como dice el ADR.

Los guiones: `mia.py` (las dos últimas mutaciones) y `fila.sh` (aplica, comprueba, corre y deshace) se
guardan fuera del repo; son `sed` y reemplazos de una sola aparición como los de «Cómo repetir».

**Las 30 con carga**, repetidas por la revisión sobre `85327b4` con `con-carga.mjs`, dentro del turno:
30 de 30 en verde, la carga entera hasta el final, 0 procesos vivos al salir. Con el caso nuevo, otra vez sobre `db73af1`: 30 de 30, con 11 pruebas en cada una.

**Cifras corregidas** (eran falsas o no se habían corrido):

- El temporizador: `temporizador.mjs`, 4 veces, dio en 3 un vencimiento antes de lo pedido, de hasta
  0,59 ms. Decía «nunca venció antes». Se lee como el redondeo de Node al milisegundo, aunque eso no
  se midió. Queda dentro del margen de 5 ms, que ya lo dice. La conclusión de «Hasta dónde está probado» sigue: 20 ms no salen de ahí.
- La fila de 500 ms con la vieja decía «no se corrió»: da rojo en 8.
- La cabecera decía «en main, sin revisar» y «No toca rutas sensibles». No estaba en main, y la prueba
  cambiada de `query-jobs.test.ts` está en la fila «El motor, la caché y la cola» de
  `sensitive-routes.md`, que cubre sus pruebas cambiadas. El cuerpo del PR y la entrada de la bitácora
  también lo decían; se corrigieron después de la revisión.

**La fila sin carga.** No tiene registro guardado, y la revisión no pudo repetirla sin carga porque
la máquina es compartida. Por eso se deja con su aviso y no se corrige, como sí se corrigió la del
temporizador: esa afirmaba «nunca», y la repetición lo desmintió en las mismas condiciones.
`relojes.mjs 180`, con la máquina compartida: ventanas de 1 s de
−0,59 a +57,75 ms, con un salto de +57,8 ms a los 48,8 s, y el reloj de pared del equipo se separó del
monótono lo mismo (+60,8). No da las cifras del constructor (−3,25 a +3,97), como avisa la tabla, pero
muestra otra vez la causa: el reloj de pared del equipo se corrige, la base lo sigue, y el monótono no.

**Queda abierto, para issue.** `query-jobs.ts:1680` decide rendirse con `Date.now()` de la app contra
`created_at` de la base (clase K15). Provocado con una prueba temporal, que no quedó: con la conexión
ocupada y el reloj de la app 61 s adelante (`jobTimeoutMs` de 60 s), una consulta recién pedida falla
como `connection_busy` en su primer intento. Con un desfase menor, se rinde antes o después en lo
mismo. Lo robusto es decidirlo en la base, con `now() - created_at`.
