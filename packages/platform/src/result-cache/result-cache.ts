/**
 * Caché de resultados de consultas (tarea 10 de F1, ADR 0041). Guarda un resultado ya calculado,
 * comprimido, en el adaptador de caché de la instalación (el del ADR 0012) y, si es grande, en el
 * almacenamiento de archivos con solo la referencia en la caché. Y pone a una sola instancia a
 * calcular un resultado que varias piden a la vez: las demás esperan lo que esa deje.
 *
 * No sabe qué es un resultado: guarda un valor JSON bajo una llave que arma quien llama. La llave
 * (con la huella de la consulta y la decisión de acceso de quien pide) es de `apps/web`, que
 * es quien conoce el contrato de acceso a datos (ADR 0032). Aquí solo se garantiza lo que toca
 * al almacenamiento:
 *
 * - **Se guarda lo que se entrega.** El valor que entra es el que sale; nada se recalcula ni se
 *   filtra después. Quien llama pone adentro todo lo que quiera servir.
 * - **Lo guardado se fecha al empezar a calcular, nunca al terminar** (ADR 0041), igual por
 *   `serve` que por `put`. Si al volver ya pasó su política o el tope de vida, se entrega a quien
 *   lo pidió pero no se guarda: la caché nunca sirve algo más viejo que su política.
 * - **Lo vencido se entrega solo si quien llama lo pide** (`staleMs`, tarea 31, ADR 0111): un
 *   resultado que venció hace menos que `staleMs` (y que no pasó el tope de vida) se devuelve
 *   marcado `stale`, sin calcular ni reclamar nada, y quien llama decide cómo refrescarlo
 *   (`refresh`). Sin `staleMs`, nada vencido se entrega nunca.
 * - **Lo vigente y lo vencido viven en claves distintas, y cada una vence en el adaptador** (ADR
 *   0111, "Cambios de la revisión"). La entrada de siempre vive lo que le queda a su política, ni
 *   un instante más: quien no pidió lo vencido no encuentra nada pasado de su política, tenga la
 *   hora que tenga el reloj de su proceso, porque ese plazo lo cuenta el servicio de caché (ADR
 *   0075 y 0097). Quien guarda con `keepStaleMs` (o `staleMs`, en `serve`) deja además una copia
 *   aparte, que vive `keepStaleMs` más; solo la lee quien pidió lo vencido, así que ese tope
 *   también lo cuenta el servicio. Lo que nace vencido no se guarda en ninguna de las dos.
 * - **Nada del almacenamiento falla una consulta.** Si leer, escribir o reclamar falla (la base
 *   de la caché, el almacén de archivos, un archivo dañado), se anota y se sigue como si no
 *   hubiera caché. Un resultado guardado que no se puede leer entero es un fallo de caché, no un
 *   dato: se vuelve a calcular.
 * - **Una consulta, aunque sean veinte.** Quien no encuentra el resultado reclama la llave con
 *   `setIfAbsent` (atómico en la base, entre instancias). El que gana calcula; los demás esperan
 *   mirando la caché cada pocos milisegundos, sin tomar una conexión ni abrir una transacción.
 *   Quien gana vuelve a mirar la caché antes de calcular (otro pudo terminar justo antes). El
 *   reclamo vence solo, y el que calcula lo renueva mientras vive: si su proceso muere, otro lo
 *   toma en segundos. El reclamo tiene dueño (un valor único por intento, que no se repite entre
 *   procesos ni entre reclamos) y se renueva y se suelta solo si sigue siendo de ese dueño: si
 *   el reclamo venció y otro lo tomó, quien vuelve tarde no lo renueva ni lo borra; si venció y
 *   nadie lo tomó, lo vuelve a reclamar con su mismo dueño (ADR 0075).
 *   Si el que calcula falla, no se guarda nada: los demás vuelven a reclamar,
 *   uno de ellos calcula y a quien no le toca sigue esperando, dentro de su propio plazo.
 * - **Los que esperan reciben el cálculo que esperaban** (ADR 0130). Quien calcula deja,
 *   antes de soltar el reclamo, una entrega bajo el dueño del reclamo (`qdeliver/…/<dueño>`),
 *   con lo mismo que él devuelve, también si nació vencido y no se guardó. Quien espera lee al
 *   dueño del reclamo vivo y toma la entrega de ese dueño: nunca la de otro cálculo. La entrega
 *   no es una entrada de la caché: nadie que no haya visto el reclamo vivo la encuentra, y una
 *   petición que llega después de que el cálculo terminó calcula de nuevo. Si se pierde (vence,
 *   la expulsan, su archivo no calza), el que esperaba calcula: una consulta de más.
 * - **Cada espera tiene su plazo y su señal.** Esperar a otro cuenta como esperar a la fuente: no
 *   dura más que el tiempo de la consulta, y se corta si quien pidió se fue.
 * - **Ninguna operación del almacenamiento se espera sin plazo** (ADR 0083, revisión). Cada
 *   llamada a la caché y a `keep` se espera `operationMs` como mucho, y cada llamada al almacén
 *   de archivos, `fileOperationMs`. Si no respondió, cuenta como fallida, igual que un error: se
 *   anota y se sigue como si no hubiera caché. El plazo lo lleva un reloj de este proceso, así
 *   que no depende de que nada responda. Lo que se dejó de esperar puede llegar igual, más
 *   tarde; qué pasa entonces está en cada llamada.
 */
import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gunzip as gunzipCallback, gzip as gzipCallback } from "node:zlib";
import { AppError } from "@mixto/core";
import { withDeadline } from "../cache/deadline";
import type { Cache, Clock, JsonValue } from "../cache/types";
import type { FileStore } from "../files/types";

const gzip = promisify(gzipCallback);
const gunzip = promisify(gunzipCallback);

/** El formato de lo guardado. Si cambia, lo viejo se lee como "no hay" y se vuelve a calcular. */
const ENTRY_VERSION = 1;
/** Carpeta de los resultados grandes en el almacén de archivos, y prefijo de sus entradas. */
export const RESULT_FOLDER = "qres";
const FLIGHT_FOLDER = "qflight";
/** Prefijo de la copia que se entrega vencida (ADR 0111): el mismo sobre, en otra clave. */
const STALE_FOLDER = "qstale";
/** Carpeta de las entregas a los que esperaban un cálculo (ADR 0130), una por dueño del reclamo. */
export const DELIVERY_FOLDER = "qdeliver";
/**
 * Cuánto vive una entrega, por defecto. Una espera mira cada `pollMs.max` (250 ms): 30 segundos
 * son más de cien vueltas de margen. Si el que esperaba llega después, calcula (ADR 0130).
 */
