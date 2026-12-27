/**
 * El vigilante de P4 (ADR 0114, con el cambio del ADR 0118, segunda ronda). Juzga, después de la
 * corrida, cada toma de la cola de consultas largas y cada lugar entregado, con el historial que dejan
 * los disparadores de `world.ts`. La referencia sale del texto de P4, no del código que vigila:
 *
 * - (a) "en la cola de una conexión, el siguiente que recibe lugar es el que lleva menos lugares de
 *   su persona en esa conexión, y si empatan, el que llegó primero";
 * - "la cola de consultas largas se toma por turnos entre personas, no por llegada", salvo la
 *   excepción del 0118: la activa de la señal va primero, y quien llega después espera a lo más una
 *   llamada. No se exime nada más.
 *
 * Lo difícil es saber qué veía la transacción juzgada cuando decidió: lee en varias sentencias, y el
 * disparador anota en otra, más tarde. El vigilante solo marca lo que puede demostrar:
 *
 * - G, la foto de la última fila del historial anotada antes de que empezara la transacción juzgada
 *   (reloj menor que su `now()`), es anterior a todo lo que esa transacción leyó. Lo que escribió una
 *   transacción visible en G, lo vio.
 * - Lo que escribió una transacción que no es visible en G y que recibió su número antes que la
 *   juzgada pudo verse o no, o tener el candado de su fila cuando la juzgada la saltó: lo que toca queda
 *   fuera del juicio (`concurrent`). Eso cubre otra toma a la vez, el adelanto de `run_after` de la
 *   prueba y un lugar que se soltó a la vez. El orden es el de los números, no un reloj: Postgres los
 *   asigna de a uno, en la primera escritura o el primer candado de cada transacción.
 *
 * Supuestos (los dice el PR): el reloj del servidor no retrocede durante la corrida (de él sale cuál es
 * G, y nada más; si retrocede, se nota sin reloj y la prueba falla con eso: `clockWentBack`), quien escribe la consulta de otra persona recibe su número al tomar su candado (la
 * cola toma de a una, y la prueba adelanta `run_after` de a una), y lo que no deja versión no cambió nada
 * que importe. El vigilante no ve una
 * transacción que se deshace ni un candado sobre una fila que no se llega a escribir (`skip locked`
 * salta esa fila, y aquí no queda por qué). Si fallan, el vigilante puede dar un rojo falso; nunca se
 * pierden ni se corrompen datos. Por eso un salto trae su historial (`explainTurnSkip`).
 */
import type { Database } from "@mixto/db";
import { sql } from "drizzle-orm";

// ── Fotos de transacciones ─────────────────────────────────────────────────────────────

export interface Snap {
  xmin: bigint;
  xmax: bigint;
  xip: ReadonlySet<bigint>;
}

/** `xmin:xmax:xip,xip,...`, el texto de un `pg_snapshot`. */
export function parseSnap(text: string): Snap {
  const [xmin = "0", xmax = "0", xip = ""] = text.split(":");
  return {
    xmin: BigInt(xmin),
    xmax: BigInt(xmax),
    xip: new Set(
      xip
        .split(",")
        .filter((each) => each !== "")
        .map(BigInt),
    ),
  };
}

/** Si la foto ve lo que escribió `xid` (ya confirmada cuando se sacó la foto). */
export function sees(snap: Snap, xid: bigint): boolean {
  return xid < snap.xmin || (xid < snap.xmax && !snap.xip.has(xid));
}

interface Stamp {
  seq: number;
  xid: bigint;
  snap: Snap;
  /** `now()` de la transacción que escribió, en microsegundos. */
  txNow: bigint;
  /** `clock_timestamp()` al anotar, en microsegundos. */
  clock: bigint;
}

export interface JobVersion extends Stamp {
  jobId: string;
  userId: string;
  connectionId: string;
  refresh: boolean;
  status: string;
  runAfter: bigint;
  leaseUntil: bigint | null;
  claimedAt: bigint | null;
}

