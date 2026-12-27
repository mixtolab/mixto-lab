/**
 * Concurrencia por conexión (tarea 11 de F1, ADR 0034): cuántas consultas corren a la vez contra
 * una misma fuente, sumando todas las instancias, y una cola corta para las que no caben.
 *
 * El estado vive en la base, en filas con vencimiento (`query_slot`), y se toma y se suelta en
 * transacciones cortas bajo el bloqueo de la fila de la conexión (`for no key update`, y nunca
 * esperándolo más que un tramo corto: ADR 0034, "El candado del reparto"). Nada depende de la memoria de
 * un proceso ni de una conexión a la base que dure más que la transacción: sirve con varias
 * instancias y con un intermediario de conexiones en modo transacción (ADR 0017). Una fila
 * vence sola, así un proceso que se cayó no deja la conexión ocupada para siempre.
 *
 * Desde la tarea 24 (ADR 0114) el reparto también cuida a la persona: nunca más de N consultas de
 * primer plano suyas corriendo en todas las conexiones, a lo más Q esperando en una conexión, y en
 * una conexión de tope 3 o más siempre queda un lugar para otra persona. Para contar lo de una
 * persona sin que dos pasos lo cuenten a la vez, cada paso toma primero la fila de la persona
 * (`query_person_lock`) y después la de la conexión, siempre en ese orden, en una transacción en
 * `read committed`.
 *
 * Quién recibe el lugar que se libera: entre los que pueden tomarlo (la conexión tiene lugar, su
 * persona no está en su tope, y si es de segundo plano la conexión no le dio ya la mitad), el que
 * lleva menos lugares de su persona en esta conexión; si empatan, el que llegó primero. Quien no
 * puede tomarlo (su persona está en su tope) no frena a los que esperan detrás.
 *
 * Desde otro cambio (ADR 0118, segunda ronda) la consulta larga que la próxima toma va a correr retiene su
 * lugar: la señal (`query_job_signal`, ver `query-signal.ts`) nombra, por familia, a lo más una activa
 * en toda la instalación. Quien espera en la cola directa de su conexión la ve como un asiento más y
 * le deja el lugar que le toca. Las demás consultas largas no retienen nada. Ver `signalSeats`.
 */
import { AppError, type Logger } from "@mixto/core";
import {
  connection,
  type Database,
  type DatabaseExecutor,
  queryJob,
  queryPersonLock,
  querySlot,
} from "@mixto/db";
import { cancelledError } from "@mixto/query";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";

export interface SlotPolicy {
  /** Cuántas corren a la vez. */
  maxConcurrent: number;
  /** Cuántas pueden esperar su turno, como máximo. */
  maxWaiting: number;
  /** Cuánto espera cada una, como máximo. */
  maxWaitMs: number;
  /**
   * Cuántas consultas de primer plano puede tener corriendo una persona, sumando todas sus
   * conexiones. Sin él, el de la conexión: un tope por persona mayor que el total no es un error,
   * manda el menor.
   */
  maxPerPerson?: number;
  /** Cuántas puede tener una persona esperando en la cola de una conexión. Sin él, `maxWaiting`. */
  maxWaitingPerPerson?: number;
}

/**
 * En una conexión de tope 3 o más, una persona ocupa a lo más el tope menos 1: siempre queda un
 * lugar para otra. Con tope 1 o 2 no hay reserva (ADR 0114: una persona puede ocupar la conexión
 * entera, y quien trabaja solo pierde un lugar con tope 3 o más).
 */
export function personShareOnConnection(cap: number): number {
  return cap >= 3 ? cap - 1 : cap;
}

/**
 * Cuántos lugares de una conexión pueden estar ocupados por trabajos de segundo plano (refrescos y
 * precalentado): la mitad hacia abajo, y uno como mínimo. Con tope 1 la mitad es cero y el segundo
 * plano nunca correría: se le deja el único lugar, pero detrás de quien llegó antes (ADR 0114).
 */
export function backgroundShare(cap: number): number {
  return Math.max(1, Math.floor(cap / 2));
}

/**
 * Sin lugar por su conexión: está llena o, para una de segundo plano, su mitad ya está tomada aunque
 * queden lugares libres. Es una sola función a propósito (revisión de la segunda ronda): la
 * usan el reparto (`planSeats`), que es con lo que quien escribe la señal anota a una consulta como
 * sin lugar, y quien lee la señal para saber cuál es la activa (`looksFull`, `signalSeats`). Con dos
 * reglas distintas, un refresco sin lugar por la mitad quedaba anotado como sin lugar y, al leerlo,
 * pasaba por la activa: no podía tomar su lugar, y la que sí podía en otra conexión dejaba de retener.
 */
export function noRoom(
  background: boolean,
  running: number,
  backgroundRunning: number,
  cap: number,
): boolean {
  return running >= cap || (background && backgroundRunning >= backgroundShare(cap));
}

/** La política de una conexión: la de la instalación, bajada por lo que la conexión pida. */
export function slotPolicyFor(install: SlotPolicy, connectionMax: number | null): SlotPolicy {
  return {
    ...install,
    maxConcurrent: Math.min(install.maxConcurrent, connectionMax ?? install.maxConcurrent),
  };
}

/** Por qué no entra una consulta ahora: la conexión no tiene lugar, o su persona está en su tope. */
export type SlotBlock = "connection" | "person";

export interface SlotOptions {
  /** De quién es la consulta. Los topes por persona cuentan sus lugares en todas las conexiones. */
  userId: string;
  /** Cuánto se queda el lugar, como máximo, aunque quien lo tomó no lo suelte. */
  holdMs: number;
  /** Con `false` no se espera: si no hay lugar, `acquireSlot` devuelve `null`. */
  wait: boolean;
  /**
   * De segundo plano (refrescos de lo vencido y precalentado): nadie espera su respuesta. No cuenta
   * para los topes de la persona, y la conexión le da a lo más la mitad de sus lugares.
   */
  background?: boolean | undefined;
  /**
   * Desde cuándo está pidiendo quien no espera en la cola (`wait: false`, la cola de consultas
   * largas): su turno es el de su llegada y no el de cada vez que vuelve a preguntar. Así una
   * consulta larga que lleva más que cualquiera de las que esperan no queda detrás de las que
   * llegaron después.
   */
  arrivedAt?: Date | undefined;
  /** Se activa si quien espera deja de esperar. */
  signal?: AbortSignal | undefined;
  /**
   * Cómo duerme quien espera su turno entre un sondeo y el siguiente. Por omisión, `pause`. Toda
   * espera de la cola pasa por aquí, así quien la prueba la recibe desde afuera: ve si una
   * respuesta durmió y le puede dar una espera corta, sin medir tiempo (ADR 0092, revisión). Debe volver cuando `signal` se activa.
   */
  sleep?: ((ms: number, signal: AbortSignal | undefined) => Promise<void>) | undefined;
  /**
   * Se llama dentro de la misma transacción que toma el lugar, con su número: lo que hace queda
   * hecho o deshecho junto con el lugar (otro cambio: tomar el lugar y anotarlo en la consulta no son dos
   * escrituras). Debe ser corta: corre con los candados de la persona y de la conexión tomados.
   */
  onTaken?: ((tx: DatabaseExecutor, slotId: string) => Promise<boolean | undefined>) | undefined;
  /**
   * El intento de una consulta larga (`wait: false`), con su número y su hora de llegada. Si hay
   * lugar, la fila del lugar lleva el número de la consulta (`query_slot.id = query_job.id`). Si no,
   * devuelve `null` sin escribir nada: la consulta larga no espera dentro de la llamada (ADR 0034) ni
   * deja una fila en la cola (ADR 0118, segunda ronda: lo que retiene lugar es la señal). Con `turn`,
   * el paso toma el candado de la fila de la consulta antes de tocar ninguna fila de lugar (consulta →
   * lugar, el orden con que `finish` cierra una consulta). `onTaken` corre con ese candado tomado,
   * antes de escribir la fila del lugar, y `false` dice que la consulta ya no está pendiente y no se
   * toma el lugar.
   */
  turn?: TurnOptions | undefined;
  /** Se llama al soltar el lugar que tomó esta petición (ver `slotById`). */
  afterRelease?: ((connectionId: string) => void) | undefined;
  /** Por qué no hubo lugar la última vez que se miró (para quien no espera y recibe `null`). */
  explain?: ((block: SlotBlock) => void) | undefined;
  /** Dónde se avisa que las instancias usan topes distintos (`query.slots.policy_mismatch`). */
  logger?: Pick<Logger, "warn"> | undefined;
  /**
   * Se llama dentro de cada paso, con sus candados tomados, después de leer el estado de la conexión
   * y la señal y antes de decidir. Es para las pruebas: ordenan dos pasos con una barrera, sin
   * esperas de tiempo (ADR 0118, segunda ronda, "Lo que se supone"). Nadie más la usa.
   */
  afterLook?: (() => Promise<void>) | undefined;
}