const DEFAULT_DELIVERY_MS = 30_000;
/**
 * Cuántas renovaciones de una misma petición pueden estar sin respuesta a la vez. Tres latidos
 * son un plazo entero del reclamo: si en todo ese rato ninguna respondió, lanzar más no lo
 * salva, y cada una ocupa una conexión de la caché mientras no responda.
 */
const MAX_PENDING_RENEWALS = 3;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIGEST = /^[0-9a-f]{64}$/;

export interface ResultCacheOptions {
  cache: Cache;
  files: FileStore;
  /** Desde cuántos bytes, ya comprimido, un resultado va al almacén de archivos. */
  inlineMaxBytes: number;
  /** Lo más que vive un resultado guardado, también si su política no vence. */
  maxAgeMs: number;
  /**
   * El reloj de la app: de él salen `storedAt` (cuándo empezó a calcularse lo guardado) y qué tan
   * vigente está.
   */
  now?: Clock;
  /** Cuánto dura el reclamo sin renovarse. Por defecto 15 segundos. */
  leaseMs?: number;
  /** Cada cuánto mira quien espera, de menos a más. Por defecto de 40 a 250 milisegundos. */
  pollMs?: { min: number; max: number };
  /**
   * El reloj con que se cuenta `waitMs`, en milisegundos de un reloj que no retrocede. Por defecto
   * `performance.now`, el mismo con que el motor cuenta el tiempo de la consulta (ADR 0153). Sirve
   * para que una prueba diga ella cuánto pasó, en vez de medir la máquina (ADR 0168).
   */
  waitClock?: () => number;
  /**
   * Lo más que se espera a una operación de la caché y a `keep`. Pasado ese plazo la operación
   * cuenta como fallida. Por defecto 5 segundos: son operaciones sobre una sola entrada, y lo
   * que se espera antes de calcular sale del tiempo de la consulta.
   */
  operationMs?: number;
  /**
   * Lo más que se espera a una operación del almacén de archivos, que mueve resultados grandes.
   * Por defecto 30 segundos, el plazo que ya tiene cada llamada al almacén en S3.
   */
  fileOperationMs?: number;
  /**
   * Cuánto vive en el adaptador lo que quien calculó entrega a los que esperaban (ADR 0130). Si
   * el que esperaba no lo recoge dentro de este plazo, calcula. Por defecto 30 segundos.
   */
  deliveryMs?: number;
  /** Cómo se anotan los fallos del almacenamiento. Sin esto se ignoran. */
  onError?: (event: string, error: unknown) => void;
}

/** Lo que se guarda en la caché: el valor comprimido, o dónde está. */
interface Envelope {
  v: number;
  storedAt: string;
  /** Tamaño del JSON sin comprimir. */
  size: number;
  body: { inline: string } | { file: string; bytes: number; sha256: string };
  [key: string]: JsonValue;
}

/** Un resultado leído de la caché. */
export interface StoredResult<T> {
  value: T;
  storedAt: Date;
}

export interface ServedResult<T> extends StoredResult<T> {
  /**
   * `cache`: lo guardado, o lo que dejó otra petición que lo calculaba. `computed`: lo calculó
   * esta; entonces `storedAt` es cuándo empezó a calcular, aunque ya no valga y no se haya guardado.
   * `stale`: lo guardado, ya vencido, dentro de lo que quien llamó aceptó (`staleMs`); `expiresAt`
   * está en el pasado y nadie lo está refrescando por esta llamada.
   */
  origin: "cache" | "computed" | "stale";
  /**
   * Hasta cuándo vale. `null` si no vence (la política manual, dentro del tope de vida). En un
   * resultado `computed` puede ser un instante ya pasado: se entregó, pero no se guardó.
   */
  expiresAt: Date | null;
}

export interface ResultKey {
  /** Va en el nombre de las entradas y de los archivos: un identificador en minúsculas. */
  workspaceId: string;
  /** SHA-256 en hexadecimal de todo lo que hace distinta a una consulta. */
  digest: string;
}

export interface ServeRequest<T extends JsonValue> extends ResultKey {
  /** Hasta cuándo vale un resultado guardado en `storedAt`. `null` si no vence. */
  expiresOf: (storedAt: Date) => Date | null;
  /**
   * Cuánto después de vencido se acepta un resultado guardado (ADR 0111). Sin esto, o en cero,
   * lo vencido nunca se entrega. Con esto, `serve` devuelve lo vencido (`origin: "stale"`) en vez
   * de calcular, y lo que se guarda vive en el adaptador esta cantidad más que su política.
   */
  staleMs?: number | undefined;
  /**
   * Cuánto después de su vencimiento vive en el adaptador lo que se guarde aquí. Sin esto, lo
   * mismo que `staleMs`. Quien no entrega lo vencido (el precalentado, por ejemplo) pero guarda
   * para quien sí lo entrega, lo pasa sin `staleMs`: guarda para otros, no lee para sí.
   */
  keepStaleMs?: number | undefined;
  /**
   * Calcula el resultado. Solo lo llama quien gana el reclamo. Lo que devuelve se fecha desde que
   * se llamó, no desde que terminó: la lectura de la fuente ocurre dentro.
   */
  compute: () => Promise<T>;
  /**
   * Se pregunta después de calcular y antes de guardar: si da `false` (o falla), lo calculado se
   * entrega a quien lo pidió pero no se guarda. Es para quien sabe que la llave pudo dejar de
   * describir lo calculado mientras corría (lo cargado en el almacén cambió, por ejemplo).
   */
  keep?: () => Promise<boolean>;
  /** Cuánto se espera, como máximo, a que otro lo termine. */
  waitMs: number;
  signal?: AbortSignal | undefined;
  /** El error cuando `signal` se activa mientras se espera. */
  onAbort: () => Error;
  /** El error cuando se acaba `waitMs` sin que nadie termine. */
  onTimeout: () => Error;
}

