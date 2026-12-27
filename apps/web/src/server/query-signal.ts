/**
 * La señal de la cola de consultas largas (ADR 0118, segunda ronda).
 *
 * La regla: los lugares que retienen las consultas largas nunca son más que las que van a correr antes
 * de la próxima oportunidad (la llamada de tareas, o una corredora local en modo servidor). Por eso
 * retiene lugar a lo más una por familia en toda la instalación: la activa de la señal.
 *
 * La señal es una fila por familia (`query_job_signal`) con una lista corta, en el orden de la toma:
 * una consulta por conexión, la primera de esa conexión cuya persona no está en su tope, hasta la
 * primera que tiene lugar en su conexión. Una de segundo plano sin lugar solo representa al segundo
 * plano de su conexión: si después viene una de primer plano de la misma conexión, va también. Las de
 * delante no tenían lugar al escribirse (su conexión llena o, para una de segundo plano, la mitad del
 * segundo plano tomada: `noRoom`); si lo tienen después, pasan a ser la activa (ver `signalSeats` en
 * `query-slots.ts`). Así una consulta sin lugar no frena a las de otras conexiones, y una que lleva
 * mucho esperando en una conexión llena retiene el lugar que se libera en ella.
 *
 * La activa no siempre retiene (D3, aprobada en la segunda ronda):
 * - Lo de primer plano retiene y se honra: mientras siga pendiente y con lugar, quien vuelve a escribir
 *   la lista la deja a la cabeza, y la toma siguiente la intenta primero. Quien llega después espera a
 *   lo más una llamada detrás de ella (la excepción al orden del ADR 0114 que escribe el 0118).
 * - Un refresco retiene solo si su conexión se vio llena mientras seguía en la lista (`granted`): uno
 *   que tiene lugar y no corre es porque lo de primer plano va antes (ADR 0111), y retenerle el lugar
 *   dejaba su conexión cerrada para nada. Lo de primer plano con lugar que llega delante lo saca de la
 *   lista, y con eso pierde lo concedido.
 *
 * Quién la escribe, siempre con `writeSignal`:
 * - quien va a correr (`refreshSignal`): la llamada de tareas al empezar y la llamada o la corredora en
 *   cuanto decidió sus intentos. Solo ellos renuevan la vigencia (`renewed_at`);
 * - quien pide una consulta larga, en la misma transacción del pedido y como lo último antes de
 *   confirmar. Cambia la lista (una de primer plano que llega va delante de un refresco, ADR 0111), no
 *   el reloj.
 *
 * Candados: persona → conexión → consulta → lugar → señal. Quien tiene la señal solo la lee y la
 * escribe, sin esperar ningún otro candado. La última de la lista, si tiene lugar al escribirse, solo
 * cuenta (`last_granted`) si quien escribe tiene tomada su conexión: así ningún paso de esa conexión
 * reparte el lugar con una señal vieja mientras se escribe la nueva.
 */
import {
  connection,
  type Database,
  type DatabaseExecutor,
  type QuerySignalFamily,
  queryJob,
  queryJobSignal,
} from "@mixto/db";
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  max,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { type AnyPgColumn, alias } from "drizzle-orm/pg-core";
import {
  isLockTimeout,
  LOCK_WAIT_MS,
  looksFull,
  type PlanSeat,
  planSeats,
  readSignal,
  readStates,
  SLOT_ISOLATION,
  type SlotPolicy,
  setLockTimeout,
  signalActive,
  slotPolicyFor,
} from "./query-slots";

/** Cuánto espera, como máximo, quien va a correr el candado de la fila de la señal. */
export const SIGNAL_LOCK_WAIT_MS = 5000;

/** Cuántas candidatas mira, como máximo, quien calcula la lista (en el orden de la toma). */
export const SIGNAL_CANDIDATES = 1000;

/** Lo que separa una familia de la otra: el conector de la conexión lanza trabajos o no. */
export function familyFilter(
  connectorId: AnyPgColumn,
  family: QuerySignalFamily,
  asyncConnectorIds: readonly string[],
): SQL | undefined {
  if (family === "async") return inArray(connectorId, [...asyncConnectorIds]);
  return asyncConnectorIds.length === 0
    ? undefined
    : notInArray(connectorId, [...asyncConnectorIds]);
}

