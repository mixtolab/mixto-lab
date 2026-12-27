/**
 * Cuenta de intentos por clave, con bloqueo temporal. Hay dos clases de llave en la misma tabla, y
 * cada una guarda `last_attempt_at` con su propio sentido. Solo este archivo lee esa columna:
 *
 * - **Serie de fallos** (`countAttempt`, `releaseAttempt`, `clearAttempts`, `throttleState`): la
 *   entrada con contraseña y la recuperación. `last_attempt_at` es la hora del último intento;
 *   la serie sigue mientras cada intento llegue antes de `windowMs` del anterior. Quien llama
 *   cuenta el intento antes de comprobar la contraseña. Si resultó bueno, borra la cuenta
 *   (`clearAttempts`) o descuenta solo ese intento (`releaseAttempt`). Así, varios intentos
 *   lanzados a la vez no pasan del máximo: cada uno espera su turno sobre la fila de su clave.
 * - **Ventana fija** (`countInWindow`, `releaseInWindow`): "a lo más N por ventana", sin importar
 *   cuánto se espacien. `last_attempt_at` es el INICIO de la ventana (la primera petición que la
 *   abrió) y no se mueve mientras dure. La clave se guarda con el prefijo `w:`, que ninguna llave
 *   de serie lleva: las dos clases no se pueden mezclar por error.
 *
 * Cada clase se mide con un solo reloj, también al limpiar. La serie, con la hora del proceso que
 * cuenta (así viene de la entrada con contraseña). La ventana, con la hora de la base: ni contar,
 * ni decir cuánto falta, ni borrar las viejas mira el reloj del proceso, así que un proceso con
 * la hora corrida no puede acortar ni borrar la ventana de nadie (`pruneWindows`).
 */
import { and, eq, isNull, lt, not, or, sql } from "drizzle-orm";
import type { Database, DatabaseExecutor } from "./client";
import { authThrottle } from "./schema";

export interface ThrottlePolicy {
  /** Fallos seguidos que se permiten. Al llegar a este número, el siguiente se bloquea. */
  maxFailures: number;
  /** Dos fallos separados por más de este tiempo no cuentan como seguidos. */
  windowMs: number;
  /** Cuánto dura el bloqueo. */
  lockMs: number;
}

export type ThrottleState = { blocked: false } | { blocked: true; until: Date };

const OPEN: ThrottleState = { blocked: false };

/** Dice si la clave está bloqueada ahora, sin contar nada. */
export async function throttleState(
  db: DatabaseExecutor,
  key: string,
  now: Date = new Date(),
): Promise<ThrottleState> {
  const [row] = await db
    .select({ blockedUntil: authThrottle.blockedUntil })
    .from(authThrottle)
    .where(eq(authThrottle.key, key));
  const until = row?.blockedUntil;
  return until && until > now ? { blocked: true, until } : OPEN;
}

/**
 * Cuenta un intento como fallo. Si la clave ya estaba bloqueada, no cuenta nada y lo dice. Si
 * con este intento se llega al máximo, deja la clave bloqueada para los que sigan.
 */
export async function countAttempt(
  db: Database,
  key: string,
  policy: ThrottlePolicy,
  now: Date = new Date(),
): Promise<ThrottleState> {
  return db.transaction(async (tx) => {
    // Una sola instrucción crea la fila o toma la que ya existe, con su candado. En dos pasos
    // (crear y después tomar) quedaría una rendija: otro intento con la misma clave, que
    // resultó bueno, podría borrar la fila entremedio.
    const [row] = await tx
      .insert(authThrottle)
      .values({ key, failures: 0, lastAttemptAt: now })
      .onConflictDoUpdate({ target: authThrottle.key, set: { key: sql`excluded.key` } })
      .returning();
    if (!row) throw new Error("auth_throttle upsert returned no row");

    if (row.blockedUntil && row.blockedUntil > now) {
      return { blocked: true, until: row.blockedUntil };
    }
    // Empieza una serie nueva si el bloqueo ya venció o si el último fallo quedó lejos.
    const stale =
      row.blockedUntil !== null || now.getTime() - row.lastAttemptAt.getTime() > policy.windowMs;
    const failures = (stale ? 0 : row.failures) + 1;
    await tx
      .update(authThrottle)
      .set({
        failures,
        lastAttemptAt: now,
        blockedUntil:
          failures >= policy.maxFailures ? new Date(now.getTime() + policy.lockMs) : null,
      })
      .where(eq(authThrottle.key, key));
    return OPEN;
  });
}