export interface ResultCache {
  /** El resultado guardado, si hay uno entero y legible. Nunca lanza por un fallo del almacenamiento. */
  read<T extends JsonValue>(key: ResultKey): Promise<StoredResult<T> | undefined>;
  /** Lo entrega de la caché si está vigente; si no, lo calcula una sola instancia y lo guarda. */
  serve<T extends JsonValue>(request: ServeRequest<T>): Promise<ServedResult<T>>;
  /**
   * Guarda un resultado que ya se calculó, sin reclamar la llave ni esperar a nadie. Es para
   * quien no puede sostener el reclamo mientras calcula (la cola de consultas largas, que se
   * corta entre llamadas). Pisa lo que hubiera: la llave dice que es lo mismo. Nunca lanza por un
   * fallo del almacenamiento: se anota y el resultado simplemente no queda guardado.
   */
  put(request: PutRequest, value: JsonValue): Promise<void>;
  /**
   * Recalcula una llave sin que nadie la espere, para quien entregó lo vencido (ADR 0111). Toma el
   * mismo reclamo con dueño que `serve` (ADR 0075): a lo más una instancia calcula una llave a la
   * vez, sea un refresco o un lector que ya no podía recibir lo vencido. Si el reclamo es de otro
   * no espera ni calcula (`busy`); si ya hay algo vigente no calcula (`fresh`); si falla el
   * almacenamiento al reclamar tampoco (`unavailable`). Lo que calcula se guarda por `store`, con
   * la misma regla de fechado. Si `compute` falla, no se guarda nada y el error sale.
   */
  refresh<T extends JsonValue>(request: RefreshRequest<T>): Promise<RefreshOutcome>;
  /** Borra el resultado de una llave. */
  evict(key: ResultKey): Promise<void>;
}

export interface RefreshRequest<T extends JsonValue> extends ResultKey {
  expiresOf: (storedAt: Date) => Date | null;
  /** Lo mismo que `keepStaleMs` en `ServeRequest`: lo que se guarda vive esto más en el adaptador. */
  keepStaleMs?: number | undefined;
  compute: () => Promise<T>;
  keep?: () => Promise<boolean>;
}

export type RefreshOutcome =
  | { kind: "computed" }
  /** Ya había un resultado vigente: nada que refrescar. */
  | { kind: "fresh" }
  /** Otro calcula esta llave ahora mismo. */
  | { kind: "busy" }
  /** No se pudo reclamar (la caché no respondió): no se calculó nada. */
  | { kind: "unavailable" };

export interface PutRequest extends ResultKey {
  /** Hasta cuándo vale un resultado guardado en `storedAt`. `null` si no vence. */
  expiresOf: (storedAt: Date) => Date | null;
  /**
   * Cuándo empezó el cálculo. Lo guardado vale desde ahí, no desde que terminó: una consulta
   * larga leyó al empezar, y fechada al terminar quedaría como recién hecha (revisión de la
   * integración con la cola, ADR 0041). El camino directo (`serve`) fecha igual.
   */
  startedAt: Date;
  /** Lo mismo que `keepStaleMs` en `ServeRequest`: lo guardado vive esto más en el adaptador. */
  keepStaleMs?: number | undefined;
}

/**
 * Los nombres que usa la caché para una llave: la entrada, el archivo, el reclamo y la copia que
 * se entrega vencida.
 */
export function resultNames(key: ResultKey): {
  entry: string;
  file: string;
  flight: string;
  stale: string;
} {
  // Los nombres de archivo solo admiten minúsculas, dígitos y guiones: se revisa aquí.
  if (!UUID.test(key.workspaceId) || !DIGEST.test(key.digest)) {
    throw new AppError("internal", "The result cache key is not valid", {
      details: { reason: "invalid_result_key" },
    });
  }
  const base = `${RESULT_FOLDER}/${key.workspaceId}/${key.digest}`;
  return {
    entry: base,
    file: `${base}.json.gz`,
    flight: `${FLIGHT_FOLDER}/${key.workspaceId}/${key.digest}`,
    stale: `${STALE_FOLDER}/${key.workspaceId}/${key.digest}`,
  };
}

/**
 * Los nombres de la entrega de un cálculo: la entrada en la caché y, si el resultado es grande,
 * su archivo propio. Van bajo el dueño del reclamo que sostuvo ese cálculo, así que cada cálculo
 * tiene los suyos y el archivo nunca es el de una entrada de `qres/` (ADR 0130).
 */
export function deliveryNames(key: ResultKey, owner: string): { entry: string; file: string } {
  resultNames(key);
  if (!UUID.test(owner)) {
    throw new AppError("internal", "The result cache claim owner is not valid", {
      details: { reason: "invalid_result_owner" },
    });
  }
  const entry = `${DELIVERY_FOLDER}/${key.workspaceId}/${key.digest}/${owner}`;
  return { entry, file: `${entry}.json.gz` };
}