/**
 * El orden de la toma (ADR 0114 y 0111), el mismo para tomar (`claim`) y para escribir la señal:
 * lo de primer plano antes que los refrescos; por turnos entre personas (el trabajo más viejo de cada
 * una, después el segundo...); dentro de un turno, primero la persona a la que hace más que no se le
 * toma una; después el reintento más cercano y el número. Las expresiones nombran a `query_job`.
 */
export function takeOrder(
  exec: DatabaseExecutor,
  family: QuerySignalFamily,
  asyncConnectorIds: readonly string[],
): SQL[] {
  const served = alias(queryJob, "served");
  const servedConnection = alias(connection, "served_connection");
  const lastClaimed = exec
    .select({ at: max(served.claimedAt) })
    .from(served)
    .innerJoin(servedConnection, eq(servedConnection.id, served.connectionId))
    .where(
      and(
        eq(served.userId, queryJob.userId),
        isNotNull(served.claimedAt),
        familyFilter(servedConnection.connectorId, family, asyncConnectorIds),
      ),
    );
  return [
    sql`(${queryJob.refreshKey} is not null)`,
    sql`row_number() over (partition by ${queryJob.userId}, (${queryJob.refreshKey} is not null) order by ${queryJob.runAfter}, ${queryJob.id})`,
    sql`(${lastClaimed}) asc nulls first`,
    sql`${queryJob.runAfter} asc`,
    sql`${queryJob.id} asc`,
  ];
}

export interface SignalInput {
  family: QuerySignalFamily;
  /** La política de la instalación: la de cada conexión se baja con su tope. */
  install: SlotPolicy;
  asyncConnectorIds: readonly string[];
  /** La versión de pedido más nueva que esta instancia sabe leer (`QUERY_JOB_REQUEST_VERSION`). */
  requestVersion: number;
}

/**
 * La activa de una lista recién calculada, con su última toma tal como la vio quien la calculó
 * (`claimedMicros`): quien corre la prefiere solo mientras nadie la vuelva a tomar.
 */
export interface SignalActive {
  id: string;
  connectionId: string;
  claimedMicros: string | null;
}

/** La lista calculada: sus consultas en orden, y la última si tiene lugar en su conexión. */
export interface SignalList {
  members: string[];
  active: SignalActive | null;
  /** Las de la lista que no tenían lugar por su conexión (llena, o con su segundo plano lleno). */
  full: ReadonlySet<string>;
  /** Las de la lista que son refrescos. */
  refresh: ReadonlySet<string>;
}

/** Lo que importa de la lista anterior para escribir la nueva. */
export interface PreviousSignal {
  /**
   * La activa anterior si es de primer plano: se honra. Mientras siga pendiente y con lugar, la lista
   * nueva la deja a la cabeza y quien llegó después va detrás.
   */
  honored: string | null;
  /** Las que iban delante de la honrada: si su conexión se libera, siguen pudiendo ser la activa. */
  before: ReadonlySet<string>;
  /** Los refrescos concedidos de la lista anterior: lo siguen estando mientras sigan en la lista. */
  granted: ReadonlySet<string>;
}

export const NO_PREVIOUS: PreviousSignal = {
  honored: null,
  before: new Set(),
  granted: new Set(),
};

interface Candidate {
  id: string;
  /** Su última toma (`claimed_at`) en microsegundos, como texto exacto; `null` si nunca se tomó. */
  claimedMicros: string | null;
  userId: string;
  connectionId: string;
  createdAt: Date;
  queryMax: number | null;
  background: boolean;
  refresh: boolean;
}

/**
 * Las pendientes de la familia en el orden de la toma; con `only`, solo esas. Pendiente es lo mismo
 * que para el paso (`SignalMember.pending`): en cola, o tomada por una llamada que todavía pide su
 * lugar.
 */