export interface SlotVersion extends Stamp {
  op: "I" | "U" | "D";
  slotId: string;
  connectionId: string;
  userId: string;
  background: boolean;
  state: string;
  createdAt: bigint;
  expiresAt: bigint;
  maxConcurrent: number;
  maxPerPerson: number;
  /**
   * La versión de la señal que leyó la transacción que escribió el lugar (`whole:<n>,async:<n>`, o
   * `none` sin filas); `null` si no la leyó.
   */
  seen: string | null;
}

export interface SignalVersion extends Stamp {
  family: string;
  members: string[];
  lastGranted: boolean;
}

export interface WatchHistory {
  jobs: JobVersion[];
  slots: SlotVersion[];
  signals: SignalVersion[];
}

/** La foto G de una transacción que empezó en `txNow`: la última anotada antes. */
function photoBefore(stamps: readonly Stamp[], txNow: bigint): Stamp | undefined {
  // `stamps` va ordenado por reloj.
  let lo = 0;
  let hi = stamps.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((stamps[mid] as Stamp).clock < txNow) lo = mid + 1;
    else hi = mid;
  }
  return lo === 0 ? undefined : stamps[lo - 1];
}

/**
 * Si lo que escribió `xid` estaba confirmado cuando se anotó `g`. La foto de una transacción no lista
 * a la propia entre las que siguen en curso: lo que escribió `g` mismo no estaba confirmado todavía.
 */
function seenBy(g: Stamp, xid: bigint): boolean {
  return xid !== g.xid && sees(g.snap, xid);
}

/** Lo que se anota de una versión cuando el reloj retrocedió: dónde mirar en el historial. */
export interface ClockBack {
  /** La versión juzgada y su foto G, con su número, su foto, su `now()` y su reloj. */
  judged: string;
  g: string;
}

const describeStamp = (stamp: Stamp): string =>
  `seq ${stamp.seq}, xid ${stamp.xid}, foto ${stamp.snap.xmin}:${stamp.snap.xmax}:` +
  `${[...stamp.snap.xip].join(",")}, now() ${stamp.txNow}, reloj ${stamp.clock}`;

/**
 * Si el reloj del servidor retrocedió entre G y la juzgada, sin mirar el reloj. G se elige por el reloj
 * (anotada antes de que la juzgada empezara). Con el reloj bien, todo lo que G ve terminó antes de que la
 * juzgada empezara, así que tiene número menor que el de la juzgada, que lo recibe después de empezar; y
 * el número de G también es menor. Si G tiene número mayor, o ve terminada una transacción con número
 * mayor o igual (el `xmax` de su foto es la última terminada más uno), G es posterior a la juzgada aunque
 * su reloj diga lo contrario: el reloj retrocedió. Con el reloj bien nunca da verdadero.
 */
function clockWentBack(g: Stamp, judged: Stamp): boolean {
  return g.xid > judged.xid || g.snap.xmax > judged.xid;
}

/**
 * Si lo escribió una transacción a la vez que la juzgada: G no lo ve, y esa transacción recibió su número
 * antes que la juzgada. Pudo verla la juzgada o no, y pudo tener el candado de la fila cuando la juzgada
 * pasó por ella.
 *
 * El orden sale de los números, no de un reloj: Postgres los asigna de a uno, cuando la transacción
 * escribe o toma un candado por primera vez. La toma de la cola toma de a una fila, así que recibe su
 * número al tomar la suya, después de haber pasado por las que iban antes. Una transacción con número
 * mayor tomó su primer candado después, y el de la fila de otra persona no antes: no lo tenía cuando la
 * toma pasó por ella. El número no se compara con el `xmax` de la foto: ese es la última terminada más
 * uno, y una transacción que ya corría puede tener un número mayor (lo que pasó en la carga).
 *
 * Hacia dónde falla: si quien escribió la fila de otra persona había escrito antes otra cosa, su número
 * es más chico de lo que dice su candado, y el vigilante no juzga a esa persona aunque pudiera (no
 * marca un salto que sí hubo). Por eso la prueba adelanta `run_after` de a una consulta. Si la toma
 * juzgada tomara varias filas, recibe su número en la primera, y el vigilante puede juzgar a alguien
 * cuya fila estaba tomada cuando pasó: un rojo falso, con su historial.
 */