/** El intento de una consulta larga (`SlotOptions.turn`). */
export interface TurnOptions {
  /** El número de la consulta larga: es también el de su fila en `query_slot` si toma lugar. */
  id: string;
  /** Cuándo se pidió: su turno es el de su llegada y no el de cada vez que vuelve a intentar. */
  arrivedAt: Date;
}

export interface Slot {
  readonly id: string;
  /** Suelta el lugar. Soltarlo dos veces no es un error. */
  release(): Promise<void>;
}

/**
 * Un lugar tomado en una conexión, por su número. Lo usan los trabajos entre una llamada y otra.
 * `afterRelease` corre al soltarlo, con la conexión: en modo servidor, despierta a la corredora de
 * consultas largas (ADR 0118).
 */
export function slotById(
  db: Database,
  id: string,
  afterRelease?: (connectionId: string) => void,
): Slot {
  return {
    id,
    async release() {
      const [gone] = await db
        .delete(querySlot)
        .where(eq(querySlot.id, id))
        .returning({ connectionId: querySlot.connectionId });
      if (gone === undefined) return;
      try {
        afterRelease?.(gone.connectionId);
      } catch {
        // Despertar es una ayuda: no deshace haber soltado el lugar.
      }
    },
  };
}

/** Cierto si el lugar sigue tomado (`running`) y no venció: una fila que espera no es un lugar. */
export async function slotExists(db: Database, id: string): Promise<boolean> {
  const [row] = await db
    .select({ id: querySlot.id })
    .from(querySlot)
    .where(
      and(
        eq(querySlot.id, id),
        eq(querySlot.state, "running"),
        sql`${querySlot.expiresAt} >= now()`,
      ),
    );
  return row !== undefined;
}

/** Lo que el reparto vio de los topes de las demás instancias, para avisarlo. */
interface Mismatch {
  own: { maxConcurrent: number; maxPerPerson: number };
  seen: { maxConcurrent: number[]; maxPerPerson: number[] };
}

type Step =
  | { kind: "taken"; id: string; mismatch?: Mismatch }
  | { kind: "waiting"; id: string; block: SlotBlock; mismatch?: Mismatch }
  | { kind: "full"; block: SlotBlock; reason: "queue_full" | "person_full"; mismatch?: Mismatch }
  | { kind: "missing" }
  /** El candado de la conexión no se soltó en el tramo: no se tocó nada, se vuelve a intentar. */
  | { kind: "contended" };

/**
 * Cuánto espera un paso del reparto los candados de la base, como máximo, en cada intento. Es un
 * tramo corto a propósito: pasado, el paso se deshace entero y quien lo pidió mira su señal y lo
 * que le queda de `maxWaitMs` antes de intentarlo de nuevo. Así ningún candado ajeno (una
 * transacción lenta que cambia la conexión) deja una llamada colgada, ni la señal sin efecto, ni
 * al plazo de una sentencia de la base (ADR 0088) cortando la conexión en medio de la espera.
 */
export const LOCK_WAIT_MS = 250;

/**
 * Cuántas veces un paso del reparto esperó un candado más que su tramo (`lock_timeout`) y se
 * deshizo para reintentar (`contended`), y cuántas la base lo deshizo por un interbloqueo
 * (`deadlocked`, 40P01). Es una medida de esta instancia (punto 2): la prueba de carga la
 * lee. Nunca le llega a nadie como error: se reintenta dentro del plazo de la espera.
 */
export const slotCounters = { contended: 0, deadlocked: 0 };

/** El código de un error de la base, buscado en la cadena de `cause` que arma drizzle. */
function databaseErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && typeof current === "object" && current !== null; depth++) {
    if ("code" in current && typeof current.code === "string") return current.code;
    current = "cause" in current ? current.cause : undefined;
  }
  return undefined;
}

