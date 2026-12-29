/**
 * La compuerta de conexiones de las pruebas (ADR 0086): un tope de conexiones para toda la corrida,
 * puesto por el Postgres de prueba y no por el reparto de cada paquete.
 *
 * Es un semáforo de `cap` lugares hecho con candados de sesión de Postgres (`pg_try_advisory_lock`):
 * - **Una reserva por archivo de pruebas, todo o nada.** Cada archivo pide su reserva entera
 *   (`size` lugares) antes de empezar y no pide nada más hasta terminar. Quien espera no tiene
 *   lugares tomados, así que nadie puede estar esperando por lo que otro espera: no hay forma de
 *   trabarse entre dos (ver el ADR, "Why it does not deadlock").
 * - **Entra de a uno.** Un candado de admisión deja a un solo proceso a la vez mirar y tomar
 *   lugares. Sin él, dos procesos podrían tomar cada uno la mitad de lo que necesitan y soltarlo.
 * - **La admisión se corta sola.** El candado de admisión (y el de "primero") es de transacción, y
 *   la transacción lleva `idle_in_transaction_session_timeout`: si quien la tiene deja de hablar
 *   (detenido, colgado, sin red), la base cierra su conexión, suelta la admisión y el siguiente
 *   entra, sin que nadie mate nada (ADR 0098). Al entrar, el `commit` suelta la admisión y termina
 *   el plazo en un solo paso: la reserva ya no tiene plazo ninguno.
 * - **Los lugares son de la conexión que los toma, y esa conexión es la de la reserva.** Si el
 *   proceso muere o se cae la conexión, Postgres suelta los candados solo, sin número de proceso ni
 *   plazo (como el ADR 0053). Esa conexión ocupa uno de los lugares de la reserva.
 * - **Quien espera no tiene conexión abierta.** Cada intento abre una conexión, mira, y si no hay
 *   lugar la cierra y duerme: esperar no suma conexiones que nadie contó. Un intento dura
 *   milisegundos y es lo único que queda fuera del tope (el "margen" del ADR). Una sola excepción:
 *   la reserva que más lleva esperando pasa al frente de la fila (`probeAsHead`) y espera con su
 *   conexión abierta, una a la vez, para que las chicas que llegan no dejen sin lugar a una grande.
 *
 * Este archivo solo lo usa el código de pruebas. Las llaves de los candados salen de un nombre, no
 * de un número escrito, y viven en un espacio propio (ADR 0067, `scripts/check-advisory-locks.mjs`).
 */
import { createHash } from "node:crypto";
import { Client } from "pg";

/** El tope de conexiones de clientes de toda la corrida de pruebas, contra un Postgres de fábrica. */
export const DEFAULT_CONNECTION_CAP = 72;
/** Cuántos lugares del servidor tienen que quedar fuera del tope, como mínimo (el margen). */
export const MIN_HEADROOM = 8;

/** Con este nombre de aplicación se reconoce la conexión de una reserva en `pg_stat_activity`. */
export const GATE_APPLICATION_NAME = "mixto-test-gate";

/** La base de administración de las pruebas (`TEST_DATABASE_URL`), o un error que lo dice. */
export function testGateAdminUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url)
    throw new ConnectionGateError(
      "TEST_DATABASE_URL no está definida: la compuerta no sabe a qué base ir",
    );
  return url;
}

const DEFAULT_NAMESPACE = "mixto-test-gate";
const PROBE_MIN_MS = 100;
const PROBE_MAX_MS = 800;
/** Si otro proceso está mirando en este momento, se vuelve a intentar pronto: no es falta de lugares. */
const ADMISSION_RETRY_MS = [40, 400] as const;
/**
 * Cuánto espera una reserva antes de pasar al frente de la fila. Sin esto, las chicas que llegan
 * todo el tiempo se llevan los lugares apenas se sueltan y una grande no entra nunca.
 */