function concurrent(version: Stamp, judged: Stamp, g: Stamp): boolean {
  return !seenBy(g, version.xid) && version.xid < judged.xid;
}

/** La última versión que ve una foto (con lo propio de la transacción `own`, que se ve a sí misma). */
function latestSeen<T extends Stamp>(
  versions: readonly T[],
  snap: Snap,
  own?: bigint,
): T | undefined {
  let found: T | undefined;
  for (const version of versions) {
    if (version.xid === own || sees(snap, version.xid)) found = version;
  }
  return found;
}

/** La última versión confirmada cuando se anotó `g`. */
function latestBefore<T extends Stamp>(versions: readonly T[], g: Stamp): T | undefined {
  let found: T | undefined;
  for (const version of versions) {
    if (seenBy(g, version.xid)) found = version;
  }
  return found;
}

/** Todas las versiones del historial, por reloj: donde se busca la foto G. */
function byClock(history: WatchHistory): Stamp[] {
  return [...history.jobs, ...history.slots, ...history.signals].sort((a, b) =>
    a.clock < b.clock ? -1 : a.clock > b.clock ? 1 : 0,
  );
}

function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = out.get(k);
    if (list === undefined) out.set(k, [item]);
    else list.push(item);
  }
  return out;
}

// ── Los turnos de la cola de consultas largas ──────────────────────────────────────────

export interface TurnSkip {
  /** La versión de la toma en el historial (`seq`). */
  seq: number;
  /** La consulta tomada y su persona. */
  jobId: string;
  userId: string;
  /** Las personas que esperaban y llevaban más sin que se les tomara una. */
  ahead: string[];
}

export interface TurnVerdict {
  /** Tomas de primer plano (las de refrescos no se juzgan aquí: su orden es del ADR 0111). */
  claims: number;
  /** Tomas sin foto anterior (las primeras de la corrida): no se juzgan. */
  unjudged: number;
  /** Tomas juzgadas en que otra persona esperaba con una consulta tomable. */
  withWaiting: number;
  /** Tomas de la activa de la señal que pasaron delante de alguien: la excepción, contadas aparte. */
  active: number;
  /** Personas que no se juzgaron en una toma porque algo suyo cambió a la vez. */
  ambiguous: number;
  /** Tomas cuya foto G resultó posterior a ellas: el reloj retrocedió (`clockWentBack`). */
  clockBack: ClockBack[];
  skips: TurnSkip[];
}

/**
 * Cada toma de una consulta de primer plano, contra el texto: se toma por turnos entre personas, y
 * el turno es de la persona a la que hace más que no se le toma una (quien nunca tuvo una, primero).
 * Una persona R está antes que la tomada P si esperaba (una consulta suya de primer plano, tomable a
 * la hora de la toma, que la toma vio) y su última toma es anterior a la de P. Los empates no se
 * marcan. La toma de una consulta que fue la activa de una versión de la señal, escrita después de su
 * toma anterior y antes de esta, es la excepción.
 */