/**
 * Descuenta un intento que `countAttempt` ya contó y que al final no fue un fallo. Si con ese
 * intento se había llegado al máximo, levanta el bloqueo: los fallos de verdad no alcanzaron.
 * Sirve para las claves que comparten varias personas (una dirección de origen), donde un
 * intento bueno no puede borrar los fallos de los demás.
 */
export async function releaseAttempt(
  db: DatabaseExecutor,
  key: string,
  policy: ThrottlePolicy,
): Promise<void> {
  await db
    .update(authThrottle)
    .set({
      failures: sql`greatest(${authThrottle.failures} - 1, 0)`,
      blockedUntil: sql`case when ${authThrottle.failures} - 1 < ${policy.maxFailures} then null else ${authThrottle.blockedUntil} end`,
    })
    .where(eq(authThrottle.key, key));
}

/** Olvida los fallos de una clave. Se llama cuando el intento resultó bueno. */
export async function clearAttempts(db: DatabaseExecutor, key: string): Promise<void> {
  await db.delete(authThrottle).where(eq(authThrottle.key, key));
}

/**
 * Borra las filas que ya no sirven y devuelve cuántas borró. `before` no puede ser más nuevo que
 * la ventana más larga de quienes cuentan, de cualquiera de las dos clases.
 *
 * - **Series de fallos:** sin bloqueo vigente y sin intentos desde `before`, con la hora de quien
 *   llama. Una fila más vieja que su ventana ya no suma a ninguna serie, así que borrarla no
 *   cambia nada.
 * - **Ventanas fijas:** las que empezaron hace más que la distancia entre `before` y `now`, medida
 *   con la hora de la base y no con la de quien llama (`pruneWindows`). La distancia no depende de
 *   qué hora marque el proceso; el instante sí, y por eso no se usa.
 */
export async function pruneThrottle(
  db: DatabaseExecutor,
  before: Date,
  now: Date = new Date(),
): Promise<number> {
  const removed = await db
    .delete(authThrottle)
    .where(
      and(
        not(isWindowRow),
        lt(authThrottle.lastAttemptAt, before),
        or(isNull(authThrottle.blockedUntil), lt(authThrottle.blockedUntil, now)),
      ),
    )
    .returning({ key: authThrottle.key });
  const windows = await pruneWindows(db, Math.max(0, now.getTime() - before.getTime()));
  return removed.length + windows;
}

// ── Ventana fija ───────────────────────────────────────────────────────────────────────

export interface WindowPolicy {
  /** Peticiones que caben en una ventana. La siguiente se rechaza hasta que la ventana cierre. */
  max: number;
  /** Duración de la ventana, desde la primera petición que la abrió. */
  windowMs: number;
}

export type WindowCount =
  /** Cabía: `windowStartedAt` identifica la ventana en que se contó (para descontarla). */
  | { blocked: false; windowStartedAt: Date }
  /**
   * No cabía: nada se contó, y el cupo vuelve cuando cierra la ventana (`until`). `retryAfterMs`
   * es cuánto falta, restado en la base con la misma hora con que se contó: quien avisa cuánto
   * esperar no tiene que comparar `until` con su propio reloj.
   */
  | { blocked: true; until: Date; retryAfterMs: number };

/** El prefijo de las llaves de ventana tal como se guardan. Ninguna llave de serie lo lleva. */
const WINDOW_KEY_PREFIX = "w:";

/** La clave tal como se guarda: nunca choca con una de serie de fallos. */
const windowRowKey = (key: string): string => `${WINDOW_KEY_PREFIX}${key}`;

/** La fila es de una ventana fija, no de una serie de fallos. */
const isWindowRow = sql`left(${authThrottle.key}, ${WINDOW_KEY_PREFIX.length}) = ${WINDOW_KEY_PREFIX}`;

/** La hora de la base, al milisegundo (el mismo valor que viaja a JavaScript sin perder nada). */
const databaseNow = sql`date_trunc('milliseconds', now())`;

const nowOf = (now: Date | undefined) =>
  now === undefined ? databaseNow : sql`${now.toISOString()}::timestamptz`;