const DEFAULT_STARVE_AFTER_MS = 5000;
/** Cuánto espera el primero de la fila entre mirada y mirada, con la admisión tomada. */
const HEAD_POLL_MS = [40, 100] as const;
/** Cuánto se espera por un lugar antes de rendirse con un error que dice quién los tiene. */
const DEFAULT_WAIT_MS = 15 * 60_000;
/**
 * Cuánto puede estar callado quien tiene la admisión antes de que la base se la quite. Un intento
 * sano habla cada pocos milisegundos (el primero de la fila, cada 40 a 100 ms), así que esto solo
 * decide cuánto espera el resto cuando alguien se detuvo; no decide si el resultado es correcto
 * (ver "What it assumes, and what happens if it fails", ADR 0098). Se cambia con `MIXTO_TEST_GATE_STALL_MS`.
 */
export const DEFAULT_STALL_MS = 30_000;

/** `too_many_connections`: el servidor no tiene un lugar para el intento. Es "esperar", no error. */
const TOO_MANY_CONNECTIONS = "53300";
/** `idle_in_transaction_session_timeout`: la base cerró la conexión de quien se quedó callado. */
const IDLE_IN_TRANSACTION_TIMEOUT = "25P03";

export class ConnectionGateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConnectionGateError";
  }
}

/** Las dos llaves de un candado: un entero de 32 bits que sale del nombre, y el número del lugar. */
export function gateLockKeys(namespace: string = DEFAULT_NAMESPACE): {
  readonly slot: number;
  readonly admission: number;
  readonly head: number;
} {
  return {
    slot: classId(namespace, "slot"),
    admission: classId(namespace, "admission"),
    head: classId(namespace, "head"),
  };
}

function classId(namespace: string, part: "slot" | "admission" | "head"): number {
  return createHash("sha256").update(`${namespace}:${part}`).digest().readInt32BE(0);
}

export interface GateOptions {
  /** La base de administración del Postgres de prueba (`TEST_DATABASE_URL`). */
  readonly adminUrl: string;
  /** El tope: cuántos lugares tiene la corrida entera. */
  readonly cap?: number;
  /** El espacio de las llaves. Otro nombre es otro semáforo (las pruebas de la compuerta usan uno). */
  readonly namespace?: string;
  /** Quién pide, para el nombre de la conexión y para los mensajes. */
  readonly label: string;
  /** Cuánto esperar antes de rendirse. */
  readonly waitMs?: number;
  /** Se llama cada vez que un intento no entra, con el motivo. */
  readonly onWait?: (reason: string) => void;
  /** Cuánto espera una reserva antes de pasar al frente de la fila (ver `probeAsHead`). */
  readonly starveAfterMs?: number;
  /** Cuánto puede estar callado quien tiene la admisión antes de que la base se la quite. */
  readonly stallMs?: number;
}

export interface Lease {
  /** Cuántos lugares tiene la reserva (incluido el de su propia conexión). */
  readonly size: number;
  /** La conexión que tiene los candados. Es de la reserva: no la use nadie más. */
  readonly client: Client;
  /** Si la conexión de la reserva se perdió: los lugares ya no son de nadie. */
  readonly lost: boolean;
  /** Avisa si la conexión de la reserva se pierde. */
  onLost(listener: (error: Error) => void): void;
  /**
   * Suelta los lugares. Si recibe los procesos del servidor que abrió su dueño, espera a que ya no
   * estén antes de soltar: el lugar vuelve cuando el servidor ya no tiene la conexión (ADR 0045).
   */
  release(backendPids?: readonly number[]): Promise<void>;
}

/** Las conexiones de la compuerta no pasan por el conteo de `test-gate-count.ts`. */
const gateClients = new WeakSet<Client>();
export function isGateClient(client: Client): boolean {
  return gateClients.has(client);
}

function sqlStateOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const { code } = error;
  return typeof code === "string" ? code : undefined;
}

/** Lo que se sabe de la conexión de un intento: si la base la cerró o se cayó. */
const gateConnections = new WeakMap<Client, { failure: Error | null; ended: boolean }>();