export function judgeTurns(history: WatchHistory): TurnVerdict {
  const verdict: TurnVerdict = {
    claims: 0,
    unjudged: 0,
    withWaiting: 0,
    active: 0,
    ambiguous: 0,
    clockBack: [],
    skips: [],
  };
  const stamps = byClock(history);
  const byJob = groupBy(history.jobs, (version) => version.jobId);
  const jobsOf = groupBy(
    [...byJob.keys()],
    (jobId) => (byJob.get(jobId) as JobVersion[])[0]?.userId,
  );
  const takes = claimsIn(history.jobs);
  const claimsOf = groupBy(
    history.jobs.filter((version) => takes.has(version)),
    (version) => version.jobId,
  );
  const actives = history.signals
    .filter((version) => version.lastGranted && version.members.length > 0)
    .map((version) => ({ clock: version.clock, jobId: version.members.at(-1) as string }));

  for (const claim of history.jobs) {
    if (!takes.has(claim) || claim.refresh) continue;
    verdict.claims += 1;
    const g = photoBefore(stamps, claim.txNow);
    if (g === undefined) {
      verdict.unjudged += 1;
      continue;
    }
    if (clockWentBack(g, claim)) {
      verdict.clockBack.push({ judged: describeStamp(claim), g: describeStamp(g) });
      continue;
    }
    const own = claim.xid;
    const lastTake = (userId: string): bigint | null => {
      let last: bigint | null = null;
      for (const jobId of jobsOf.get(userId) ?? []) {
        const seen = latestBefore(byJob.get(jobId) ?? [], g);
        const at = seen?.claimedAt ?? null;
        if (at !== null && (last === null || at > last)) last = at;
      }
      return last;
    };
    const mine = lastTake(claim.userId);
    const ahead: string[] = [];
    let waiting = false;
    for (const [userId, jobIds] of jobsOf) {
      if (userId === undefined || userId === claim.userId) continue;
      const versions = jobIds.flatMap((jobId) => byJob.get(jobId) ?? []);
      // Tuvo su turno en esta misma toma.
      if (versions.some((version) => version.xid === own)) continue;
      // Algo suyo lo escribió una transacción a la vez: pudo verse o no, o tener el candado de su fila
      // cuando la toma la saltó (`skip locked`).
      if (versions.some((version) => concurrent(version, claim, g))) {
        verdict.ambiguous += 1;
        continue;
      }
      const waits = jobIds.some((jobId) => {
        const seen = latestSeen(byJob.get(jobId) ?? [], claim.snap, own);
        return (
          seen !== undefined &&
          !seen.refresh &&
          seenBy(g, seen.xid) &&
          seen.status === "queued" &&
          seen.runAfter <= claim.txNow &&
          (seen.leaseUntil === null || seen.leaseUntil < claim.txNow)
        );
      });
      if (!waits) continue;
      waiting = true;
      const theirs = lastTake(userId);
      if (mine !== null && (theirs === null || theirs < mine)) ahead.push(userId);
    }
    if (waiting) verdict.withWaiting += 1;
    if (ahead.length === 0) continue;
    const before = (claimsOf.get(claim.jobId) ?? []).filter((each) => each.seq < claim.seq).at(-1);
    const since = before?.txNow ?? (byJob.get(claim.jobId) ?? [])[0]?.clock ?? 0n;
    const wasActive = actives.some(
      (each) => each.jobId === claim.jobId && each.clock > since && each.clock < claim.clock,
    );
    if (wasActive) verdict.active += 1;
    else verdict.skips.push({ seq: claim.seq, jobId: claim.jobId, userId: claim.userId, ahead });
  }
  return verdict;
}

/** Lo que se muestra de cada persona en un salto: las versiones de cada consulta, como mucho. */
const EXPLAIN_VERSIONS = 30;

/**
 * Lo que vio el vigilante en un salto de turnos, para el mensaje de la aserción: así un rojo trae su
 * historial. La toma y su foto G; de quien tomó y de quienes esperaban, cada consulta desde la última
 * versión que ve G hasta poco después de la toma; las tomas de otras transacciones a la vez; y la señal
 * de alrededor. Las horas, en milisegundos
 * desde el `now()` de la toma. `G` y `T` dicen si G y la foto de la toma veían la versión.
 */