const millisecondsOf = (ms: number) => sql`(${ms}::double precision * interval '1 millisecond')`;

/**
 * Cuenta una petición en la ventana de su clave. Una sola instrucción crea la fila o toma la que
 * existe con su candado, así que peticiones a la vez, de cualquier instancia, no pasan del máximo.
 *
 * - Si la ventana venció (o es la primera), empieza otra con esta petición.
 * - Si cabe, suma una.
 * - Si no cabe, deja marcado que se pasó (`failures` queda en `max + 1`) y no cuenta nada más:
 *   rechazar no alarga el bloqueo, que termina solo cuando la ventana cierra.
 *
 * Sin `now`, la hora es la de la base: todas las instancias miden con el mismo reloj.
 */
export async function countInWindow(
  db: DatabaseExecutor,
  key: string,
  policy: WindowPolicy,
  now?: Date,
): Promise<WindowCount> {
  const at = nowOf(now);
  const expired = sql`${at} - ${authThrottle.lastAttemptAt} >= ${millisecondsOf(policy.windowMs)}`;
  const [row] = await db
    .insert(authThrottle)
    .values({ key: windowRowKey(key), failures: 1, lastAttemptAt: at })
    .onConflictDoUpdate({
      target: authThrottle.key,
      set: {
        failures: sql`case when ${expired} then 1 when ${authThrottle.failures} > ${policy.max} then ${authThrottle.failures} else ${authThrottle.failures} + 1 end`,
        lastAttemptAt: sql`case when ${expired} then ${at} else ${authThrottle.lastAttemptAt} end`,
      },
    })
    .returning({
      failures: authThrottle.failures,
      startedAt: authThrottle.lastAttemptAt,
      // Lo que falta para que cierre la ventana, con la hora con que se acaba de contar.
      remainingMs:
        sql<number>`extract(epoch from (${authThrottle.lastAttemptAt} + ${millisecondsOf(policy.windowMs)} - ${at})) * 1000`.mapWith(
          Number,
        ),
    });
  if (!row) throw new Error("auth_throttle window upsert returned no row");
  if (row.failures > policy.max) {
    return {
      blocked: true,
      until: new Date(row.startedAt.getTime() + policy.windowMs),
      retryAfterMs: Math.max(0, Math.round(row.remainingMs)),
    };
  }
  return { blocked: false, windowStartedAt: row.startedAt };
}

/**
 * Descuenta una petición que `countInWindow` ya contó y que al final no debía gastar cupo (no
 * llegó a hacerse, o resultó bien donde solo se cuentan los fallos). Solo descuenta si la fila
 * sigue en la misma ventana: si cerró entre medio, esa petición ya no cuenta en la nueva.
 */
export async function releaseInWindow(
  db: DatabaseExecutor,
  key: string,
  policy: WindowPolicy,
  windowStartedAt: Date,
): Promise<void> {
  await db
    .update(authThrottle)
    .set({
      // Pasado el máximo, `max + 1` solo marca que hubo rechazos: al irse una petición contada,
      // quedan `max - 1` contadas y esa marca ya no corresponde.
      failures: sql`case when ${authThrottle.failures} > ${policy.max} then ${policy.max - 1} else greatest(${authThrottle.failures} - 1, 0) end`,
    })
    .where(
      and(eq(authThrottle.key, windowRowKey(key)), eq(authThrottle.lastAttemptAt, windowStartedAt)),
    );
}

/**
 * Borra las ventanas que empezaron hace más de `olderThanMs` y devuelve cuántas borró.
 * `olderThanMs` no puede ser menor que la ventana más larga: una ventana más vieja que eso ya
 * cerró y no cuenta para nadie.
 *
 * Sin `now`, la hora es la de la base, la misma con que `countInWindow` abre y cierra las
 * ventanas: el reloj de quien limpia no entra en la cuenta. `now` se inyecta solo en las pruebas,
 * junto con el de `countInWindow`.
 */
export async function pruneWindows(
  db: DatabaseExecutor,
  olderThanMs: number,
  now?: Date,
): Promise<number> {
  const removed = await db
    .delete(authThrottle)
    .where(
      and(
        isWindowRow,
        sql`${authThrottle.lastAttemptAt} < ${nowOf(now)} - ${millisecondsOf(olderThanMs)}`,
      ),
    )
    .returning({ key: authThrottle.key });
  return removed.length;
}