/** Cierto si el error, o alguno de los que envuelve (`cause`), tiene ese código de la base. */
function hasDatabaseCode(error: unknown, code: string): boolean {
  let current: unknown = error;
  // drizzle pone el error del controlador en `cause`, y puede haber más de uno envuelto.
  for (let depth = 0; depth < 6 && typeof current === "object" && current !== null; depth++) {
    if ("code" in current && current.code === code) return true;
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}

/** Cierto si el error es el de un candado que no se soltó a tiempo (`lock_timeout`, 55P03). */
export function isLockTimeout(error: unknown): boolean {
  return hasDatabaseCode(error, "55P03");
}

/**
 * Cierto si la base deshizo la transacción por un interbloqueo (40P01, ADR 0118, "El orden de los
 * candados"). Como con el 55P03, no quedó nada escrito y se puede volver a intentar. Postgres se lo
 * da a quien revisa el interbloqueo, y revisa quien lleva `deadlock_timeout` esperando: un camino
 * que espera menos (`LOCK_WAIT_MS`) sale antes por 55P03, salvo en una instalación con un
 * `deadlock_timeout` más corto.
 */
export function isDeadlock(error: unknown): boolean {
  return hasDatabaseCode(error, "40P01");
}

const interval = (ms: number) =>
  sql`(${Math.max(1, Math.round(ms))}::int * interval '1 millisecond')`;

/**
 * Cuánto vive el turno de quien espera si deja de mirar. Quien espera lo renueva en cada vuelta
 * (a lo más cada 250 ms): si su proceso se cae, su turno se va en unos segundos y no deja
 * detenidos a los que vienen detrás hasta que se acabe su espera entera (revisión).
 */
export const WAITING_TTL_MS = 5000;

/**
 * Toma la fila de la persona (`for no key update`), creándola la primera vez. Va siempre antes que
 * la de la conexión: ese orden, el mismo en todos los caminos, es lo que evita el interbloqueo
 * entre dos personas y dos conexiones. Es una fila propia y no la de `user`, que escriben el
 * perfil, la entrada por OIDC y las sesiones. Con `lock_timeout` ya puesto, un candado que no se
 * suelta termina en 55P03 y el paso se deshace.
 */
export async function lockPerson(tx: DatabaseExecutor, userId: string): Promise<void> {
  const mine = () =>
    tx
      .select({ id: queryPersonLock.userId })
      .from(queryPersonLock)
      .where(eq(queryPersonLock.userId, userId))
      .for("no key update");
  if ((await mine()).length > 0) return;
  try {
    await tx.insert(queryPersonLock).values({ userId }).onConflictDoNothing();
  } catch (error) {
    if (databaseErrorCode(error) === "23503") throw new AppError("not_found", "Person not found");
    throw error;
  }
  // Si otro la creó a la vez, el `insert` esperó a que confirmara y no hizo nada: ahora está.
  if ((await mine()).length === 0) throw new AppError("internal", "The person lock was not saved");
}

/** `set_config('lock_timeout', …)` local a la transacción. Un entero de 1 en adelante: con 0 no hay plazo. */
export function setLockTimeout(tx: DatabaseExecutor, ms: number) {
  return tx.execute(
    sql`select set_config('lock_timeout', ${`${Math.max(1, Math.floor(ms))}ms`}, true)`,
  );
}

/**
 * Las transacciones del reparto corren en `read committed` a propósito, y no en lo que la base
 * traiga por defecto: con `repeatable read` el paso vería los lugares de antes de esperar el candado
 * y el tope no se sostendría (ADR 0034 lo suponía; el ADR 0114 lo pide y lo prueba).
 */
export const SLOT_ISOLATION = { isolationLevel: "read committed" } as const;

/** Cuánto se reintenta, como máximo, un candado de la persona que no se suelta, antes de rechazar. */
export const PERSON_LOCK_BUDGET_MS = 5000;

/**
 * Corre `work` en una transacción con el candado de la persona tomado, en `read committed`. Es lo
 * que usa quien cuenta algo de la persona y escribe según lo contado (el tope de consultas largas):
 * dos pedidos a la vez, en dos instancias, se ponen en fila y el segundo cuenta lo que dejó el
 * primero. Un candado que no se suelta en un tramo se reintenta hasta `budgetMs`; pasado eso, el
 * pedido se rechaza como `rate_limited` (`person_busy`), nunca como otro error.
 */
export async function inPersonLock<T>(
  db: Database,
  userId: string,
  work: (tx: DatabaseExecutor) => Promise<T>,
  budgetMs: number = PERSON_LOCK_BUDGET_MS,
): Promise<T> {
  const started = performance.now();
  for (;;) {
    try {
      return await db.transaction(async (tx: DatabaseExecutor) => {
        await setLockTimeout(tx, LOCK_WAIT_MS);
        await lockPerson(tx, userId);
        return work(tx);
      }, SLOT_ISOLATION);
    } catch (error) {
      // Un candado que no se soltó a tiempo, o un interbloqueo: la transacción se deshizo entera.
      const cause = isLockTimeout(error) ? "lock_timeout" : isDeadlock(error) ? "deadlock" : null;
      if (cause === null) throw error;
      if (cause === "lock_timeout") slotCounters.contended += 1;
      else slotCounters.deadlocked += 1;
      if (performance.now() - started >= budgetMs) {
        throw new AppError("rate_limited", "You have too many requests in progress", {
          details: { reason: "person_busy", cause },
        });
      }
    }
  }
}

/** Un asiento en la cola de una conexión: quien espera su turno, o la consulta larga que retiene lugar. */
export interface PlanSeat {
  id: string;
  userId: string;
  background: boolean;
  /** La hora de llegada, en milisegundos. */
  createdAt: number;
  /**
   * `direct`: quien espera en la cola directa. `turn`: una consulta larga, la activa de la señal o la
   * que intenta ahora. `me`: quien pide ahora por la cola directa, haya o no escrito su fila.
   */
  kind: "direct" | "turn" | "me";
}

/** Lo de primer plano que tiene corriendo una persona, en cualquier conexión. */
export interface HeldSlot {
  userId: string;
  connectionId: string;
  maxPerPerson: number;
}

export interface PlanInput {
  /** El tope de la conexión de quien pregunta (ya bajado por la conexión). */
  maxConcurrent: number;
  /** El tope por persona de quien pregunta. */
  maxPerPerson: number;
  connectionId: string;
  running: readonly { background: boolean; maxConcurrent: number }[];
  held: readonly HeldSlot[];
  seats: readonly PlanSeat[];
}

export interface Plan {
  /** El tope que vale: el menor entre el propio y los de los lugares que están corriendo. */
  cap: number;
  /** Cuántos lugares hay libres. */
  free: number;
  /** Por qué no puede tomar un lugar ahora un asiento; `null` si puede. */
  blockOf(seat: PlanSeat): SlotBlock | null;
  /** Los asientos que pueden tomar un lugar, en el orden en que se reparten. */
  order: readonly PlanSeat[];
  /**
   * Los asientos que tienen un lugar esperándolos: de `order`, los primeros que caben en los lugares
   * libres contando los que van delante. Un asiento que ya no podría tomar el suyo cuando los de
   * delante tomen el que les toca (su persona llegaría a su tope, o el segundo plano a su mitad) no
   * está aquí: no retiene nada.
   */
  seated: readonly PlanSeat[];
  /**
   * Por qué no tiene lugar un asiento de `order` que no está en `seated`: los asientos de delante
   * dejan a su persona en su tope (`person`), o no quedan lugares para él (`connection`).
   */
  waitOf(seat: PlanSeat): SlotBlock;
}

/**
 * La función con que se reparte el lugar que se libera. La usan el paso del reparto (que decide si
 * quien pide toma el lugar) y quien escribe la señal (`writeSignal`, que mira si una consulta larga
 * tiene lugar): una sola, para que nunca digan cosas distintas.
 *
 * Entre los asientos que pueden tomar un lugar (la conexión tiene lugar; su persona está bajo su tope
 * y bajo el tope menos 1 de la conexión; si es de segundo plano, la conexión no le dio ya la mitad),
 * van primero los de quien lleva menos lugares de su persona en la conexión, contando como ya
 * ocupados los asientos suyos que van delante: una persona con tres esperando no se pone delante de
 * otra con uno. Si empatan, el que llegó primero. Los primeros `free` de esa lista que siguen pudiendo
 * tomar un lugar cuando los de delante toman el suyo son los que tienen un lugar esperándolos
 * (`seated`): un asiento de consulta larga delante retiene a lo más un lugar, y quien espera en la
 * cola directa toma el siguiente. Desde la segunda ronda hay a lo más una consulta larga por
 * familia retenida en toda la instalación (la activa de la señal).
 *
 * Los topes se cuentan también entre los asientos: cada asiento que recibe lugar
 * suma a su persona, y si es de segundo plano, a la mitad de la conexión. Sin eso, cuatro refrescos de
 * cuatro personas retenían los cuatro lugares de una conexión de tope 4, donde el segundo plano corre
 * a lo más dos a la vez, y nadie entraba por la cola directa con la conexión vacía. Un asiento que no
 * puede tomar su lugar no retiene ninguno ni frena a los de detrás.
 */
export function planSeats(input: PlanInput): Plan {
  const cap = Math.min(input.maxConcurrent, ...input.running.map((slot) => slot.maxConcurrent));
  const share = personShareOnConnection(cap);
  const bgCap = backgroundShare(cap);
  const bgRunning = input.running.filter((slot) => slot.background).length;
  const heldBy = (userId: string) => input.held.filter((slot) => slot.userId === userId);
  const totalOf = (userId: string) => heldBy(userId).length;
  const hereOf = (userId: string) =>
    heldBy(userId).filter((slot) => slot.connectionId === input.connectionId).length;
  const personCapOf = (userId: string) =>
    Math.min(input.maxPerPerson, ...heldBy(userId).map((slot) => slot.maxPerPerson));

  const blockOf = (seat: PlanSeat): SlotBlock | null => {
    if (noRoom(seat.background, input.running.length, bgRunning, cap)) return "connection";
    // Lo de segundo plano no cuenta para los topes de la persona.
    if (seat.background) return null;
    if (totalOf(seat.userId) >= personCapOf(seat.userId)) return "person";
    if (hereOf(seat.userId) >= share) return "person";
    return null;
  };
  const byArrival = (a: PlanSeat, b: PlanSeat) =>
    a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const able = input.seats.filter((seat) => blockOf(seat) === null).sort(byArrival);
  // El lugar que le toca a cada asiento de una persona cuenta los que van delante de ella.
  const ahead = new Map<string, number>();
  const rank = new Map<PlanSeat, number>();
  for (const seat of able) {
    const before = ahead.get(seat.userId) ?? 0;
    rank.set(seat, hereOf(seat.userId) + before);
    ahead.set(seat.userId, before + 1);
  }
  const order = [...able].sort(
    (a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0) || byArrival(a, b),
  );
  const free = Math.max(0, cap - input.running.length);
  // Quién tiene un lugar esperándolo: se recorre el orden y cada asiento que recibe lugar cuenta para
  // los topes de los que vienen detrás.
  const seated: PlanSeat[] = [];
  const overPerson = new Set<PlanSeat>();
  let bgSeated = 0;
  const seatedOf = new Map<string, number>();
  for (const seat of order) {
    if (seated.length >= free) break;
    if (seat.background) {
      if (bgRunning + bgSeated >= bgCap) continue;
      bgSeated += 1;
    } else {
      const mine = seatedOf.get(seat.userId) ?? 0;
      if (
        totalOf(seat.userId) + mine >= personCapOf(seat.userId) ||
        hereOf(seat.userId) + mine >= share
      ) {
        overPerson.add(seat);
        continue;
      }
      seatedOf.set(seat.userId, mine + 1);
    }
    seated.push(seat);
  }
  const waitOf = (seat: PlanSeat): SlotBlock => (overPerson.has(seat) ? "person" : "connection");
  return { cap, free, blockOf, order, seated, waitOf };
}

interface ConnectionState {
  running: { background: boolean; maxConcurrent: number }[];
  /** Todas las filas vigentes de la conexión, para ver si los topes coinciden entre instancias. */
  rows: { maxConcurrent: number; maxPerPerson: number }[];
  /** Quienes esperan en la cola directa: todas las filas `waiting` vigentes. */
  waiting: { id: string; userId: string; background: boolean; createdAt: Date }[];
  held: HeldSlot[];
}

/**
 * Lo que el reparto necesita saber de unas conexiones, sin candados: los lugares que corren, quienes
 * esperan en la cola directa y lo de primer plano que tienen las personas implicadas en todas sus
 * conexiones. Lee todas las conexiones de una vez: quien escribe la señal mira varias.
 */
export async function readStates(
  exec: DatabaseExecutor,
  connectionIds: readonly string[],
  extraUsers: readonly string[],
): Promise<Map<string, ConnectionState>> {
  const states = new Map<string, ConnectionState>();
  if (connectionIds.length === 0) return states;
  for (const id of connectionIds) states.set(id, { running: [], rows: [], waiting: [], held: [] });
  const rows = await exec
    .select({
      id: querySlot.id,
      connectionId: querySlot.connectionId,
      state: querySlot.state,
      userId: querySlot.userId,
      background: querySlot.background,
      maxConcurrent: querySlot.maxConcurrent,
      maxPerPerson: querySlot.maxPerPerson,
      createdAt: querySlot.createdAt,
    })
    .from(querySlot)
    .where(
      and(
        inArray(querySlot.connectionId, [...connectionIds]),
        sql`${querySlot.expiresAt} >= now()`,
      ),
    );
  for (const row of rows) {
    const state = states.get(row.connectionId);
    if (state !== undefined) addRow(state, row);
  }
  const users = [
    ...new Set([
      ...extraUsers,
      ...rows.filter((row) => row.state === "waiting").map((row) => row.userId),
    ]),
  ];
  if (users.length > 0) {
    const held = await exec
      .select({
        userId: querySlot.userId,
        connectionId: querySlot.connectionId,
        maxPerPerson: querySlot.maxPerPerson,
      })
      .from(querySlot)
      .where(
        and(
          inArray(querySlot.userId, users),
          eq(querySlot.state, "running"),
          eq(querySlot.background, false),
          sql`${querySlot.expiresAt} >= now()`,
        ),
      );
    for (const state of states.values()) state.held = held;
  }
  return states;
}

/** Una fila vigente de `query_slot`, como la cuenta el reparto. */
interface LiveSlot {
  id: string;
  connectionId: string;
  state: "running" | "waiting";
  userId: string;
  background: boolean;
  maxConcurrent: number;
  maxPerPerson: number;
  createdAt: Date;
}

function addRow(state: ConnectionState, row: LiveSlot): void {
  state.rows.push(row);
  if (row.state === "running") {
    state.running.push({ background: row.background, maxConcurrent: row.maxConcurrent });
  } else {
    state.waiting.push(row);
  }
}

/**
 * Lo que mira un paso del reparto, con los candados de la persona y de la conexión ya tomados, en una
 * sola sentencia: limpia lo vencido de la conexión, lee la señal (y anota la versión leída),
 * las filas vigentes de la conexión y lo de primer plano que tienen las personas implicadas en todas
 * sus conexiones. Antes eran cuatro idas y vueltas con el candado de la persona tomado, y entre una y
 * otra la transacción quedaba `idle in transaction` esperando a Node: con la CPU llena, los pedidos de
 * una misma persona hacían fila detrás de ese tiempo (ADR 0201).
 *
 * Todo sale de la misma foto. La limpieza no se ve en lo que se lee, pero no hace falta: lo que borra
 * está vencido y lo leído filtra `expires_at >= now()`. Las personas implicadas son las mismas que
 * antes: quien pide, quienes esperan en la cola directa de la conexión y las de la señal en ella.
 */
export function lookStatement(connectionId: string, userId: string): SQL {
  return sql`
    with cleaned as (
      -- Salta las vencidas que otro tiene tomadas (ADR 0118, "El orden de los candados").
      delete from query_slot where id in (
        select id from query_slot
        where connection_id = ${connectionId} and expires_at < now()
        for update skip locked
      )
      returning id
    ),
    sig as (${signalStatement(true)}),
    live as (
      select id, connection_id, state, user_id, background, max_concurrent, max_per_person, created_at
      from query_slot
      where connection_id = ${connectionId} and expires_at >= now()
    ),
    users as (
      select ${userId}::uuid as user_id
      union select user_id from live where state = 'waiting'
      union select user_id from sig where connection_id = ${connectionId} and user_id is not null
    ),
    held as (
      select user_id, connection_id, max_per_person
      from query_slot
      where user_id in (select user_id from users) and state = 'running' and not background
        and expires_at >= now()
    )
    select
      (select coalesce(json_agg(sig order by sig.family, sig.ord), '[]'::json) from sig) as signal,
      (select coalesce(json_agg(live), '[]'::json) from live) as live,
      (select coalesce(json_agg(held), '[]'::json) from held) as held`;
}

async function look(
  exec: DatabaseExecutor,
  connectionId: string,
  userId: string,
): Promise<{ signal: SignalMember[]; state: ConnectionState }> {
  const result = await exec.execute<{
    signal: SignalRow[];
    live: {
      id: string;
      connection_id: string;
      state: "running" | "waiting";
      user_id: string;
      background: boolean;
      max_concurrent: number;
      max_per_person: number;
      created_at: string;
    }[];
    held: { user_id: string; connection_id: string; max_per_person: number }[];
  }>(lookStatement(connectionId, userId));
  const [row] = result.rows;
  if (row === undefined) throw new AppError("internal", "The slot state was not read");
  const state: ConnectionState = { running: [], rows: [], waiting: [], held: [] };
  for (const slot of row.live) {
    addRow(state, {
      id: slot.id,
      connectionId: slot.connection_id,
      state: slot.state,
      userId: slot.user_id,
      background: slot.background,
      maxConcurrent: slot.max_concurrent,
      maxPerPerson: slot.max_per_person,
      createdAt: new Date(slot.created_at),
    });
  }
  state.held = row.held.map((slot) => ({
    userId: slot.user_id,
    connectionId: slot.connection_id,
    maxPerPerson: slot.max_per_person,
  }));
  return { signal: membersOf(row.signal), state };
}

/** El tope que vale en una conexión: el propio, bajado por los de los lugares que corren. */
export function capOf(maxConcurrent: number, state: Pick<ConnectionState, "running">): number {
  return Math.min(maxConcurrent, ...state.running.map((slot) => slot.maxConcurrent));
}

const seatOf = (
  row: { id: string; userId: string; background: boolean; createdAt: Date },
  kind: "direct" | "turn",
): PlanSeat => ({
  id: row.id,
  userId: row.userId,
  background: row.background,
  createdAt: row.createdAt.getTime(),
  kind,
});

// ── La señal (ADR 0118, segunda ronda) ────────────────────────────────────────────────────

/**
 * Cuánto vale la señal desde la última vez que la renovó alguien que corre (la llamada de tareas o
 * una corredora local). Un pedido o un cierre cambian la lista, nunca el reloj. Sin renovación por
 * este tiempo, nada retiene lugar y la cola directa queda como en main.
 */
export const SIGNAL_TTL_MS = 120_000;

/**
 * El nombre del ajuste local de la transacción donde el paso anota qué versión de la señal leyó
 * (`whole:<n>,async:<n>`). Lo lee el vigilante de la prueba de carga.
 */
export const SIGNAL_SEEN_SETTING = "mixto.signal_seen";

/** Una consulta de la señal, como la ve el paso: lo justo para saber si es la activa. */
export interface SignalMember {
  family: string;
  version: number;
  lastGranted: boolean;
  /** La renovó alguien que corre hace menos de `SIGNAL_TTL_MS`. */
  valid: boolean;
  /** El puesto en la lista, desde 1; `null` en la fila de una familia sin consultas. */
  ord: number | null;
  id: string | null;
  /**
   * Sin cancelación pedida, y en cola sin una toma vigente, o tomada por una llamada que todavía pide
   * su lugar (`running`, sin lugar ni trabajo lanzado y con la toma vigente). La que corre, se cerró o
   * se pidió cancelar ya no lo está. Si la que se está intentando dejara de estarlo, en ese rato su
   * conexión ya no le retenía el lugar y quien espera en la cola directa se lo quitaba.
   */
  pending: boolean;
  connectionId: string | null;
  userId: string | null;
  /** Ocupa la mitad del segundo plano en su conexión (un refresco o un precalentado). */
  background: boolean;
  /** Es un refresco de lo vencido: va detrás de lo que pidió una persona (ADR 0111). */
  refresh: boolean;
  /** Un refresco cuya conexión se vio llena mientras seguía en la lista: si es la activa, retiene. */
  granted: boolean;
  createdAt: Date | null;
  /** Lugares tomados en su conexión, y el menor tope con que se tomaron (`null` sin ninguno). */
  running: number;
  capSeen: number | null;
  /** De esos lugares, los de segundo plano: los que cuentan para la mitad del segundo plano. */
  backgroundRunning: number;
}

/** Una fila de la sentencia de la señal, como llega de la base o dentro de un `json`. */
type SignalRow = {
  family: string | null;
  version: string | number | null;
  last_granted: boolean | null;
  valid: boolean | null;
  ord: string | number | null;
  id: string | null;
  pending: boolean | null;
  connection_id: string | null;
  user_id: string | null;
  background: boolean | null;
  refresh: boolean | null;
  granted: boolean | null;
  created_at: Date | string | null;
  running: number | null;
  cap_seen: number | null;
  background_running: number | null;
};

function membersOf(rows: readonly SignalRow[]): SignalMember[] {
  return rows.flatMap((row) =>
    row.family === null
      ? []
      : [
          {
            family: row.family,
            version: Number(row.version ?? 0),
            lastGranted: row.last_granted === true,
            valid: row.valid === true,
            ord: row.ord === null ? null : Number(row.ord),
            id: row.id,
            pending: row.pending === true,
            connectionId: row.connection_id,
            userId: row.user_id,
            background: row.background === true,
            refresh: row.refresh === true,
            granted: row.granted === true,
            createdAt: row.created_at === null ? null : new Date(row.created_at),
            running: Number(row.running ?? 0),
            capSeen: row.cap_seen === null ? null : Number(row.cap_seen),
            backgroundRunning: Number(row.background_running ?? 0),
          },
        ],
  );
}

/**
 * Lee la señal de las dos familias, con lo que hace falta de cada consulta y de su conexión, en una
 * sola sentencia: todo es de la misma foto. El paso deja anotadas en la misma sentencia las versiones
 * leídas en `SIGNAL_SEEN_SETTING`, local a la transacción (`record`); quien escribe la señal la lee
 * sin anotar nada.
 */
export async function readSignal(
  exec: DatabaseExecutor,
  options: { record?: boolean } = {},
): Promise<SignalMember[]> {
  const result = await exec.execute<SignalRow>(signalStatement(options.record ?? true));
  return membersOf(result.rows);
}

/**
 * La sentencia de `readSignal`. Va aparte para que una prueba mire su costo estimado: corre en cada
 * paso del reparto, y si ese costo pasa el umbral del compilador de Postgres (`jit_above_cost`) cada
 * paso paga la compilación (revisión de la segunda ronda, ADR 0118).
 */
export function signalStatement(record: boolean): SQL {
  const ttl = interval(SIGNAL_TTL_MS);
  return sql`
    with s as (
      select family, version, last_granted, renewed_at, members, granted from query_job_signal
    ),
    seen as (
      select ${
        record
          ? sql`set_config(${SIGNAL_SEEN_SETTING},
        coalesce((select string_agg(family || ':' || version, ',' order by family) from s), 'none'),
        true)`
          : sql`null`
      } as v
    )
    select x.* from seen left join (
      select s.family, s.version, s.last_granted,
             coalesce(s.renewed_at > now() - ${ttl}, false) as valid,
             m.ord, m.id,
             coalesce(j.cancel_requested_at is null
                      and ((j.status = 'queued'
                            and (j.lease_until is null or j.lease_until < now()))
                           or (j.status = 'running' and j.slot_id is null and j.ticket is null
                               and j.lease_until >= now())), false) as pending,
             j.connection_id, j.user_id,
             coalesce(j.refresh_key is not null or j.origin = 'prewarm', false) as background,
             coalesce(j.refresh_key is not null, false) as refresh,
             coalesce(m.id = any(s.granted), false) as granted,
             j.created_at,
             r.running, r.cap_seen, r.background_running
      from s
      left join lateral unnest(s.members) with ordinality as m(id, ord) on true
      left join query_job j on j.id = m.id
      -- Los lugares tomados de la conexión de cada consulta, en una sola lectura. Con una subconsulta
      -- por cada número, el costo que estima Postgres sin estadísticas de la señal pasaba el umbral
      -- de su compilador (jit_above_cost) y cada paso del reparto pagaba la compilación (revisión de
      -- la segunda ronda, ADR 0118).
      left join lateral (
        select count(*)::int as running,
               min(q.max_concurrent)::int as cap_seen,
               (count(*) filter (where q.background))::int as background_running
        from query_slot q
        where q.connection_id = j.connection_id and q.state = 'running'
          and q.expires_at >= now()
      ) r on true
    ) x on true
    order by x.family, x.ord`;
}

/**
 * La activa de una familia: la primera de su lista que sigue pendiente y cuya conexión no está llena.
 *
 * - Una de la lista que ya no está pendiente (corre, se cerró, se pidió cancelarla) corta la lista:
 *   detrás de ella no hay activa hasta que se vuelva a escribir la señal. Así quien deja de estar
 *   pendiente nunca le pasa su lugar a otra sin que lo escriba alguien.
 * - Una sin lugar por su conexión (`isFull`: llena, o con la mitad del segundo plano tomada si es de
 *   segundo plano, `noRoom`) deja pasar a la siguiente (la cabeza de fila no frena a las de otras
 *   conexiones). Si su conexión se libera, pasa a ser la activa.
 * - La última solo cuenta si quien la escribió tenía tomada su conexión (`lastGranted`).
 * - Sin renovación por `SIGNAL_TTL_MS`, no hay activa.
 *
 * La activa no siempre retiene: ver `retains`. `list` es de una sola familia.
 */
export function signalActive(
  list: readonly SignalMember[],
  isFull: (member: SignalMember) => boolean,
): SignalMember | null {
  const sorted = list
    .filter((member) => member.id !== null)
    .sort((a, b) => (a.ord ?? 0) - (b.ord ?? 0));
  const head = sorted[0];
  if (head === undefined || !head.valid) return null;
  for (const [index, member] of sorted.entries()) {
    if (!member.pending || member.userId === null || member.connectionId === null) return null;
    if (isFull(member)) continue;
    if (index === sorted.length - 1 && !head.lastGranted) return null;
    return member;
  }
  return null;
}

/**
 * Si la activa retiene su lugar (ADR 0118, segunda ronda, D3). Lo de primer plano, siempre: la
 * llamada siguiente la corre primero (la activa honrada). Un refresco, solo si su conexión se vio
 * llena mientras seguía en la lista (`granted`): uno que tiene lugar y no corre es porque lo de primer
 * plano va antes (ADR 0111), y retenerle el lugar lo dejaba cerrado para nada.
 */
export const retains = (member: SignalMember): boolean => !member.refresh || member.granted;

/**
 * Una consulta sin lugar por su conexión, vista sin su candado: sus lugares tomados contra el menor
 * tope con que se tomaron, con la misma regla del reparto (`noRoom`).
 */
export const looksFull = (member: SignalMember): boolean =>
  member.capSeen !== null &&
  noRoom(member.background, member.running, member.backgroundRunning, member.capSeen);

/** Los lugares tomados de la conexión de quien pide, leídos bajo su candado, y el tope que vale. */
export interface OwnRoom {
  running: number;
  backgroundRunning: number;
  cap: number;
}

/**
 * Las consultas largas que retienen lugar en una conexión: la activa de cada familia, si es de esta
 * conexión y retiene (`signalActive`, `retains`).
 *
 * La conexión propia se mira con su estado de verdad (`own`, leído bajo su candado); las otras,
 * contando sus lugares tomados contra el menor tope con que se tomaron. En las dos, "sin lugar" es lo
 * mismo que para el reparto (`noRoom`). Leer otra conexión sin su candado solo puede quitarle retención
 * a esta, nunca agregar una espera que no venga de su cola.
 */
export function signalSeats(
  members: readonly SignalMember[],
  connectionId: string,
  own: OwnRoom,
): PlanSeat[] {
  const seats: PlanSeat[] = [];
  const families = new Map<string, SignalMember[]>();
  for (const member of members) {
    if (member.id === null) continue;
    families.set(member.family, [...(families.get(member.family) ?? []), member]);
  }
  for (const list of families.values()) {
    const active = signalActive(list, (member) =>
      member.connectionId === connectionId
        ? noRoom(member.background, own.running, own.backgroundRunning, own.cap)
        : looksFull(member),
    );
    if (
      active === null ||
      active.connectionId !== connectionId ||
      !retains(active) ||
      active.id === null ||
      active.userId === null ||
      active.createdAt === null
    ) {
      continue;
    }
    seats.push({
      id: active.id,
      userId: active.userId,
      background: active.background,
      createdAt: active.createdAt.getTime(),
      kind: "turn",
    });
  }
  return seats;
}

const MISMATCH_LOG_EVERY_MS = 60_000;
const mismatchLoggedAt = new Map<string, number>();

/** Avisa, a lo más una vez por minuto por conexión y por proceso, que los topes no coinciden. */
function reportMismatch(
  options: SlotOptions,
  connectionId: string,
  mismatch: Mismatch | undefined,
): void {
  if (mismatch === undefined || options.logger === undefined) return;
  const now = Date.now();
  const last = mismatchLoggedAt.get(connectionId);
  if (last !== undefined && now - last < MISMATCH_LOG_EVERY_MS) return;
  if (mismatchLoggedAt.size > 1000) mismatchLoggedAt.clear();
  mismatchLoggedAt.set(connectionId, now);
  options.logger.warn("query.slots.policy_mismatch", {
    connectionId,
    own: mismatch.own,
    seen: mismatch.seen,
  });
}

/**
 * Un paso del reparto, bajo el bloqueo de la persona y de la conexión: limpia lo vencido y, según
 * haya lugar, toma el lugar, se pone en la cola o dice que está llena. `waitingId` es la fila de
 * quien ya espera, si ya se puso en la cola. `lockWaitMs` es lo que puede esperar cualquier candado
 * del paso; si no se suelta, el paso se deshace y devuelve `contended`.
 */
async function step(
  db: Database,
  connectionId: string,
  policy: SlotPolicy,
  options: SlotOptions,
  waitingId: string | null,
  lockWaitMs: number,
): Promise<Step> {
  try {
    return await attempt(db, connectionId, policy, options, waitingId, lockWaitMs);
  } catch (error) {
    if (isLockTimeout(error)) {
      slotCounters.contended += 1;
      return { kind: "contended" };
    }
    // Un interbloqueo deshizo el paso entero, como un candado que no se soltó: se vuelve a intentar.
    if (isDeadlock(error)) {
      slotCounters.deadlocked += 1;
      return { kind: "contended" };
    }
    throw error;
  }
}

async function attempt(
  db: Database,
  connectionId: string,
  policy: SlotPolicy,
  options: SlotOptions,
  waitingId: string | null,
  lockWaitMs: number,
): Promise<Step> {
  const ownPerPerson = policy.maxPerPerson ?? policy.maxConcurrent;
  const ownQueuePerPerson = policy.maxWaitingPerPerson ?? policy.maxWaiting;
  const background = options.background === true;
  const { turn } = options;
  return db.transaction(async (tx: DatabaseExecutor) => {
    // Primera sentencia: vale para todo lo que sigue en la transacción.
    await setLockTimeout(tx, lockWaitMs);
    // Primero la persona y después la conexión, siempre.
    await lockPerson(tx, options.userId);
    // `for no key update` y no `for update`: los dos hacen fila a quien reparte, pero este no
    // choca con el `for key share` que toma cualquier inserción en una tabla que apunta a la
    // conexión (`dataset`, `materialization`, `file_upload`, `query_slot`...).
    const [row] = await tx
      .select({ id: connection.id })
      .from(connection)
      .where(eq(connection.id, connectionId))
      .for("no key update");
    if (!row) return { kind: "missing" };
    if (turn !== undefined) {
      // La consulta antes que cualquier fila de lugar: persona → conexión →
      // consulta → lugar. La limpieza de abajo borra filas de lugar vencidas. Sin este candado, el
      // paso las borraba y después esperaba su consulta en `onTaken`, al revés que quien cierra
      // consultas (`finish`, `failAbandoned`): los dos se esperaban el uno al otro y solo los separaba
      // `lock_timeout`. Con la consulta tomada primero, el paso ya no espera ninguna consulta mientras
      // tiene una fila de lugar. Solo toma el candado: qué pasa con una consulta que ya se cerró no
      // cambia (lo decide `onTaken`).
      await tx
        .select({ id: queryJob.id })
        .from(queryJob)
        .where(eq(queryJob.id, turn.id))
        .for("no key update");
    }
    // Limpia, lee la señal y el estado en una sola ida y vuelta (ADR 0201). La limpieza salta
    // las filas vencidas que otro tiene tomadas (ADR 0118, "El orden de los candados"): el paso nunca
    // espera una fila de lugar. Las escribe también quien da por perdidas las consultas largas
    // (`failAbandoned`), varias, en su orden y sin la conexión; esperarlas aquí, con la conexión
    // tomada y en el orden del recorrido, podía cruzarse con él. Una vencida no cuenta para nada (lo
    // leído mira solo las vigentes): la borra el paso siguiente. La señal se lee sin candado (ADR
    // 0118, segunda ronda): la escriben otros, y este paso solo necesita saber si una consulta larga
    // retiene lugar aquí. Con la señal se cuenta también lo que tiene corriendo la persona de su activa.
    const { signal, state } = await look(tx, connectionId, options.userId);
    const turns = signalSeats(signal, connectionId, {
      running: state.running.length,
      backgroundRunning: state.running.filter((slot) => slot.background).length,
      cap: capOf(policy.maxConcurrent, state),
    });
    await options.afterLook?.();

    // Quien ya esperaba: su fila de la cola directa. Si no está (la dieron por vencida tras una
    // pausa larga de su proceso), sigue abajo como si llegara de nuevo: vuelve a la cola, no falla.
    const mineId = turn === undefined ? waitingId : null;
    const mine = mineId === null ? undefined : state.waiting.find((slot) => slot.id === mineId);
    const me: PlanSeat = {
      id: mine?.id ?? turn?.id ?? "",
      userId: options.userId,
      background,
      // Quien llega y no está en la cola va detrás de todos, salvo que traiga su hora de llegada.
      createdAt:
        mine?.createdAt.getTime() ??
        turn?.arrivedAt.getTime() ??
        options.arrivedAt?.getTime() ??
        Number.POSITIVE_INFINITY,
      kind: turn === undefined ? "me" : "turn",
    };
    const plan = planSeats({
      maxConcurrent: policy.maxConcurrent,
      maxPerPerson: ownPerPerson,
      connectionId,
      running: state.running,
      held: state.held,
      seats: [
        ...state.waiting.filter((slot) => slot.id !== me.id).map((slot) => seatOf(slot, "direct")),
        ...turns.filter((seat) => seat.id !== me.id),
        me,
      ],
    });
    const myBlock = plan.blockOf(me);

    const mismatch: Mismatch | undefined = (() => {
      const seen = state.rows.filter(
        (slot) => slot.maxConcurrent !== policy.maxConcurrent || slot.maxPerPerson !== ownPerPerson,
      );
      if (seen.length === 0) return undefined;
      return {
        own: { maxConcurrent: policy.maxConcurrent, maxPerPerson: ownPerPerson },
        seen: {
          maxConcurrent: [...new Set(seen.map((slot) => slot.maxConcurrent))],
          maxPerPerson: [...new Set(seen.map((slot) => slot.maxPerPerson))],
        },
      };
    })();
    const withMismatch = <T extends Step>(result: T): T =>
      mismatch === undefined ? result : { ...result, mismatch };

    // Toma el lugar quien está entre los primeros `free` de los que pueden tomarlo: los asientos de
    // consultas largas que van delante retienen cada uno a lo más un lugar, y el que sigue lo toma.
    if (plan.seated.includes(me)) {
      const hold = interval(options.holdMs);
      const values = {
        connectionId,
        userId: options.userId,
        background,
        maxConcurrent: policy.maxConcurrent,
        maxPerPerson: ownPerPerson,
        state: "running" as const,
        expiresAt: sql`now() + ${hold}`,
      };
      if (turn !== undefined) {
        // Consulta → lugar, el orden con que `finish` cierra una consulta. Si la consulta ya no está
        // pendiente, no se toma el lugar.
        if ((await options.onTaken?.(tx, turn.id)) === false) {
          return withMismatch({ kind: "full", block: "connection", reason: "queue_full" });
        }
        // El lugar lleva el número de la consulta. `on conflict do update` por si quedó una fila con
        // ese número (un lugar suyo que venció y nadie limpió): el lugar siempre queda tomado de verdad.
        await tx
          .insert(querySlot)
          .values({ ...values, id: turn.id, createdAt: turn.arrivedAt })
          .onConflictDoUpdate({ target: querySlot.id, set: values });
        return withMismatch({ kind: "taken", id: turn.id });
      }
      let id: string;
      if (mine) {
        await tx.update(querySlot).set(values).where(eq(querySlot.id, mine.id));
        id = mine.id;
      } else {
        const [taken] = await tx.insert(querySlot).values(values).returning({ id: querySlot.id });
        if (!taken) throw new AppError("internal", "The slot was not saved");
        id = taken.id;
      }
      if (options.onTaken) await options.onTaken(tx, id);
      return withMismatch({ kind: "taken", id });
    }
    const block: SlotBlock = myBlock ?? plan.waitOf(me);
    if (turn !== undefined) {
      // La consulta larga no espera dentro de la llamada ni deja nada escrito: lo que la pone delante
      // de la cola directa, si le toca, es la señal (ADR 0118, segunda ronda).
      return withMismatch({ kind: "waiting", id: turn.id, block });
    }
    if (mine) {
      await tx
        .update(querySlot)
        .set({ expiresAt: sql`now() + ${interval(WAITING_TTL_MS)}` })
        .where(eq(querySlot.id, mine.id));
      return withMismatch({ kind: "waiting", id: mine.id, block });
    }
    if (!options.wait) return withMismatch({ kind: "full", block, reason: "queue_full" });
    // La cola directa tiene sus lugares: las consultas largas no los gastan.
    if (state.waiting.length >= policy.maxWaiting) {
      return withMismatch({ kind: "full", block: "connection", reason: "queue_full" });
    }
    // Una persona no se queda con la cola de una conexión: lo de segundo plano no cuenta aquí.
    if (
      !background &&
      state.waiting.filter((slot) => slot.userId === options.userId && !slot.background).length >=
        ownQueuePerPerson
    ) {
      return withMismatch({ kind: "full", block: "person", reason: "person_full" });
    }
    const [queued] = await tx
      .insert(querySlot)
      .values({
        connectionId,
        userId: options.userId,
        background,
        maxConcurrent: policy.maxConcurrent,
        maxPerPerson: ownPerPerson,
        state: "waiting",
        expiresAt: sql`now() + ${interval(WAITING_TTL_MS)}`,
      })
      .returning({ id: querySlot.id });
    if (!queued) throw new AppError("internal", "The slot was not saved");
    return withMismatch({ kind: "waiting", id: queued.id, block });
  }, SLOT_ISOLATION);
}

/** Lo que se le dice a quien no cupo: la conexión, o él mismo con sus propias consultas. */
function busy(
  reason: "queue_full" | "queue_timeout" | "person_full",
  block: SlotBlock,
  policy: SlotPolicy,
): AppError {
  if (block === "person") {
    return new AppError("rate_limited", "You have too many queries running or waiting", {
      details: {
        reason: "person_busy",
        cause: reason,
        maxPerPerson: policy.maxPerPerson ?? policy.maxConcurrent,
        maxWaitingPerPerson: policy.maxWaitingPerPerson ?? policy.maxWaiting,
      },
    });
  }
  return new AppError("rate_limited", "The connection is running too many queries", {
    details: {
      reason: "connection_busy",
      cause: reason,
      maxConcurrent: policy.maxConcurrent,
      maxWaiting: policy.maxWaiting,
    },
  });
}

/** La espera por omisión de la cola: dura `ms`, o menos si `signal` se activa. */
export function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * Toma un lugar en la conexión. Si no hay, espera su turno hasta `maxWaitMs`, con a lo más
 * `maxWaiting` esperando; pasado eso, o con la cola llena, lanza `rate_limited`. Con
 * `wait: false` no espera: devuelve `null`. Si `signal` se activa mientras espera, sale con
 * `cancelled` y deja su turno.
 *
 * Lo único que sale de aquí como error es `rate_limited` (con la razón `connection_busy` o
 * `person_busy`), `cancelled` y `not_found`. Un candado que no se suelta a tiempo se reintenta
 * dentro del plazo de la espera y nunca le llega a quien pide.
 */
export async function acquireSlot(
  db: Database,
  connectionId: string,
  policy: SlotPolicy,
  options: SlotOptions,
): Promise<Slot | null> {
  const { signal } = options;
  const sleep = options.sleep ?? pause;
  // Quien se fue antes de tomar lugar canceló: sale con `cancelled`, no con el error crudo.
  if (signal?.aborted) throw cancelledError();
  const started = performance.now();
  /** Lo que queda de la espera de la cola. */
  const remainingMs = () => policy.maxWaitMs - (performance.now() - started);
  let waitingId: string | null = null;
  /** Por qué no entró la última vez que se miró: dice cómo se rechaza si se acaba el plazo. */
  let lastBlock: SlotBlock = "connection";
  let delay = 25;
  const leave = async () => {
    if (waitingId !== null) {
      await db
        .delete(querySlot)
        .where(eq(querySlot.id, waitingId))
        .catch(() => {});
    }
  };
  try {
    for (;;) {
      // Quien no espera no se queda esperando un candado más que un tramo; quien espera, hasta
      // donde le queda de `maxWaitMs`, de a tramos para poder mirar su señal entre uno y otro.
      const lockWaitMs = Math.min(LOCK_WAIT_MS, options.wait ? remainingMs() : LOCK_WAIT_MS);
      const result = await step(db, connectionId, policy, options, waitingId, lockWaitMs);
      if (result.kind === "missing") throw new AppError("not_found", "Connection not found");
      if (result.kind === "contended") {
        // Sin lugar que dar ahora: lo mismo que "no cabe" para quien no espera.
        if (!options.wait) return null;
        if (signal?.aborted) throw cancelledError();
        if (remainingMs() <= 0) throw busy("queue_timeout", lastBlock, policy);
        continue;
      }
      reportMismatch(options, connectionId, result.mismatch);
      if (result.kind === "taken") return slotById(db, result.id, options.afterRelease);
      if (result.kind === "full") {
        waitingId = null;
        options.explain?.(result.block);
        if (!options.wait) return null;
        throw busy(result.reason, result.block, policy);
      }
      lastBlock = result.block;
      if (options.turn !== undefined || !options.wait) {
        // La consulta larga se va sin lugar: no espera dentro de la llamada.
        options.explain?.(result.block);
        return null;
      }
      waitingId = result.id;
      if (performance.now() - started >= policy.maxWaitMs) {
        throw busy("queue_timeout", lastBlock, policy);
      }
      await sleep(delay, signal);
      delay = Math.min(delay * 2, 250);
      if (signal?.aborted) throw cancelledError();
    }
  } catch (error) {
    await leave();
    throw error;
  }
}