export function explainTurnSkip(history: WatchHistory, skip: TurnSkip): string {
  const claim = history.jobs.find((version) => version.seq === skip.seq);
  if (claim === undefined) return `salto de la toma ${skip.seq}: no está en el historial`;
  const g = photoBefore(byClock(history), claim.txNow);
  const ms = (value: bigint | null) =>
    value === null ? "-" : (Number(value - claim.txNow) / 1000).toFixed(3);
  const photo = (snap: Snap) => `${snap.xmin}:${snap.xmax}:${[...snap.xip].join(",")}`;
  const seen = (xid: bigint) =>
    `${g !== undefined && seenBy(g, xid) ? "G" : "-"}${xid === claim.xid || sees(claim.snap, xid) ? "T" : "-"}`;
  const until = claim.clock + 2_000_000n;
  const lines = [
    `salto: toma ${claim.seq} de ${skip.jobId} (persona ${skip.userId}), xid ${claim.xid}, ` +
      `foto ${photo(claim.snap)}, reloj ${ms(claim.clock)}`,
    g === undefined
      ? "  G: ninguna"
      : `  G: ${g.seq}, xid ${g.xid}, foto ${photo(g.snap)}, reloj ${ms(g.clock)}`,
  ];
  const byJob = groupBy(history.jobs, (version) => version.jobId);
  for (const userId of [skip.userId, ...skip.ahead]) {
    lines.push(`  ${userId === skip.userId ? "tomó" : "esperaba"} ${userId}:`);
    for (const [jobId, versions] of byJob) {
      if (versions[0]?.userId !== userId) continue;
      const sorted = [...versions].sort((a, b) => a.seq - b.seq);
      const base = g === undefined ? undefined : latestBefore(sorted, g);
      const shown = sorted
        .filter(
          (version) => (base === undefined || version.seq >= base.seq) && version.clock <= until,
        )
        .slice(-EXPLAIN_VERSIONS);
      for (const version of shown) {
        lines.push(
          `    ${jobId} ${version.seq} ${version.status}${version.refresh ? " refresco" : ""} ` +
            `xid ${version.xid} ${seen(version.xid)} inicio ${ms(version.txNow)} reloj ${ms(version.clock)} ` +
            `run_after ${ms(version.runAfter)} vence ${ms(version.leaseUntil)} toma ${ms(version.claimedAt)}`,
        );
      }
    }
  }
  // Las tomas de otras transacciones a la vez (`concurrent`): una con candado sobre la consulta de quien
  // esperaba hace que la toma la salte.
  const takes = claimsIn(history.jobs);
  const others = history.jobs
    .filter(
      (version) =>
        takes.has(version) &&
        version.xid !== claim.xid &&
        (g === undefined || concurrent(version, claim, g)),
    )
    .slice(-EXPLAIN_VERSIONS);
  for (const version of others) {
    lines.push(
      `  toma a la vez: ${version.jobId} (persona ${version.userId}) ${version.seq} xid ${version.xid} ` +
        `${seen(version.xid)} inicio ${ms(version.txNow)} reloj ${ms(version.clock)}`,
    );
  }
  const from = claim.txNow - 5_000_000n;
  const signals = history.signals
    .filter((version) => version.clock >= from && version.clock <= until)
    .slice(-EXPLAIN_VERSIONS);
  for (const version of signals) {
    lines.push(
      `  señal ${version.family} ${version.seq} xid ${version.xid} ${seen(version.xid)} ` +
        `reloj ${ms(version.clock)} last_granted ${version.lastGranted} [${version.members.join(",")}]`,
    );
  }
  return lines.join("\n");
}

/**
 * Las tomas: las versiones en curso que cambiaron `claimed_at`. Solo la toma lo escribe, siempre mayor
 * que el anterior de la misma consulta: casi siempre es el `now()` de su transacción, y 1 µs después del
 * anterior si dos tomas empezaron en el mismo microsegundo. Lo demás que escribe una consulta en curso
 * (la renovación de la toma, el lugar, el trabajo) lo deja igual.
 */