function pendingCandidates(
  exec: DatabaseExecutor,
  input: SignalInput,
  only?: readonly string[],
): Promise<Candidate[]> {
  return exec
    .select({
      id: queryJob.id,
      claimedMicros: sql<
        string | null
      >`(extract(epoch from ${queryJob.claimedAt}) * 1000000)::bigint::text`,
      userId: queryJob.userId,
      connectionId: queryJob.connectionId,
      createdAt: queryJob.createdAt,
      queryMax: connection.queryMaxConcurrent,
      background: sql<boolean>`(${queryJob.refreshKey} is not null or ${queryJob.origin} = 'prewarm')`,
      refresh: sql<boolean>`(${queryJob.refreshKey} is not null)`,
    })
    .from(queryJob)
    .innerJoin(connection, eq(connection.id, queryJob.connectionId))
    .where(
      and(
        sql`${queryJob.cancelRequestedAt} is null`,
        or(
          and(
            eq(queryJob.status, "queued"),
            or(sql`${queryJob.leaseUntil} is null`, sql`${queryJob.leaseUntil} < now()`),
          ),
          // Tomada por una llamada que todavía pide su lugar: sigue en la lista. Si saliera, en ese
          // rato su conexión dejaba de retenerle el lugar y quien espera en la cola directa se lo
          // quitaba (ADR 0118, segunda ronda).
          and(
            eq(queryJob.status, "running"),
            isNull(queryJob.slotId),
            isNull(queryJob.ticket),
            sql`${queryJob.leaseUntil} >= now()`,
          ),
        ),
        sql`${queryJob.requestVersion} <= ${input.requestVersion}`,
        familyFilter(connection.connectorId, input.family, input.asyncConnectorIds),
        only === undefined ? undefined : inArray(queryJob.id, [...only]),
      ),
    )
    .orderBy(...takeOrder(exec, input.family, input.asyncConnectorIds))
    .limit(SIGNAL_CANDIDATES);
}

/**
 * Recorre las candidatas, una por conexión: salta a la consulta cuya persona está en su tope (la
 * siguiente de esa conexión puede representarla), anota la que no tiene lugar y sigue, y se detiene
 * en la primera que tiene lugar (`planSeats`, la misma función del reparto, con quienes esperan en la
 * cola directa de su conexión). Una de segundo plano sin lugar solo representa al segundo plano de su
 * conexión: si después viene una de primer plano de la misma conexión, también se mira, y la lista
 * puede llevar las dos.
 */