function newGateClient(options: GateOptions): Client {
  const client = new Client({
    connectionString: options.adminUrl,
    application_name: `${GATE_APPLICATION_NAME}:${options.label}`
      .replace(/[^\x20-\x7e]/g, "?")
      .slice(0, 63),
    keepAlive: true,
  });
  gateClients.add(client);
  // Una conexión ociosa que la base cierra emite `error`, y sin oyente tumba al proceso: el que
  // despierta de una detención se entera de que perdió su turno y vuelve a la fila (ver `lostTurn`).
  const state = { failure: null as Error | null, ended: false };
  gateConnections.set(client, state);
  client.on("error", (error) => {
    state.failure ??= error;
  });
  client.on("end", () => {
    state.ended = true;
  });
  return client;
}

/** Si el error de un intento es porque la base (o la red) cerró su conexión: no es un fallo, perdió el turno. */
function lostTurn(client: Client, error: unknown): string | null {
  const state = gateConnections.get(client);
  const code = sqlStateOf(error);
  const closedByServer =
    code === IDLE_IN_TRANSACTION_TIMEOUT || code?.startsWith("57") || code?.startsWith("08");
  if (!state?.failure && !state?.ended && !closedByServer) return null;
  const cause = state?.failure ?? (error instanceof Error ? error : null);
  return (
    "perdió la conexión del intento" +
    (cause ? ` (${cause.message})` : "") +
    ": la base soltó lo que tenía y vuelve a la fila"
  );
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Una espera al azar entre `min` y `max`, para que los que esperan no pregunten todos a la vez. */
function jitter(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

type Probe =
  | { readonly kind: "taken"; readonly client: Client }
  | { readonly kind: "busy"; readonly reason: string; readonly full: boolean };

/** El plazo de quien se queda callado con la admisión en la mano, ya validado. */
function stallMsOf(options: GateOptions): number {
  const stallMs = options.stallMs ?? DEFAULT_STALL_MS;
  if (!Number.isInteger(stallMs) || stallMs < 1) {
    throw new ConnectionGateError(
      `El plazo de la admisión de ${options.label} vale ${stallMs}: debe ser un entero de milisegundos desde 1`,
    );
  }
  return stallMs;
}

/**
 * Abre la transacción del turno: lo que se toma dentro con candados de transacción (la admisión y
 * el "primero") lo suelta la base si esta conexión se queda callada más de `stallMs`, o al terminar
 * la transacción, lo que pase antes. `set_config(..., true)` vale solo dentro de la transacción: al
 * `commit` el plazo desaparece sin otro paso, y la conexión queda sin plazo para ser la reserva.
 */
async function beginTurn(client: Client, options: GateOptions): Promise<void> {
  await client.query("begin");
  await client.query("select set_config('idle_in_transaction_session_timeout', $1, true)", [
    String(stallMsOf(options)),
  ]);
}

/**
 * Un intento: abre una conexión, toma la admisión y trata de tomar `size` lugares. Si los toma, la
 * conexión se queda como la de la reserva; si no, se cierra y devuelve por qué.
 */
async function probe(options: GateOptions, cap: number, size: number): Promise<Probe> {
  const namespace = options.namespace ?? DEFAULT_NAMESPACE;
  const opened = await openGateClient(options);
  if (opened === "full") {
    return {
      kind: "busy",
      reason: "el servidor no tiene un lugar para la conexión de la reserva",
      full: true,
    };
  }
  const client = opened;
  let keep = false;
  try {
    await beginTurn(client, options);
    if (!(await tryXactLock(client, classId(namespace, "admission")))) {
      return {
        kind: "busy",
        reason: `otro proceso tiene la admisión: ${await holderOf(client, classId(namespace, "admission"))}`,
        full: false,
      };
    }
    const taken = await trySlots(client, namespace, cap, size);
    if (taken < size) {
      return {
        kind: "busy",
        reason: `quedan ${taken} de los ${size} lugares que pide (tope ${cap})`,
        full: true,
      };
    }
    // El `commit` suelta la admisión y termina el plazo; solo después de que responde, los lugares
    // son de esta conexión. Si la base la cerró antes, el `commit` falla y nada quedó tomado.
    await client.query("commit");
    keep = true;
    return { kind: "taken", client };
  } catch (error) {
    const lost = lostTurn(client, error);
    if (lost === null) throw error;
    return { kind: "busy", reason: lost, full: true };
  } finally {
    if (!keep) await client.end().catch(() => {});
  }
}

/**
 * Trata de tomar `size` lugares con la conexión; si no alcanza, suelta los que tocó y devuelve
 * cuántos había. `limit` corta la búsqueda apenas junta `size`: la función solo se llama para los
 * lugares que se miran (`i` es el número del lugar).
 */
async function trySlots(
  client: Client,
  namespace: string,
  cap: number,
  size: number,
): Promise<number> {
  const taken = await client.query<{ i: number }>(
    `select i from generate_series(0, $2::int4 - 1) as i
     where pg_try_advisory_lock($1::int4, i)
     limit $3::int4`,
    [classId(namespace, "slot"), cap, size],
  );
  if (taken.rows.length >= size) return taken.rows.length;
  for (const row of taken.rows) {
    await client.query("select pg_advisory_unlock($1::int4, $2::int4)", [
      classId(namespace, "slot"),
      row.i,
    ]);
  }
  return taken.rows.length;
}

async function openGateClient(options: GateOptions): Promise<Client | "full"> {
  const client = newGateClient(options);
  try {
    await client.connect();
    return client;
  } catch (error) {
    await client.end().catch(() => {});
    if (sqlStateOf(error) === TOO_MANY_CONNECTIONS) return "full";
    throw error;
  }
}

/** Toma un candado de transacción: lo suelta el `commit`, o la base si la conexión se cae o se calla. */
async function tryXactLock(client: Client, key: number): Promise<boolean> {
  const result = await client.query<{ ok: boolean }>(
    "select pg_try_advisory_xact_lock($1::int4, 0) as ok",
    [key],
  );
  return result.rows[0]?.ok === true;
}

/**
 * El primero de la fila: una reserva que lleva esperando más de `starveAfterMs` y logra tomar el
 * candado de "primero" (solo una a la vez). Toma la admisión y **se queda con ella** mientras junta
 * lugares: las demás rebotan en la admisión, así que nada nuevo se lleva los lugares que se van
 * soltando, y la grande entra cuando los que ya están terminan. Quien está dentro nunca pide más,
 * así que esto no puede trabarse: lo único que espera es a procesos que no esperan a nadie.
 * Espera con su conexión abierta, y es una sola a la vez: la del primero (se cuenta en el margen).
 *
 * Todo lo que el primero tiene, salvo los lugares, es de la transacción del turno: si se detiene,
 * la base lo suelta a los `stallMs` y el siguiente pasa al frente (ADR 0098). Con los lugares que
 * ya junta no pasa lo mismo, pero no son un riesgo: los lugares que toca los suelta si no alcanzan.
 */
async function probeAsHead(
  options: GateOptions,
  cap: number,
  size: number,
  deadline: number,
): Promise<Probe> {
  const namespace = options.namespace ?? DEFAULT_NAMESPACE;
  const opened = await openGateClient(options);
  if (opened === "full") {
    return {
      kind: "busy",
      reason: "el servidor no tiene un lugar para la conexión de la reserva",
      full: true,
    };
  }
  const client = opened;
  const head = classId(namespace, "head");
  const admission = classId(namespace, "admission");
  let keep = false;
  try {
    await beginTurn(client, options);
    if (!(await tryXactLock(client, head))) {
      return {
        kind: "busy",
        reason: `otra reserva espera primero: ${await holderOf(client, head)}`,
        full: true,
      };
    }
    while (!(await tryXactLock(client, admission))) {
      if (Date.now() >= deadline) {
        return {
          kind: "busy",
          reason: `no logró la admisión: la tiene ${await holderOf(client, admission)}`,
          full: true,
        };
      }
      await sleep(jitter(...HEAD_POLL_MS));
    }
    for (;;) {
      if ((await trySlots(client, namespace, cap, size)) >= size) break;
      if (Date.now() >= deadline) {
        return {
          kind: "busy",
          reason: `no juntó los ${size} lugares que pide (tope ${cap})`,
          full: true,
        };
      }
      await sleep(jitter(...HEAD_POLL_MS));
    }
    // El `commit` suelta la admisión y el "primero", y termina el plazo, todo junto.
    await client.query("commit");
    keep = true;
    return { kind: "taken", client };
  } catch (error) {
    const lost = lostTurn(client, error);
    if (lost === null) throw error;
    return { kind: "busy", reason: lost, full: true };
  } finally {
    if (!keep) await client.end().catch(() => {});
  }
}

/**
 * Quién tiene el candado de transacción de `classid` (la admisión o el "primero"), dicho para un
 * mensaje: el nombre de su conexión y cuánto lleva sin hablar. Lo mira con la misma conexión del
 * intento, para no sumar conexiones al margen. Si ya lo soltó, lo dice.
 */
async function holderOf(client: Client, classid: number): Promise<string> {
  try {
    const result = await client.query<{
      application_name: string | null;
      state: string | null;
      quiet: number | null;
    }>(
      `select a.application_name, a.state,
              extract(epoch from (clock_timestamp() - a.state_change))::float8 as quiet
       from pg_locks l left join pg_stat_activity a on a.pid = l.pid
       where l.locktype = 'advisory' and l.granted and l.classid = $1::oid and l.objid = 0
         and l.objsubid = 2 and l.pid <> pg_backend_pid()
       limit 1`,
      [classid >>> 0],
    );
    const row = result.rows[0];
    if (!row) return "nadie (ya la soltó)";
    const name = row.application_name || "otro proceso (la base no deja ver cuál)";
    if (row.state?.startsWith("idle") && row.quiet !== null) {
      return `${name}, sin hablar hace ${row.quiet.toFixed(1)} s`;
    }
    return `${name}, trabajando`;
  } catch (error) {
    // Si la conexión se cayó, es el intento el que lo cuenta; esto es solo el texto del mensaje.
    if (lostTurn(client, error) !== null) throw error;
    return "no se pudo leer";
  }
}

/**
 * Quién tiene los lugares y quién la admisión ahora, dicho para un mensaje (el error de la espera
 * que se pasa y el aviso de `test-gate-notice.ts`). De cada dueño de lugares dice cuántos tiene y
 * cuánto lleva sin hablar su conexión. Ojo con lo que eso dice: la conexión de una reserva está
 * callada todo el archivo, así que un archivo sano y uno detenido se ven igual desde la base; el
 * dato sirve para saber de quién se trata y desde cuándo, no para cortarlo (ADR 0102).
 */
export async function describeGateHolders(options: GateOptions): Promise<string> {
  const namespace = options.namespace ?? DEFAULT_NAMESPACE;
  const client = newGateClient(options);
  try {
    await client.connect();
    const result = await client.query<{
      application_name: string;
      places: string;
      quiet: number | null;
    }>(
      `select a.application_name, count(*)::text as places,
              max(extract(epoch from (clock_timestamp() - a.state_change)))
                filter (where a.state like 'idle%')::float8 as quiet
       from pg_locks l join pg_stat_activity a on a.pid = l.pid
       where l.locktype = 'advisory' and l.granted and l.classid = $1::oid
       group by a.application_name order by count(*) desc`,
      [classId(namespace, "slot") >>> 0],
    );
    const places =
      result.rows
        .map(
          (row) =>
            `${row.application_name}: ${row.places}` +
            (row.quiet === null ? "" : ` (sin hablar hace ${row.quiet.toFixed(1)} s)`),
        )
        .join("; ") || "nadie";
    const admission = await holderOf(client, classId(namespace, "admission"));
    return `${places}. Tiene la admisión: ${admission}`;
  } catch {
    return "no se pudo leer";
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Comprueba que el tope cabe en el servidor: tiene que quedar un margen fuera de él para las
 * conexiones que la compuerta no cuenta (los intentos de quien espera, el vigilante de una medición).
 */
export async function checkCapFits(client: Client, cap: number, label: string): Promise<void> {
  const result = await client.query<{ available: number }>(
    `select (current_setting('max_connections')::int
             - current_setting('superuser_reserved_connections')::int) as available`,
  );
  const available = result.rows[0]?.available ?? 0;
  if (cap + MIN_HEADROOM > available) {
    throw new ConnectionGateError(
      `El tope de la compuerta (${cap}) no cabe en este Postgres: da ${available} conexiones a ` +
        `clientes y hace falta dejar al menos ${MIN_HEADROOM} fuera del tope. Baje MIXTO_TEST_CONNECTION_CAP (pide ${label}).`,
    );
  }
}

/**
 * Pide una reserva de `size` lugares y espera su turno hasta tenerla. No tiene plazo de prueba: se
 * llama antes de que el archivo empiece.
 */
export async function acquireLease(size: number, options: GateOptions): Promise<Lease> {
  const cap = options.cap ?? DEFAULT_CONNECTION_CAP;
  if (!Number.isInteger(size) || size < 1) {
    throw new ConnectionGateError(
      `La reserva de ${options.label} pide ${size} lugares: debe ser un entero desde 1`,
    );
  }
  if (size > cap) {
    throw new ConnectionGateError(
      `La reserva de ${options.label} pide ${size} lugares y el tope de toda la corrida es ${cap}: nunca podría entrar`,
    );
  }
  const started = Date.now();
  const deadline = started + (options.waitMs ?? DEFAULT_WAIT_MS);
  const starveAfter = options.starveAfterMs ?? DEFAULT_STARVE_AFTER_MS;
  let delay = PROBE_MIN_MS;
  let admissionDelay: number = ADMISSION_RETRY_MS[0];
  let last = "";
  for (;;) {
    const result =
      Date.now() - started >= starveAfter
        ? await probeAsHead(options, cap, size, deadline)
        : await probe(options, cap, size);
    if (result.kind === "taken") {
      const { client } = result;
      try {
        await checkCapFits(client, cap, options.label);
      } catch (error) {
        await client.end().catch(() => {});
        throw error;
      }
      return leaseOf(client, size);
    }
    last = result.reason;
    options.onWait?.(last);
    if (Date.now() >= deadline) {
      throw new ConnectionGateError(
        `${options.label} esperó ${((options.waitMs ?? DEFAULT_WAIT_MS) / 1000).toFixed(1)} s por su reserva de ${size} ` +
          `lugares y no entró (${last}). Tienen lugares: ${await describeGateHolders(options)}`,
      );
    }
    if (result.full) {
      await sleep(jitter(delay, delay * 1.5));
      delay = Math.min(PROBE_MAX_MS, delay * 1.5);
    } else {
      await sleep(jitter(admissionDelay, admissionDelay * 1.5));
      admissionDelay = Math.min(ADMISSION_RETRY_MS[1], admissionDelay * 1.5);
    }
  }
}

function leaseOf(client: Client, size: number): Lease {
  const listeners: Array<(error: Error) => void> = [];
  let lost = false;
  let released = false;
  const lose = (error: Error) => {
    if (lost || released) return;
    lost = true;
    for (const listener of listeners) listener(error);
  };
  client.on("error", lose);
  client.on("end", () =>
    lose(new Error("La conexión de la reserva se cerró: sus lugares ya no son de nadie")),
  );
  return {
    size,
    client,
    get lost() {
      return lost;
    },
    onLost(listener) {
      listeners.push(listener);
    },
    async release(backendPids = []) {
      if (released) return;
      released = true;
      try {
        if (!lost) await waitUntilGone(client, backendPids);
      } finally {
        await client.end().catch(() => {});
      }
    },
  };
}

/** Cuánto se espera a que el servidor termine de recoger las conexiones ya cerradas. */
const GONE_POLL_MS = 25;
const GONE_ATTEMPTS = 120;

async function waitUntilGone(client: Client, pids: readonly number[]): Promise<void> {
  if (pids.length === 0) return;
  for (let attempt = 0; attempt < GONE_ATTEMPTS; attempt += 1) {
    const result = await client
      .query<{ n: number }>(
        "select count(*)::int as n from pg_stat_activity where pid = any($1::int4[])",
        [[...pids]],
      )
      .catch(() => null);
    if (result === null || result.rows[0]?.n === 0) return;
    await sleep(GONE_POLL_MS);
  }
}