function claimsIn(jobs: readonly JobVersion[]): Set<JobVersion> {
  const takes = new Set<JobVersion>();
  for (const versions of groupBy(jobs, (version) => version.jobId).values()) {
    let previous: bigint | null = null;
    for (const version of [...versions].sort((a, b) => a.seq - b.seq)) {
      if (
        version.status === "running" &&
        version.claimedAt !== null &&
        version.claimedAt !== previous
      ) {
        takes.add(version);
      }
      previous = version.claimedAt;
    }
  }
  return takes;
}

// ── El orden de la cola de una conexión ────────────────────────────────────────────────

/** Microsegundos a milisegundos enteros: la precisión con que el reparto lee la llegada. */
const millis = (micros: bigint): bigint => micros / 1000n;

export interface SeatSkip {
  slotId: string;
  connectionId: string;
  userId: string;
  /** Cuántos iban seguro delante, y cuántos lugares había como mucho. */
  ahead: number;
  free: number;
}

export interface SeatVerdict {
  /** Lugares de primer plano entregados: los que se juzgan. */
  given: number;
  /**
   * Lugares entregados, de primer plano o de segundo, por una transacción que no leyó la señal: el
   * paso siempre la lee antes de repartir, así que no debería haber ninguno.
   */
  unversioned: number;
  unjudged: number;
  /** Entregas juzgadas con alguien esperando en la cola directa de la conexión. */
  withWaiting: number;
  /**
   * Entregas juzgadas a quien tenía seguro menos lugares ahí que alguien que esperaba desde antes: el
   * reparto fue por menos lugares de la persona y no por llegada. La prueba lo pide mayor que cero
   * donde arma ese caso, para saber que el camino se recorrió.
   */
  byFewer: number;
  /** Entregas cuya foto G resultó posterior a ellas: el reloj retrocedió (`clockWentBack`). */
  clockBack: ClockBack[];
  skips: SeatSkip[];
}

/**
 * Cada lugar entregado, contra P4(a): con `free` lugares libres, los reciben los primeros `free` en
 * orden de menos lugares de su persona en la conexión y, si empatan, de llegada; cada lugar que recibe
 * una persona le suma uno a ella, y nadie pasa sus topes (la persona en todas sus conexiones, la
 * persona en la conexión, P2 y P4(b)). Se marca una entrega si al menos `free` de los que esperaban
 * iban seguro delante de quien la recibió y seguro podían tomarla. "Seguro" cuenta con lo que pudo
 * cambiar a la vez: un lugar que se soltó a la vez cuenta como ocupado para los topes de los demás y
 * como libre para `free`; quien llegó a la cola a la vez no cuenta. El asiento de la activa de la
 * señal no se cuenta: solo puede dejar menos lugares para los demás.
 *
 * Quien llega y entra sin haber esperado (sin fila en la cola) llega después de todos los que esperan.
 * Una consulta larga llega cuando se pidió. La llegada se compara en milisegundos, la precisión con que
 * la lee el reparto (una fecha de JavaScript): dos llegadas del mismo milisegundo son a la vez y no se
 * juzgan entre sí. El segundo plano no se juzga aquí (sus topes los vigila el
 * pico de la conexión).
 *
 * Además cuenta los lugares entregados, de cualquier plano, por quien no leyó la señal en la misma
 * transacción (`unversioned`): sin leerla, el reparto no pudo contar el asiento de la activa.
 */