function isEnvelope(value: unknown): value is Envelope {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const e = value as Record<string, unknown>;
  if (e.v !== ENTRY_VERSION || typeof e.storedAt !== "string" || typeof e.size !== "number") {
    return false;
  }
  const body = e.body as Record<string, unknown> | null | undefined;
  if (body === null || typeof body !== "object") return false;
  return (
    typeof body.inline === "string" ||
    (typeof body.file === "string" &&
      typeof body.bytes === "number" &&
      typeof body.sha256 === "string")
  );
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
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

/** Lo que hace falta para calcular y guardar una llave: `serve` y `refresh` lo comparten. */
type Computing<T extends JsonValue> = Pick<
  ServeRequest<T>,
  "workspaceId" | "digest" | "expiresOf" | "keepStaleMs" | "compute" | "keep"
>;

export function createResultCache(options: ResultCacheOptions): ResultCache {
  const { cache, files } = options;
  const now = options.now ?? (() => new Date());
  const leaseMs = options.leaseMs ?? 15_000;
  const poll = options.pollMs ?? { min: 40, max: 250 };
  const waitClock = options.waitClock ?? (() => performance.now());
  const operationMs = options.operationMs ?? 5_000;
  const fileOperationMs = options.fileOperationMs ?? 30_000;
  const deliveryMs = options.deliveryMs ?? DEFAULT_DELIVERY_MS;
  const note = (event: string, error: unknown) => {
    try {
      options.onError?.(event, error);
    } catch {
      // Anotar un fallo no puede ser otro fallo.
    }
  };

  /**
   * Espera una operación del almacenamiento, pero no más que su plazo (`operationMs`, o
   * `fileOperationMs` para los archivos): si no respondió, la da por fallida. El plazo es un
   * reloj de este proceso y no depende de que la operación ni nadie más responda. La operación
   * no se cancela (el contrato no tiene cómo): puede llegar después, y quien llama dice qué pasa
   * en ese caso.
   */
  const bounded = <T>(work: Promise<T>, limitMs: number = operationMs): Promise<T> =>
    withDeadline(work, limitMs);

  /**
   * Suelta un reclamo que quedó a nombre de un dueño que ya nadie va a renovar ni soltar. Va de
   * fondo, sin que nadie la espere, y con el dueño: nunca toca el reclamo de otro.
   */
  const releaseOrphan = async (flight: string, owner: string): Promise<void> => {
    try {
      await cache.releaseIfOwner(flight, owner);
    } catch (error) {
      note("result_cache.release_failed", error);
    }
  };

  /**
   * Abre un sobre: lo descomprime, trayendo su archivo (`file`, el único que esta llave puede
   * seguir) si es grande. Lanza si el almacén falla.
   */
  async function unpack<T extends JsonValue>(
    file: string,
    raw: Envelope,
  ): Promise<StoredResult<T> | undefined> {
    const storedAt = new Date(raw.storedAt);
    if (Number.isNaN(storedAt.getTime())) return undefined;
    let packed: Uint8Array;
    if ("inline" in raw.body) {
      packed = Buffer.from(raw.body.inline, "base64");
    } else {
      // Cada llave lee solo su propio archivo: una entrada que apunte a otro (de otra
      // consulta o de otro espacio) no se sigue, aunque traiga su tamaño y su huella.
      if (raw.body.file !== file) {
        note("result_cache.file_mismatch", new Error("The stored result points to another file"));
        return undefined;
      }
      const bytes = await bounded(files.get(file), fileOperationMs);
      // Sin archivo (se limpió, o aún no termina de escribirse) no hay resultado.
      if (bytes === undefined) return undefined;
      if (bytes.length !== raw.body.bytes || sha256(bytes) !== raw.body.sha256) {
        note("result_cache.file_mismatch", new Error("The stored result file does not match"));
        return undefined;
      }
      packed = bytes;
    }
    const json = await gunzip(packed);
    if (json.length !== raw.size) return undefined;
    return { value: JSON.parse(json.toString("utf8")) as T, storedAt };
  }

  /** La entrada de siempre: vive en el adaptador solo mientras su política la da por vigente. */
  async function read<T extends JsonValue>(key: ResultKey): Promise<StoredResult<T> | undefined> {
    const names = resultNames(key);
    try {
      const raw = await bounded(cache.get(names.entry));
      if (raw === undefined || !isEnvelope(raw)) return undefined;
      return await unpack<T>(names.file, raw);
    } catch (error) {
      note("result_cache.read_failed", error);
      return undefined;
    }
  }

  /** La copia para quien pidió lo vencido: vive en el adaptador hasta el tope con que se guardó. */
  async function readStale<T extends JsonValue>(
    key: ResultKey,
  ): Promise<StoredResult<T> | undefined> {
    const names = resultNames(key);
    try {
      const raw = await bounded(cache.get(names.stale));
      if (raw === undefined || !isEnvelope(raw)) return undefined;
      return await unpack<T>(names.file, raw);
    } catch (error) {
      note("result_cache.read_failed", error);
      return undefined;
    }
  }

  /** Un valor ya serializado y comprimido, para guardarlo y entregarlo sin comprimirlo dos veces. */
  interface Packed {
    json: Buffer;
    packed: Buffer;
  }
  async function pack(value: JsonValue): Promise<Packed> {
    const json = Buffer.from(JSON.stringify(value), "utf8");
    return { json, packed: await gzip(json) };
  }
  /** Comprime una sola vez el valor que una llamada guarda y entrega. */
  const packOnce = () => {
    let last: { value: JsonValue; done: Promise<Packed> } | undefined;
    return (value: JsonValue): Promise<Packed> => {
      if (last === undefined || last.value !== value) last = { value, done: pack(value) };
      return last.done;
    };
  };

  /**
   * El sobre de un valor: en línea si es chico; si es grande, su archivo (`file`) va primero y
   * después la entrada, así una entrada siempre apunta a algo que existe. Si el archivo no
   * respondió a tiempo y llega después, queda sin entrada: lo borra la limpieza
   * (`pruneResultFiles`).
   */
  async function seal(file: string, value: Packed, storedAt: Date): Promise<Envelope> {
    let body: Envelope["body"];
    if (value.packed.length <= options.inlineMaxBytes) {
      body = { inline: value.packed.toString("base64") };
    } else {
      await bounded(files.put(file, value.packed), fileOperationMs);
      body = { file, bytes: value.packed.length, sha256: sha256(value.packed) };
    }
    return { v: ENTRY_VERSION, storedAt: storedAt.toISOString(), size: value.json.length, body };
  }

  async function write(
    key: ResultKey,
    value: Packed,
    storedAt: Date,
    ttlMs: number,
    staleTtlMs: number | undefined,
  ) {
    const names = resultNames(key);
    const envelope = await seal(names.file, value, storedAt);
    // Si la entrada no respondió a tiempo y llega después, queda guardada con el `storedAt` que
    // ya traía: es el mismo resultado, más tarde. No se entrega más allá de su política, porque
    // la vigencia se mide al leer, desde `storedAt`, no desde que la entrada llegó.
    await bounded(
      cache.set(names.entry, envelope, {
        ttlMs: Math.max(1, Math.min(Math.floor(ttlMs), options.maxAgeMs)),
      }),
    );
    // La copia para quien pidió lo vencido va después de la entrada y siempre queda al día con
    // ella: o es la de este mismo resultado, o no hay. Si quedara la de un resultado anterior, al
    // vencer este se entregaría algo más viejo que lo último que se calculó.
    if (staleTtlMs === undefined) {
      await bounded(cache.delete(names.stale));
      return;
    }
    await bounded(
      cache.set(names.stale, envelope, {
        ttlMs: Math.max(1, Math.min(Math.floor(staleTtlMs), options.maxAgeMs)),
      }),
    );
  }

  /**
   * Lo guardado que se puede entregar ahora: vigente, o, si `staleMs` lo permite, vencido hace
   * menos que eso. Nada más viejo que el tope de vida de la instalación se entrega, tampoco
   * vencido: ese tope es absoluto.
   *
   * Lo vigente sale de la entrada de siempre, que en el adaptador no vive más que su política.
   * Lo vencido sale solo de la copia aparte, que en el adaptador no vive más que su política más
   * el tope con que se guardó: los dos bordes (cuándo vence y hasta cuándo se entrega vencido)
   * los cuenta el servicio de caché, igual para todas las instancias. El reloj de este proceso
   * los vuelve a medir, con la política y el tope de hoy, y solo puede acortarlos: una copia que
   * este reloj todavía no da por vencida no se entrega, ni como vigente ni como vencida.
   */
  async function lookup<T extends JsonValue>(
    request: { workspaceId: string; digest: string; expiresOf: (at: Date) => Date | null },
    staleMs: number,
  ): Promise<ServedResult<T> | undefined> {
    const stored = await read<T>(request);
    if (stored !== undefined) {
      const at = now().getTime();
      const expiresAt = request.expiresOf(stored.storedAt);
      if (
        at - stored.storedAt.getTime() < options.maxAgeMs &&
        (expiresAt === null || expiresAt.getTime() > at)
      ) {
        return { ...stored, origin: "cache", expiresAt };
      }
    }
    if (!(staleMs > 0)) return undefined;
    const copy = await readStale<T>(request);
    if (copy === undefined) return undefined;
    const at = now().getTime();
    if (at - copy.storedAt.getTime() >= options.maxAgeMs) return undefined;
    const expiresAt = request.expiresOf(copy.storedAt);
    if (expiresAt === null || expiresAt.getTime() > at) return undefined;
    if (at - expiresAt.getTime() >= staleMs) return undefined;
    return { ...copy, origin: "stale", expiresAt };
  }

  /**
   * Intenta reclamar la llave. Si la caché no responde, o responde tarde, no se sabe si el reclamo
   * quedó puesto: cuando la operación conteste se suelta, con el dueño, para que nadie espere a
   * que venza (ADR 0075). Si no contesta nunca, vence solo en `leaseMs`.
   */
  async function claim(
    flight: string,
  ): Promise<{ kind: "won"; owner: string } | { kind: "lost" } | { kind: "failed" }> {
    const owner = randomUUID();
    let attempt: Promise<boolean> | undefined;
    try {
      attempt = cache.setIfAbsent(flight, owner, { ttlMs: leaseMs });
      return (await bounded(attempt)) ? { kind: "won", owner } : { kind: "lost" };
    } catch (error) {
      note("result_cache.claim_failed", error);
      attempt
        ?.then(
          (won) => won,
          () => true,
        )
        .then((maybeMine) => (maybeMine ? releaseOrphan(flight, owner) : undefined));
      return { kind: "failed" };
    }
  }

  /**
   * El dueño del reclamo vivo de una llave, o `undefined` si no hay reclamo, no se pudo leer o el
   * valor no es un dueño de los que arma esta caché. Es lo que dice a qué cálculo se espera.
   */
  async function readOwner(flight: string): Promise<string | undefined> {
    try {
      const owner = await bounded(cache.get(flight));
      return typeof owner === "string" && UUID.test(owner) ? owner : undefined;
    } catch (error) {
      note("result_cache.owner_read_failed", error);
      return undefined;
    }
  }

  /**
   * Lo que el cálculo de `owner` dejó para los que lo esperaban, si sigue ahí y calza. Nunca
   * lanza: lo que falte o no calce es "no hay", y quien esperaba calcula (ADR 0130).
   */
  async function readDelivery<T extends JsonValue>(
    key: ResultKey,
    owner: string,
  ): Promise<StoredResult<T> | undefined> {
    try {
      const names = deliveryNames(key, owner);
      const raw = await bounded(cache.get(names.entry));
      if (raw === undefined || !isEnvelope(raw)) return undefined;
      return await unpack<T>(names.file, raw);
    } catch (error) {
      note("result_cache.delivery_read_failed", error);
      return undefined;
    }
  }

  /**
   * Si el cálculo de `owner` ya publicó su entrega, mirando solo su entrada. Es la primera mirada
   * de quien llega (ADR 0130, "Cambios de la revisión"), y tiene tres respuestas porque de ella
   * depende que una petición nueva no reciba un cálculo que terminó antes de que llegara:
   * - `yes`: la entrada está, se pueda abrir o no (un archivo que falta o no calza no la vuelve
   *   "sin publicar": ese cálculo ya terminó igual).
   * - `no`: la caché respondió que no está.
   * - `unknown`: no se pudo saber (la caché falló o no respondió a tiempo). No es un "no": quien
   *   llama no adopta a ese dueño y vuelve a mirar en la vuelta siguiente.
   * No trae el archivo de un resultado grande: para saber si se publicó basta la entrada.
   */
  async function published(key: ResultKey, owner: string): Promise<"yes" | "no" | "unknown"> {
    try {
      const names = deliveryNames(key, owner);
      return (await bounded(cache.get(names.entry))) === undefined ? "no" : "yes";
    } catch (error) {
      note("result_cache.delivery_read_failed", error);
      return "unknown";
    }
  }

  /**
   * Deja lo que este cálculo devuelve para los que lo esperan, bajo su dueño. Va antes de soltar
   * el reclamo, siempre (también lo que nació vencido y no se guardó, o lo que `keep` no dejó
   * guardar): un resultado puede quedar con menos vida que una vuelta de espera, y la entrega no
   * depende de la vida de la entrada. Nunca lanza: si no se pudo, los que esperaban calculan.
   */
  async function deliver(
    key: ResultKey,
    owner: string,
    served: { value: JsonValue; storedAt: Date },
    packOf: (value: JsonValue) => Promise<Packed>,
  ): Promise<void> {
    try {
      const names = deliveryNames(key, owner);
      const envelope = await seal(names.file, await packOf(served.value), served.storedAt);
      const attempt = cache.set(names.entry, envelope, {
        ttlMs: Math.max(1, Math.floor(deliveryMs)),
      });
      try {
        await bounded(attempt);
      } catch (error) {
        // No se sabe si quedó escrita. Si llega después de soltar el reclamo, ya no corresponde
        // a un reclamo vivo: se borra apenas conteste, como el reclamo de `claim` (ADR 0075).
        attempt.then(
          () => cache.delete(names.entry).catch(() => undefined),
          () => undefined,
        );
        throw error;
      }
    } catch (error) {
      note("result_cache.delivery_failed", error);
    }
  }

  /**
   * Quien perdió el reclamo mira a quién espera. Devuelve lo que ya entregó el cálculo que
   * esperaba, o el dueño al que sigue esperando (ADR 0130):
   * - Una entrega solo se acepta si no estaba la primera vez que se miró al dueño, y esa mirada
   *   es posterior a haberlo leído en el reclamo. Si ya estaba, ese cálculo terminó antes de que
   *   esta petición llegara (el reclamo solo sigue puesto porque soltarlo falló): se suelta, con
   *   el dueño, y esta petición calcula.
   * - Si esa primera mirada no se pudo hacer (la caché falló o no respondió a tiempo), no se sabe
   *   si la entrega ya estaba: no se adopta a ese dueño, y la vuelta siguiente mira de nuevo. Tomar
   *   un fallo por "no estaba" dejaba que una petición nueva, con el reclamo de un cálculo ya
   *   terminado todavía puesto, recibiera ese cálculo en la mirada siguiente. Lo peor que pasa
   *   ahora es que quien sí esperaba encuentre la entrega ya publicada cuando por fin puede mirar,
   *   y calcule: una consulta de más.
   * - Si el dueño cambió (el reclamo venció y otro calcula), primero se mira la entrega del
   *   anterior y después se pasa al nuevo.
   */
  async function follow<T extends JsonValue>(
    request: ServeRequest<T>,
    flight: string,
    watching: string | undefined,
  ): Promise<{ done: ServedResult<T> } | { watching: string | undefined }> {
    const current = await readOwner(flight);
    if (current === undefined || current === watching) return { watching };
    if (watching !== undefined) {
      const earlier = await delivered<T>(request, watching);
      if (earlier !== undefined) return { done: earlier };
    }
    const first = await published(request, current);
    if (first === "unknown") return { watching };
    if (first === "yes") {
      try {
        await bounded(cache.releaseIfOwner(flight, current));
      } catch (error) {
        note("result_cache.release_failed", error);
      }
      return { watching: undefined };
    }
    return { watching: current };
  }

  /** La entrega de un dueño, como la recibe quien la esperaba: lo mismo que recibió el primero. */
  async function delivered<T extends JsonValue>(
    request: Pick<ResultKey & ServeRequest<T>, "workspaceId" | "digest" | "expiresOf">,
    owner: string,
  ): Promise<ServedResult<T> | undefined> {
    const stored = await readDelivery<T>(request, owner);
    if (stored === undefined) return undefined;
    return { ...stored, origin: "cache", expiresAt: request.expiresOf(stored.storedAt) };
  }

  async function serve<T extends JsonValue>(request: ServeRequest<T>): Promise<ServedResult<T>> {
    const names = resultNames(request);
    const staleMs = Math.max(0, request.staleMs ?? 0);
    const hit = () => lookup<T>(request, staleMs);
    // Lo que se guarda aquí vive lo que dice `keepStaleMs`, o lo que este lector tolera.
    const writer = { ...request, keepStaleMs: request.keepStaleMs ?? request.staleMs };

    const found = await hit();
    if (found) return found;

    const started = waitClock();
    let sleepFor = poll.min;
    // El dueño del cálculo que esta petición espera, una vez que lo vio calcular sin entrega.
    let watching: string | undefined;
    for (;;) {
      const turn = await claim(names.flight);
      // Sin poder coordinar, cada uno calcula lo suyo: más lento, no incorrecto.
      if (turn.kind === "failed") return computeAndStore(writer, packOnce());
      if (turn.kind === "won") return leader(writer, names.flight, turn.owner, watching);

      if (request.signal?.aborted) throw request.onAbort();
      const remaining = request.waitMs - (waitClock() - started);
      if (remaining <= 0) throw request.onTimeout();
      const next = await follow(request, names.flight, watching);
      if ("done" in next) return next.done;
      watching = next.watching;
      await defaultSleep(Math.min(sleepFor, remaining), request.signal);
      if (request.signal?.aborted) throw request.onAbort();
      sleepFor = Math.min(poll.max, Math.ceil(sleepFor * 1.5));
      const done = await hit();
      if (done) return done;
      if (watching !== undefined) {
        const theirs = await delivered<T>(request, watching);
        if (theirs) return theirs;
      }
    }
  }

  async function refresh<T extends JsonValue>(request: RefreshRequest<T>): Promise<RefreshOutcome> {
    const names = resultNames(request);
    const turn = await claim(names.flight);
    if (turn.kind === "failed") return { kind: "unavailable" };
    if (turn.kind === "lost") return { kind: "busy" };
    const served = await leader(request, names.flight, turn.owner, undefined);
    return { kind: served.origin === "computed" ? "computed" : "fresh" };
  }

  /** Quien ganó el reclamo: mira de nuevo, calcula, guarda y suelta. */
  async function leader<T extends JsonValue>(
    request: Computing<T>,
    flight: string,
    owner: string,
    watching: string | undefined,
  ): Promise<ServedResult<T>> {
    // Mientras calcula, renueva el reclamo, y solo si sigue siendo suyo. Si el proceso muere,
    // deja de renovarse y vence. Si renovar dice que ya no es suyo, el reclamo venció sin que
    // alcanzara a renovarlo, y hay dos casos:
    // - Está libre: lo vuelve a reclamar con su mismo dueño (`setIfAbsent`, atómico) y sigue
    //   renovando. Si lo dejara libre, el siguiente que llegue calcularía lo mismo a la par.
    // - Otro lo tomó (ese `setIfAbsent` pierde): no lo toca. Lo anota y sigue calculando, porque
    //   el resultado vale igual (la llave dice que es la misma consulta). Cada latido vuelve a
    //   mirar: si el otro termina o muere y el reclamo queda libre, lo retoma.
    // Nada de esto se decide una sola vez ni depende de cuánto tarde cada paso: cada latido
    // pregunta de nuevo, y cada pregunta es una operación atómica del contrato.
    // Las renovaciones no se esperan entre sí (una que no termina no frena a las siguientes,
    // hasta el tope de más abajo), así que dos pueden volver tarde a la vez: una retoma el
    // reclamo y la otra lo ve ocupado. Por eso, antes de darlo por ajeno, pregunta otra vez si
    // es suyo.
    // Un fallo al renovar no es perder el reclamo: se anota y se vuelve a intentar en el
    // siguiente latido.
    // Al terminar, quien calcula NO espera a las renovaciones en curso: una que nunca responde
    // dejaría colgada a la petición que ya tiene su resultado. En vez de esperar, cierra el
    // latido (`closed`) y suelta. Una renovación que quedó en vuelo y llega después de soltar
    // mira `closed` antes de cada paso, y si alguno le devuelve el reclamo (lo retomó o lo
    // renovó), lo suelta ella misma, con `releaseIfOwner`: solo si sigue siendo suyo, nunca el de
    // otro, también si el paso falla después del cierre. Si una renovación llegó a la caché y su
    // respuesta nunca vuelve, no puede soltar: el reclamo queda puesto hasta que venza
    // (`leaseMs`, sin nadie que lo renueve), nunca para siempre y nunca con dos dueños.
    let closed = false;
    let mine = true;
    const releaseLate = (): Promise<void> => releaseOrphan(flight, owner);
    const renew = async (): Promise<void> => {
      if (await cache.renewIfOwner(flight, owner, { ttlMs: leaseMs })) {
        if (closed) await releaseLate();
        else mine = true;
        return;
      }
      if (closed) return;
      if (await cache.setIfAbsent(flight, owner, { ttlMs: leaseMs })) {
        if (closed) {
          await releaseLate();
          return;
        }
        mine = true;
        note("result_cache.lease_retaken", new Error("The claim expired and was taken again"));
        return;
      }
      if (closed) return;
      if (await cache.renewIfOwner(flight, owner, { ttlMs: leaseMs })) {
        if (closed) await releaseLate();
        else mine = true;
        return;
      }
      if (closed || !mine) return;
      mine = false;
      note("result_cache.lease_lost", new Error("The claim is no longer this request's"));
    };
    // Las renovaciones sin respuesta tienen tope: con `MAX_PENDING_RENEWALS` en el aire no se
    // lanza otra. Sin tope, una caché que no contesta juntaría una renovación por latido mientras
    // dure el cálculo, cada una con su conexión tomada. El tope cuenta respuestas, no tiempo: en
    // cuanto una vuelve (bien, mal o tarde), el latido siguiente renueva otra vez. Mientras
    // tanto el reclamo no se renueva y puede vencer: otro lo toma y calcula lo mismo a la par
    // (una consulta de más, nunca un resultado ajeno), y esta petición sigue y entrega lo suyo.
    let pending = 0;
    let stalled = false;
    const beat = setInterval(
      () => {
        if (pending >= MAX_PENDING_RENEWALS) {
          if (!stalled) {
            stalled = true;
            note(
              "result_cache.renew_stalled",
              new Error("The claim renewals are not being answered"),
            );
          }
          return;
        }
        stalled = false;
        pending += 1;
        renew()
          .catch(async (error) => {
            if (!closed) {
              note("result_cache.renew_failed", error);
              return;
            }
            // Falló después del cierre: el paso pudo llegar a la caché y haber retomado el
            // reclamo sin que nadie lo sepa. Se suelta por si acaso: con el dueño, no toca el de
            // otro.
            await releaseLate();
          })
          .finally(() => {
            pending -= 1;
          });
      },
      Math.max(1, Math.floor(leaseMs / 3)),
    );
    beat.unref?.();
    try {
      // Lo que entrega a los que esperan es lo mismo que devuelve (ADR 0130): lo que encontró
      // vigente o lo que calculó, y va antes de soltar. Lo que recibió de una entrega ajena no.
      const packOf = packOnce();
      const { served, relay } = await decide(request, watching, packOf);
      if (!relay) await deliver(request, owner, served, packOf);
      return served;
    } finally {
      clearInterval(beat);
      closed = true;
      // Solo si sigue siendo suyo: si otro lo tomó, lo que dice la caché es de ese otro. Con
      // plazo, como todo: si la suelta no responde, quien pidió recibe igual su resultado. Si
      // llega después, suelta entonces; si no llega nunca, el reclamo vence solo en `leaseMs`.
      try {
        await bounded(cache.releaseIfOwner(flight, owner));
      } catch (error) {
        note("result_cache.release_failed", error);
      }
    }
  }

  /**
   * Lo que devuelve quien ganó el reclamo. Otra petición pudo terminar justo antes de que esta
   * reclamara: solo lo vigente cuenta, porque quien calcula está aquí por no haber nada que
   * entregar, ni vencido. Y si esta petición esperaba el cálculo de otro dueño que terminó
   * entre su última mirada y el reclamo, recibe la entrega de ese dueño en vez de calcular.
   * `relay` dice que lo devuelto es esa entrega: no se vuelve a publicar bajo este dueño, porque
   * ese cálculo ya terminó y una petición que llegara mientras esta tiene el reclamo recibiría un
   * resultado de antes de que llegara. Los que esperaban a ese dueño ya miran su entrega.
   */
  async function decide<T extends JsonValue>(
    request: Computing<T>,
    watching: string | undefined,
    packOf: (value: JsonValue) => Promise<Packed>,
  ): Promise<{ served: ServedResult<T>; relay: boolean }> {
    const other = await lookup<T>(request, 0);
    if (other !== undefined) return { served: other, relay: false };
    if (watching !== undefined) {
      const theirs = await delivered<T>(request, watching);
      if (theirs !== undefined) return { served: theirs, relay: true };
    }
    return { served: await computeAndStore(request, packOf), relay: false };
  }

  /** Si lo calculado se guarda: sin `keep`, sí; si `keep` falla, no. */
  async function keeps(keep: (() => Promise<boolean>) | undefined): Promise<boolean> {
    if (keep === undefined) return true;
    try {
      // `keep` es de quien llama y suele preguntar a una base: con plazo, como el almacenamiento.
      return await bounded(keep());
    } catch (error) {
      note("result_cache.keep_failed", error);
      return false;
    }
  }

  /**
   * Cuánto vale lo que se empezó a calcular en `startedAt` y terminó ahora, o `undefined` si ya no
   * vale y no debe guardarse. Es la única regla de fechado de la caché (la usan `put` y el camino
   * directo, ADR 0041, decisión del equipo del 22-nov-2026): lo calculado tiene la edad del momento en
   * que se empezó a leer la fuente, no la de cuando se terminó, y un resultado que ya pasó su
   * política o el tope de vida de la instalación mientras se calculaba no se guarda. Fechado al
   * terminar, un cálculo detenido más que la política dejaba lo que leyó al principio como si
   * fuera de ahora. Nunca fecha desde el futuro: si el reloj retrocedió, vale desde ahora.
   */
  const datingOf = (
    startedAt: Date,
    expiresOf: (storedAt: Date) => Date | null,
    keepStaleMs = 0,
  ): {
    storedAt: Date;
    expiresAt: Date | null;
    ttlMs: number | undefined;
    /** Cuánto vive la copia para quien pidió lo vencido; `undefined` si no se guarda ninguna. */
    staleTtlMs: number | undefined;
  } => {
    const at = now();
    const storedAt = startedAt.getTime() < at.getTime() ? startedAt : at;
    const age = at.getTime() - storedAt.getTime();
    const expiresAt = expiresOf(storedAt);
    const untilExpiry = expiresAt === null ? Infinity : expiresAt.getTime() - at.getTime();
    const untilMaxAge = options.maxAgeMs - age;
    // La entrada vive lo que le queda a su política, como siempre (ADR 0109): sin tiempo que
    // quede (política vencida, o tope de vida cumplido), no hay qué guardar.
    const left = Math.min(untilExpiry, untilMaxAge);
    if (!(left > 0)) return { storedAt, expiresAt, ttlMs: undefined, staleTtlMs: undefined };
    // La copia vive `keepStaleMs` más que la política, nunca más que el tope de vida. Solo si la
    // política vence: lo que no vence no tiene "vencido".
    const staleTtlMs =
      keepStaleMs > 0 && Number.isFinite(untilExpiry)
        ? Math.min(untilExpiry + keepStaleMs, untilMaxAge)
        : undefined;
    return { storedAt, expiresAt, ttlMs: left, staleTtlMs };
  };

  /**
   * Guarda lo calculado si todavía vale, fechado desde `startedAt`. `keep`, si hay, se pregunta
   * solo cuando lo calculado aún vale, y la vigencia se vuelve a medir después de preguntar: la
   * pregunta puede tardar. Nunca lanza por un fallo del almacenamiento.
   */
  async function store(
    key: ResultKey,
    value: JsonValue,
    startedAt: Date,
    expiresOf: (storedAt: Date) => Date | null,
    keep: (() => Promise<boolean>) | undefined,
    keepStaleMs: number,
    packOf: (value: JsonValue) => Promise<Packed>,
  ): Promise<void> {
    if (datingOf(startedAt, expiresOf, keepStaleMs).ttlMs === undefined) return;
    if (!(await keeps(keep))) return;
    const { storedAt, ttlMs, staleTtlMs } = datingOf(startedAt, expiresOf, keepStaleMs);
    if (ttlMs === undefined) return;
    try {
      await write(key, await packOf(value), storedAt, ttlMs, staleTtlMs);
    } catch (error) {
      note("result_cache.write_failed", error);
    }
  }

  async function computeAndStore<T extends JsonValue>(
    request: Computing<T>,
    packOf: (value: JsonValue) => Promise<Packed>,
  ): Promise<ServedResult<T>> {
    // Se fecha al empezar a calcular, como `put`: lo que `compute` lee es de este momento.
    const startedAt = now();
    const value = await request.compute();
    await store(
      request,
      value,
      startedAt,
      request.expiresOf,
      request.keep,
      request.keepStaleMs ?? 0,
      packOf,
    );
    const { storedAt, expiresAt } = datingOf(startedAt, request.expiresOf, request.keepStaleMs);
    return { value, storedAt, origin: "computed", expiresAt };
  }

  return {
    read,
    serve,
    async put(request, value) {
      await store(
        request,
        value,
        request.startedAt,
        request.expiresOf,
        undefined,
        request.keepStaleMs ?? 0,
        packOnce(),
      );
    },
    refresh,
    async evict(key) {
      const names = resultNames(key);
      await bounded(cache.delete(names.entry));
      await bounded(cache.delete(names.stale));
      try {
        await bounded(files.delete(names.file), fileOperationMs);
      } catch (error) {
        note("result_cache.evict_failed", error);
      }
    },
  };
}

/**
 * Borra los archivos de resultados grandes que ya no tienen su entrada en la caché ni su copia
 * para quien pidió lo vencido (vencieron o se invalidaron). Los llama la limpieza horaria. Un archivo recién escrito, cuya entrada
 * aún no se guardó, puede borrarse por error: pasa en una ventana de milisegundos y el resultado
 * simplemente se vuelve a calcular.
 */
export async function pruneResultFiles(
  cache: Cache,
  files: FileStore,
  onError?: (event: string, error: unknown) => void,
): Promise<number> {
  let removed = 0;
  for (const info of await files.list(`${RESULT_FOLDER}/`)) {
    const match = /^qres\/([0-9a-f-]{36})\/([0-9a-f]{64})\.json\.gz$/.exec(info.key);
    if (!match) continue;
    const [, workspaceId = "", digest = ""] = match;
    try {
      const names = resultNames({ workspaceId, digest });
      if (
        (await cache.get(names.entry)) === undefined &&
        (await cache.get(names.stale)) === undefined
      ) {
        await files.delete(info.key);
        removed += 1;
      }
    } catch (error) {
      onError?.("result_cache.prune_failed", error);
    }
  }
  await pruneDeliveryFiles(cache, files, onError);
  return removed;
}

/**
 * Borra los archivos de las entregas (`qdeliver/`) cuya entrega ya no está en la caché: vencieron
 * o nunca llegaron a escribirse (ADR 0130). Un archivo escrito antes que su entrada tiene la
 * misma gracia que los de resultados: si se borra en esa ventana de milisegundos, quien esperaba
 * no encuentra la entrega y calcula. No cuenta en lo que devuelve `pruneResultFiles`.
 */
async function pruneDeliveryFiles(
  cache: Cache,
  files: FileStore,
  onError?: (event: string, error: unknown) => void,
): Promise<void> {
  for (const info of await files.list(`${DELIVERY_FOLDER}/`)) {
    const match = /^qdeliver\/([0-9a-f-]{36})\/([0-9a-f]{64})\/([0-9a-f-]{36})\.json\.gz$/.exec(
      info.key,
    );
    if (!match) continue;
    const [, workspaceId = "", digest = "", owner = ""] = match;
    try {
      const names = deliveryNames({ workspaceId, digest }, owner);
      if ((await cache.get(names.entry)) === undefined) await files.delete(info.key);
    } catch (error) {
      onError?.("result_cache.prune_failed", error);
    }
  }
}