async function walk(
  exec: DatabaseExecutor,
  input: SignalInput,
  candidates: readonly Candidate[],
): Promise<SignalList> {
  // Solo importa la primera de cada persona en cada conexión, de cada plano: si esa no puede, las
  // otras suyas de ahí tampoco.
  const seen = new Set<string>();
  const firsts = candidates.filter((job) => {
    const key = `${job.connectionId}/${job.userId}/${job.background}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const states = await readStates(
    exec,
    [...new Set(firsts.map((job) => job.connectionId))],
    [...new Set(firsts.map((job) => job.userId))],
  );
  const members: string[] = [];
  const full = new Set<string>();
  const refresh = new Set<string>();
  // Una de primer plano sin lugar por su conexión la representa entera: si ella no puede, ninguna de
  // ahí puede. Una de segundo plano solo representa al segundo plano (revisión de la segunda ronda):
  // puede no tener lugar por la mitad del segundo plano, con lugares libres para lo de primer plano, y
  // tapar a la de primer plano de su conexión la dejaba sin retener el lugar que se libera.
  const represented = new Set<string>();
  const backgroundRepresented = new Set<string>();
  for (const job of firsts) {
    if (represented.has(job.connectionId)) continue;
    if (job.background && backgroundRepresented.has(job.connectionId)) continue;
    const state = states.get(job.connectionId);
    if (state === undefined) continue;
    const policy = slotPolicyFor(input.install, job.queryMax);
    const me: PlanSeat = {
      id: job.id,
      userId: job.userId,
      background: job.background,
      createdAt: job.createdAt.getTime(),
      kind: "turn",
    };
    const plan = planSeats({
      maxConcurrent: policy.maxConcurrent,
      maxPerPerson: policy.maxPerPerson ?? policy.maxConcurrent,
      connectionId: job.connectionId,
      running: state.running,
      held: state.held,
      seats: [
        ...state.waiting.map(
          (row): PlanSeat => ({
            id: row.id,
            userId: row.userId,
            background: row.background,
            createdAt: row.createdAt.getTime(),
            kind: "direct",
          }),
        ),
        me,
      ],
    });
    if (plan.seated.includes(me)) {
      members.push(job.id);
      if (job.refresh) refresh.add(job.id);
      const active = {
        id: job.id,
        connectionId: job.connectionId,
        claimedMicros: job.claimedMicros,
      };
      return { members, active, full, refresh };
    }
    // Su persona está en su tope: no representa a su conexión, y la siguiente de ahí puede.
    if ((plan.blockOf(me) ?? plan.waitOf(me)) === "person") continue;
    members.push(job.id);
    full.add(job.id);
    if (job.refresh) refresh.add(job.id);
    (job.background ? backgroundRepresented : represented).add(job.connectionId);
  }
  return { members, active: null, full, refresh };
}

/**
 * Calcula la lista de una familia, sin candados, en el orden de la toma (`walk`). Si la lista anterior
 * tenía una activa de primer plano que sigue pendiente y con lugar, se honra: la lista nueva solo
 * mira a las que iban delante de ella (por si su conexión se liberó) y a ella. Quien llegó después
 * espera a que corra. Si ya no puede (corre, se cerró, perdió su lugar), la lista se calcula de nuevo.
 */
export async function computeSignal(
  exec: DatabaseExecutor,
  input: SignalInput,
  previous: PreviousSignal = NO_PREVIOUS,
): Promise<SignalList> {
  if (previous.honored !== null) {
    const kept = [...previous.before, previous.honored];
    const honored = await walk(exec, input, await pendingCandidates(exec, input, kept));
    if (honored.active !== null) return honored;
  }
  return walk(exec, input, await pendingCandidates(exec, input));
}

/** La lista anterior de una familia, leída como la ve el paso. */
export async function previousSignal(
  exec: DatabaseExecutor,
  family: QuerySignalFamily,
): Promise<PreviousSignal & { version: number }> {
  const rows = (await readSignal(exec, { record: false })).filter(
    (member) => member.family === family,
  );
  const version = rows[0]?.version ?? 0;
  const active = signalActive(rows, looksFull);
  const listed = rows.filter((member) => member.id !== null && member.valid);
  const honored = active !== null && !active.refresh ? active.id : null;
  return {
    version,
    honored,
    before:
      honored === null || active === null
        ? new Set()
        : new Set(
            listed.flatMap((member) =>
              member.id !== null && (member.ord ?? 0) < (active.ord ?? 0) ? [member.id] : [],
            ),
          ),
    granted: new Set(
      listed.flatMap((member) => (member.granted && member.id !== null ? [member.id] : [])),
    ),
  };
}

/** Toma la fila de la conexión sin esperar más que un tramo. Falso si no se soltó a tiempo. */
async function tryLockConnection(exec: DatabaseExecutor, connectionId: string): Promise<boolean> {
  try {
    // Un punto de guardado: si el candado no se suelta en el tramo, se deshace solo esto.
    return await exec.transaction(async (inner) => {
      await setLockTimeout(inner, LOCK_WAIT_MS);
      const [row] = await inner
        .select({ id: connection.id })
        .from(connection)
        .where(eq(connection.id, connectionId))
        .for("no key update");
      return row !== undefined;
    });
  } catch (error) {
    if (isLockTimeout(error)) return false;
    throw error;
  }
}

export interface SignalWrite extends SignalInput {
  /** Conexiones cuyo candado ya tiene quien escribe (quien pide un refresco tiene la suya). */
  held?: ReadonlySet<string> | undefined;
  /** Quien escribe puede tomar el candado de la conexión de la última (solo quien va a correr). */
  lockConnection: boolean;
  /** Renueva la vigencia: solo quien va a correr. */
  renew: boolean;
  /**
   * Las consultas que quien escribe intentó y no encontraron lugar en su conexión: un refresco de
   * estos que siga en la lista queda concedido, aunque su conexión se haya liberado al escribir.
   */
  attempted?: ReadonlySet<string> | undefined;
}

export interface SignalWritten {
  members: string[];
  active: SignalActive | null;
  version: number;
  /** La última de la lista cuenta (tiene lugar y quien escribió tenía su conexión, o no tenía lugar). */
  lastGranted: boolean;
  /** Los refrescos concedidos de la lista. */
  granted: string[];
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

/**
 * Escribe la señal de una familia dentro de la transacción de quien llama. Calcula la lista sin
 * candados, toma (si puede) la conexión de la última, y toma la fila de la señal como el último
 * candado. Si otro la escribió mientras tanto, la vuelve a calcular ya con la fila tomada: el último
 * que escribe ve lo que dejaron los anteriores (`read committed`).
 *
 * La fila de la familia se crea, la primera vez, recién después de la conexión (ADR 0118, "El orden
 * de los candados"): una fila nueva retiene a quien la quiera insertar hasta que se confirma, y con
 * ella insertada antes, quien corre esperaba la conexión de la activa reteniendo la señal, mientras
 * el pedido de un refresco esperaba la señal con esa conexión tomada.
 */
export async function writeSignal(
  exec: DatabaseExecutor,
  input: SignalWrite,
): Promise<SignalWritten> {
  const before = await previousSignal(exec, input.family);
  let previous: PreviousSignal = before;
  let list = await computeSignal(exec, input, previous);
  const held = new Set(input.held ?? []);
  if (list.active !== null && !held.has(list.active.connectionId) && input.lockConnection) {
    if (await tryLockConnection(exec, list.active.connectionId)) {
      held.add(list.active.connectionId);
    }
  }
  if (input.lockConnection) await setLockTimeout(exec, SIGNAL_LOCK_WAIT_MS);
  await exec.insert(queryJobSignal).values({ family: input.family }).onConflictDoNothing();
  const [locked] = await exec
    .select({
      version: queryJobSignal.version,
      members: queryJobSignal.members,
      granted: queryJobSignal.granted,
      lastGranted: queryJobSignal.lastGranted,
    })
    .from(queryJobSignal)
    .where(eq(queryJobSignal.family, input.family))
    .for("update");
  if (locked === undefined) throw new Error("The query job signal row is missing");
  if (locked.version !== before.version) {
    previous = await previousSignal(exec, input.family);
    list = await computeSignal(exec, input, previous);
  }
  const last = list.members[list.members.length - 1];
  const lastGranted =
    list.active === null ||
    held.has(list.active.connectionId) ||
    (locked.lastGranted && last !== undefined && locked.members.at(-1) === last);
  // Un refresco queda concedido si su conexión se vio llena mientras seguía en la lista: al escribir
  // esta, en un intento de quien escribe, o antes (lo concedido de la anterior, si sigue en ella).
  const attempted = input.attempted ?? new Set<string>();
  const granted = list.members.filter(
    (id) =>
      list.refresh.has(id) && (list.full.has(id) || attempted.has(id) || previous.granted.has(id)),
  );
  const changed =
    !sameList(locked.members, list.members) ||
    !sameList(locked.granted, granted) ||
    locked.lastGranted !== lastGranted;
  let version = locked.version;
  if (changed || input.renew) {
    const [written] = await exec
      .update(queryJobSignal)
      .set({
        members: list.members,
        granted,
        lastGranted,
        ...(changed ? { version: sql`${queryJobSignal.version} + 1`, writtenAt: sql`now()` } : {}),
        ...(input.renew ? { renewedAt: sql`now()` } : {}),
      })
      .where(eq(queryJobSignal.family, input.family))
      .returning({ version: queryJobSignal.version });
    version = written?.version ?? version;
  }
  return { members: list.members, active: list.active, version, lastGranted, granted };
}

/**
 * La activa de una señal recién escrita tal como la ve quien la lee (`signalActive`): la última de la
 * lista solo cuenta con `last_granted`. Sin eso, `null`: nadie le retiene lugar.
 */
export function countedActive(written: SignalWritten): SignalActive | null {
  const { active } = written;
  if (active === null) return null;
  if (written.members.at(-1) === active.id && !written.lastGranted) return null;
  return active;
}

/**
 * Lo que hace quien va a correr: en su propia transacción, escribe y renueva la señal de una familia,
 * con el candado de la conexión de la última. Devuelve la lista, para intentar primero a la activa.
 */
export async function refreshSignal(
  db: Database,
  input: SignalInput & { attempted?: ReadonlySet<string> | undefined },
): Promise<SignalWritten> {
  return db.transaction(
    (tx: DatabaseExecutor) => writeSignal(tx, { ...input, lockConnection: true, renew: true }),
    SLOT_ISOLATION,
  );
}

/**
 * Lo que hace quien pidió una consulta larga, después de confirmarla y sin el candado de su persona
 * (ADR 0118, segunda ronda, "El pedido y la señal"): en su propia transacción, escribe la señal de
 * una familia con la espera de quien corre. Cambia la lista, no el reloj. Si no se escribe, no se
 * pierde nada: cada escritura arma la lista entera desde la cola, y la siguiente la incluye.
 */
export async function requestSignal(db: Database, input: SignalInput): Promise<SignalWritten> {
  return db.transaction(async (tx: DatabaseExecutor) => {
    await setLockTimeout(tx, SIGNAL_LOCK_WAIT_MS);
    return writeSignal(tx, { ...input, lockConnection: false, renew: false });
  }, SLOT_ISOLATION);
}