export function judgeSeats(history: WatchHistory): SeatVerdict {
  const verdict: SeatVerdict = {
    given: 0,
    unversioned: 0,
    unjudged: 0,
    withWaiting: 0,
    byFewer: 0,
    clockBack: [],
    skips: [],
  };
  const stamps = [...history.jobs, ...history.slots, ...history.signals].sort((a, b) =>
    a.clock < b.clock ? -1 : a.clock > b.clock ? 1 : 0,
  );
  const jobIds = new Set(history.jobs.map((version) => version.jobId));
  const bySlot = groupBy(history.slots, (version) => version.slotId);
  const previous = new Map<SlotVersion, SlotVersion | undefined>();
  for (const versions of bySlot.values()) {
    for (const [i, version] of versions.entries()) previous.set(version, versions[i - 1]);
  }

  for (const given of history.slots) {
    const before = previous.get(given);
    const isGrant =
      given.op !== "D" &&
      given.state === "running" &&
      (before === undefined || before.op === "D" || before.state === "waiting");
    if (!isGrant) continue;
    if (given.seen === null) verdict.unversioned += 1;
    if (given.background) continue;
    verdict.given += 1;
    const g = photoBefore(stamps, given.txNow);
    if (g === undefined) {
      verdict.unjudged += 1;
      continue;
    }
    if (clockWentBack(g, given)) {
      verdict.clockBack.push({ judged: describeStamp(given), g: describeStamp(g) });
      continue;
    }
    const own = given.xid;
    const now = given.txNow;
    const cap = given.maxConcurrent;
    const share = cap >= 3 ? cap - 1 : cap;
    const perPerson = given.maxPerPerson;
    // Lo que pudo ver quien entregó: lo que ve la foto del disparador, y lo que veía G si algo cambió
    // a la vez.
    const runningNow = (version: SlotVersion | undefined) =>
      version !== undefined &&
      version.op !== "D" &&
      version.state === "running" &&
      version.expiresAt > now;
    const waitingNow = (version: SlotVersion | undefined) =>
      version !== undefined &&
      version.op !== "D" &&
      version.state === "waiting" &&
      !version.background &&
      version.connectionId === given.connectionId &&
      version.expiresAt > now;
    const lower: SlotVersion[] = [];
    const upper: SlotVersion[] = [];
    const waiters: SlotVersion[] = [];
    for (const [slotId, versions] of bySlot) {
      if (slotId === given.slotId) continue;
      const late = latestSeen(versions, given.snap, own);
      if (late === undefined) continue;
      const changedMeanwhile = late.xid !== own && !seenBy(g, late.xid);
      const early = changedMeanwhile ? latestBefore(versions, g) : late;
      if (runningNow(late) && runningNow(early)) lower.push(late);
      if (runningNow(late)) upper.push(late);
      else if (early !== undefined && runningNow(early)) upper.push(early);
      // Quien espera renueva su fila cada vez que mira: lo que importa (que espera, desde cuándo) no
      // cambia. Si ya esperaba sin vencer en G, esperaba también cuando se repartió.
      if (waitingNow(late) && waitingNow(early)) waiters.push(late);
    }
    if (waiters.length === 0) continue;
    verdict.withWaiting += 1;
    const here = (list: readonly SlotVersion[], userId: string) =>
      list.filter(
        (slot) =>
          slot.connectionId === given.connectionId && slot.userId === userId && !slot.background,
      ).length;
    const total = (list: readonly SlotVersion[], userId: string) =>
      list.filter((slot) => slot.userId === userId && !slot.background).length;
    const free = cap - lower.filter((slot) => slot.connectionId === given.connectionId).length;
    const mineHere = here(lower, given.userId);
    // Quien entra sin haber esperado llega detrás de todos; quien esperaba, cuando llegó a la cola;
    // una consulta larga, cuando se pidió.
    const arrived =
      before?.state === "waiting" && before.op !== "D"
        ? given.createdAt
        : jobIds.has(given.slotId)
          ? given.createdAt
          : null;
    // Por menos lugares y no por llegada: alguien de otra persona esperaba desde antes, con seguro más
    // lugares ahí que los que, como mucho, tenía quien recibió.
    const mineUpper = here(upper, given.userId);
    if (
      arrived !== null &&
      waiters.some(
        (slot) =>
          slot.userId !== given.userId &&
          millis(slot.createdAt) < millis(arrived) &&
          here(lower, slot.userId) > mineUpper,
      )
    ) {
      verdict.byFewer += 1;
    }
    let ahead = 0;
    for (const [userId, theirs] of groupBy(waiters, (slot) => slot.userId)) {
      if (userId === given.userId) continue;
      theirs.sort((a, b) =>
        a.createdAt < b.createdAt
          ? -1
          : a.createdAt > b.createdAt
            ? 1
            : a.slotId < b.slotId
              ? -1
              : 1,
      );
      const hereUpper = here(upper, userId);
      const totalUpper = total(upper, userId);
      for (const [k, slot] of theirs.entries()) {
        const able = hereUpper + k < share && totalUpper + k < perPerson;
        if (!able) break;
        const rank = hereUpper + k;
        const first =
          rank < mineHere ||
          (rank === mineHere && (arrived === null || millis(slot.createdAt) < millis(arrived)));
        if (!first) break;
        ahead += 1;
      }
    }
    if (ahead >= free) {
      verdict.skips.push({
        slotId: given.slotId,
        connectionId: given.connectionId,
        userId: given.userId,
        ahead,
        free,
      });
    }
  }
  return verdict;
}

// ── Leer el historial ──────────────────────────────────────────────────────────────────

const micros = (column: string) => `(extract(epoch from ${column}) * 1000000)::bigint::text`;

export async function readWatch(db: Database): Promise<WatchHistory> {
  const stamp = `seq::int as seq, xid::text as xid, snap::text as snap, ${micros("tx_now")} as tx_now, ${micros("clock")} as clock`;
  type StampRow = { seq: number; xid: string; snap: string; tx_now: string; clock: string };
  const toStamp = (row: StampRow): Stamp => ({
    seq: row.seq,
    xid: BigInt(row.xid),
    snap: parseSnap(row.snap),
    txNow: BigInt(row.tx_now),
    clock: BigInt(row.clock),
  });
  const big = (value: string | null) => (value === null ? null : BigInt(value));
  const jobs = await db.execute<
    StampRow & {
      job_id: string;
      user_id: string;
      connection_id: string;
      refresh: boolean;
      status: string;
      run_after: string;
      lease_until: string | null;
      claimed_at: string | null;
    }
  >(
    sql.raw(`select ${stamp}, job_id, user_id, connection_id, refresh, status,
      ${micros("run_after")} as run_after, ${micros("lease_until")} as lease_until,
      ${micros("claimed_at")} as claimed_at
      from zz_watch_job order by seq`),
  );
  const slots = await db.execute<
    StampRow & {
      op: "I" | "U" | "D";
      slot_id: string;
      connection_id: string;
      user_id: string;
      background: boolean;
      state: string;
      created_at: string;
      expires_at: string;
      max_concurrent: number;
      max_per_person: number;
      seen: string | null;
    }
  >(
    sql.raw(`select ${stamp}, op, slot_id, connection_id, user_id, background, state,
      ${micros("created_at")} as created_at, ${micros("expires_at")} as expires_at,
      max_concurrent, max_per_person, seen
      from zz_watch_slot order by seq`),
  );
  const signals = await db.execute<
    StampRow & { family: string; members: string[]; last_granted: boolean }
  >(
    sql.raw(`select ${stamp}, family, members::text[] as members, last_granted
      from zz_watch_signal order by seq`),
  );
  return {
    jobs: jobs.rows.map((row) => ({
      ...toStamp(row),
      jobId: row.job_id,
      userId: row.user_id,
      connectionId: row.connection_id,
      refresh: row.refresh,
      status: row.status,
      runAfter: BigInt(row.run_after),
      leaseUntil: big(row.lease_until),
      claimedAt: big(row.claimed_at),
    })),
    slots: slots.rows.map((row) => ({
      ...toStamp(row),
      op: row.op,
      slotId: row.slot_id,
      connectionId: row.connection_id,
      userId: row.user_id,
      background: row.background,
      state: row.state,
      createdAt: BigInt(row.created_at),
      expiresAt: BigInt(row.expires_at),
      maxConcurrent: row.max_concurrent,
      maxPerPerson: row.max_per_person,
      seen: row.seen,
    })),
    signals: signals.rows.map((row) => ({
      ...toStamp(row),
      family: row.family,
      members: row.members,
      lastGranted: row.last_granted,
    })),
  };
}
