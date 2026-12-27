/**
 * Quitar los secretos de una conexión, por su valor, de todo lo que sale de un conector y no son
 * datos de la fuente: errores, registro y diagnóstico de la prueba.
 *
 * El registro de la app ya oculta los campos con nombre de secreto y, en un texto, lo que
 * reconoce por su forma: la contraseña de una dirección, una cabecera (`Authorization: ...`) o un
 * nombre de secreto con su valor (`password=...`). Eso no alcanza: no sabe dónde termina un valor
 * sin comillas que trae un espacio, y una fuente o un conector puede escribir la contraseña sin
 * nombre delante. Aquí se busca el valor mismo de cada secreto de la conexión, y sus formas de
 * siempre:
 * - tal cual, y sin los espacios de sus extremos;
 * - escrito para una dirección, con cualquier mezcla de signos escritos con `%` (cada programa
 *   escribe así unos signos y deja otros), o para un formulario (`+` por espacio);
 * - escrito dentro de un texto JSON (`\"` por `"`) o citado con barras invertidas;
 * - con las comillas simples dobladas, como dentro de un texto SQL;
 * - si el secreto tiene varias líneas (una llave), cada línea larga por separado;
 * - si el secreto es un documento JSON (el archivo de una cuenta de servicio), además cada
 *   texto de varias líneas que traiga adentro: la llave, ya sin las barras del archivo;
 * - lo que queda de él cuando `scrub` de `core` tapó solo una parte (pasa con una contraseña
 *   con arroba y barra escrita tal cual en una dirección, o con un espacio detrás de
 *   `password=`);
 * - y su principio, cuando el mensaje de la fuente se cortó justo en medio.
 *
 * Nada de esto arma una expresión regular con el secreto: una que no cabe falla con un error
 * que trae escrito el secreto entero.
 *
 * Las filas, las columnas y el catálogo no se tocan: son datos de la fuente, no del conector.
 */
import { AppError, isAppError, scrub } from "@mixto/core";
import type {
  AnyConnector,
  ConnectorContext,
  ConnectorLog,
  ConnectorSession,
  JobTicket,
  ResultCursor,
  TestReport,
} from "./connector";
import {
  MAX_SOURCE_MESSAGE_LENGTH,
  SourceError,
  sourceErrorClass,
  toSourceErrorData,
} from "./errors";
import { type FieldValues, secretKeysOf } from "./fields";

/** Lo que queda en lugar de un secreto. Es la misma marca que deja `scrub` de `core`. */
export const REDACTED_SECRET = "[redacted]";

/** Una línea de un secreto de varias líneas se busca sola desde este largo. */
export const MIN_SECRET_LINE_LENGTH = 16;

const MAX_DEPTH = 8;
const TRUNCATED = "[truncated]";
const CIRCULAR = "[circular]";
/** Con lo que termina un mensaje de la fuente que se cortó (`errors.ts`). */
const CLIPPED = "…";

export interface SecretRedactor {
  /** No hay nada que buscar: todo pasa igual. */
  readonly empty: boolean;
  /** El texto con cada secreto, en cualquiera de sus formas, cambiado por la marca. */
  text(text: string): string;
  /**
   * Una copia del valor con los secretos cambiados en cada texto, a cualquier profundidad.
   * Un error se vuelve a armar con `error`.
   */
  value(value: unknown): unknown;
  /**
   * El mismo error, vuelto a armar sin los secretos: mensaje, mensaje de la fuente, detalles,
   * traza y causa. Un `SourceError` sigue siendo un `SourceError` de la misma clase, y un
   * `AppError` conserva su código. Los demás quedan como `Error` con el mismo nombre.
   */
  error(error: unknown): unknown;
  /** Si el texto trae alguno de los secretos, en cualquiera de sus formas. */
  finds(text: string): boolean;
}

/** Las maneras en que un mismo texto queda escrito al pasar por otro programa. */
function spellings(text: string): string[] {
  const out = [text];
  const encoded = (encode: () => string) => {
    try {
      out.push(encode());
    } catch {
      // Un texto con medio carácter suelto no se puede escribir para una dirección. Tal cual
      // igual se busca.
    }
  };
  encoded(() => encodeURIComponent(text));
  encoded(() => new URLSearchParams({ v: text }).toString().slice(2));
  const json = JSON.stringify(text).slice(1, -1);
  // Quien cita con comilla simple escribe las barras igual que JSON, pero no toca la comilla
  // doble, y a veces le pone barra a la simple.
  const bare = json.replaceAll('\\"', '"');
  out.push(json, bare, bare.replaceAll("'", "\\'"), text.replaceAll("'", "''"));
  return out;
}

/** Los textos de varias líneas que trae adentro un secreto con forma de documento JSON. */
function innerTexts(secret: string): string[] {
  const trimmed = secret.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  const out: string[] = [];
  const walk = (value: unknown, depth: number): void => {
    if (typeof value === "string") {
      if (/[\r\n]/.test(value)) out.push(value);
    } else if (value !== null && typeof value === "object" && depth < MAX_DEPTH) {
      for (const inner of Object.values(value)) walk(inner, depth + 1);
    }
  };
  walk(parsed, 0);
  return out;
}

/** Las partes de un secreto que se buscan por separado: él mismo, recortado, y sus líneas. */
function pieces(secret: string): string[] {
  const out = [secret, secret.trim()];
  if (/[\r\n]/.test(secret)) {
    for (const line of secret.split(/\r\n|\r|\n/)) {
      const trimmed = line.trim();
      if (trimmed.length >= MIN_SECRET_LINE_LENGTH) out.push(trimmed);
    }
  }
  for (const inner of innerTexts(secret)) out.push(...pieces(inner));
  return out;
}

/** Las formas en que un secreto puede aparecer escrito. */
export function secretForms(secret: string): string[] {
  const forms = new Set<string>();
  for (const piece of pieces(secret)) {
    for (const spelling of spellings(piece)) forms.add(spelling);
  }
  forms.delete("");
  return [...forms];
}

/**
 * Cada lugar donde `scrub` reconoce un secreto: lo que va antes, lo que va después, y si deja
 * siempre un signo suyo justo después de la marca (la arroba de una dirección, la comilla que
 * cierra un valor citado).
 */
const SCRUB_PROBES: readonly { before: string; after: string; keeps: number }[] = [
  // Dentro de una dirección tapa hasta la última arroba que alcanza sin cruzar una barra ni un
  // espacio. De `P@ss/w0rd` queda `[redacted]@ss/w0rd`.
  { before: "x://u:", after: "@h", keeps: 1 },
  // En un parámetro con nombre de secreto tapa hasta el primer `&`, `#` o espacio. De `ab&cd`
  // queda `[redacted]&cd`.
  { before: "?key=", after: "", keeps: 0 },
  // Un nombre y su valor sin comillas: hasta el primer espacio. De `ab cd` queda `[redacted] cd`.
  { before: "token=", after: "", keeps: 0 },
  // El de una cabecera: hasta el final de la línea.
  { before: "authorization: ", after: "", keeps: 0 },
  // Con comillas: hasta la comilla que parece cerrarlo. De `ab", cd` queda `[redacted]", cd`.
  { before: 'token="', after: '"', keeps: 1 },
  { before: "token='", after: "'", keeps: 1 },
  { before: "token=`", after: "`", keeps: 1 },
  // Con comillas con barra, como en un JSON citado una vez (`\"`) o dos (`\\\"`): hasta la
  // comilla con esas mismas barras. De `ab\", cd` queda `[redacted]\", cd`.
  ...["\\", "\\\\\\"].flatMap((slashes) =>
    ['"', "'", "`"].map((quote) => ({
      before: `token=${slashes}${quote}`,
      after: `${slashes}${quote}`,
      keeps: slashes.length + 1,
    })),
  ),
];

/**
 * Lo que `scrub` deja de un secreto cuando tapa solo una parte, con la marca puesta. Se averigua
 * preguntándole a `scrub` por cada lugar donde reconoce un secreto, no copiando sus reglas: si
 * `scrub` cambia, esto sigue lo que hace. De cada resto, lo que no basta para reconocerlo en un
 * mensaje cortado son sus `lead` primeros caracteres: la marca y lo que `scrub` deja siempre tras
 * ella, cuando el resto empieza con la marca. Si antes de la marca va el principio del secreto
 * (una dirección con su clave, un `usuario=... password=...`), ese principio ya lo delata y no
 * se descuenta nada: descontarlo dejaba a la vista el principio de un secreto cortado justo en
 * la marca.
 */
function scrubLeftovers(form: string): { text: string; lead: number }[] {
  const out: { text: string; lead: number }[] = [];
  for (const { before, after, keeps } of SCRUB_PROBES) {
    const said = scrub(`${before}${form}${after}`);
    if (!said.startsWith(before) || !said.endsWith(after)) continue;
    const left = said.slice(before.length, said.length - after.length);
    const mark = left.indexOf(REDACTED_SECRET);
    const marked = mark + REDACTED_SECRET.length + keeps;
    // Sin nada del secreto después de la marca no hay resto: `'[redacted]` es como queda
    // cualquier valor citado, y buscarlo taparía otros.
    if (mark < 0 || left.length <= marked) continue;
    out.push({ text: left, lead: mark === 0 ? marked : 0 });
  }
  return out;
}

/** Un tramo del texto: desde dónde y hasta dónde, sin incluir el final. */
type Span = readonly [start: number, end: number];

/** Dónde aparece cada texto buscado. */
function spansOf(input: string, needles: readonly string[]): Span[] {
  const spans: Span[] = [];
  for (const needle of needles) {
    if (needle.length > input.length) continue;
    let at = input.indexOf(needle);
    while (at !== -1) {
      spans.push([at, at + needle.length]);
      at = input.indexOf(needle, at + needle.length);
    }
  }
  return spans;
}

/** El texto con cada tramo cambiado por la marca. Los tramos que se pisan cuentan como uno. */
function coverSpans(input: string, spans: Span[]): string {
  if (spans.length === 0) return input;
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let out = "";
  let from = 0;
  let [start, end] = spans[0] ?? [0, 0];
  for (const [nextStart, nextEnd] of spans) {
    if (nextStart < end) {
      end = Math.max(end, nextEnd);
      continue;
    }
    out += `${input.slice(from, start)}${REDACTED_SECRET}`;
    from = end;
    start = nextStart;
    end = nextEnd;
  }
  return `${out}${input.slice(from, start)}${REDACTED_SECRET}${input.slice(end)}`;
}

function hexValue(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

/** El byte escrito como `%XX` en esa posición, o -1. */
function percentByte(input: string, at: number): number {
  if (input.charCodeAt(at) !== 37 || at + 2 >= input.length) return -1;
  const high = hexValue(input.charCodeAt(at + 1));
  const low = hexValue(input.charCodeAt(at + 2));
  return high < 0 || low < 0 ? -1 : high * 16 + low;
}

/** El carácter escrito con `%` que empieza en esa posición, y cuánto ocupa. Null si no hay. */
function percentChar(input: string, at: number): { char: string; length: number } | null {
  const first = percentByte(input, at);
  if (first < 0) return null;
  if (first < 0x80) return { char: String.fromCharCode(first), length: 3 };
  const size = first >= 0xf0 ? 4 : first >= 0xe0 ? 3 : first >= 0xc2 ? 2 : 0;
  if (size === 0 || first > 0xf4) return null;
  let point = first & (0xff >> (size + 1));
  for (let i = 1; i < size; i += 1) {
    const next = percentByte(input, at + 3 * i);
    if (next < 0x80 || next > 0xbf) return null;
    point = point * 64 + (next & 0x3f);
  }
  const smallest = size === 2 ? 0x80 : size === 3 ? 0x800 : 0x10000;
  if (point < smallest || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return null;
  return { char: String.fromCodePoint(point), length: 3 * size };
}

/**
 * El texto con lo escrito con `%` vuelto a leer, y de qué tramo del original salió cada
 * carácter. Null si no había nada que leer. Con `plus`, además cada `+` se lee como espacio.
 */
function percentDecoded(
  input: string,
  plus: boolean,
): { text: string; starts: number[]; ends: number[] } | null {
  if (!input.includes("%") && !(plus && input.includes("+"))) return null;
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let found = false;
  let at = 0;
  while (at < input.length) {
    const code = input.charCodeAt(at);
    const read =
      code === 37 ? percentChar(input, at) : plus && code === 43 ? { char: " ", length: 1 } : null;
    const char = read === null ? input.charAt(at) : read.char;
    const length = read === null ? 1 : read.length;
    if (read !== null) found = true;
    // Un carácter fuera del plano básico ocupa dos lugares: los dos salen del mismo tramo.
    for (let i = 0; i < char.length; i += 1) {
      chars.push(char.charAt(i));
      starts.push(at);
      ends.push(at + length);
    }
    at += length;
  }
  return found ? { text: chars.join(""), starts, ends } : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Un ocultador para estos secretos. Los vacíos se ignoran. */
export function secretRedactor(secrets: Iterable<string>): SecretRedactor {
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (typeof secret === "string" && secret !== "") {
      for (const form of secretForms(secret)) forms.add(form);
    }
  }
  // Lo que deja `scrub` cuando pasó antes: la forma con una parte ya tapada, o su resto
  // detrás de la marca.
  const leftovers = new Map<string, number>();
  for (const form of [...forms]) {
    forms.add(scrub(form));
    for (const { text, lead } of scrubLeftovers(form)) {
      // Si dos lugares dejan el mismo resto, vale el `lead` más corto: tapa más.
      leftovers.set(text, Math.min(lead, leftovers.get(text) ?? lead));
    }
  }
  forms.delete(REDACTED_SECRET);
  const needles = [...forms, ...leftovers.keys()];
  const empty = needles.length === 0;
  const hasSpace = needles.some((needle) => needle.includes(" "));

  /** Lo escrito con `%`, en cualquier mezcla: se lee, se busca y se devuelve el tramo original. */
  function percentSpans(input: string, plus: boolean): Span[] {
    const decoded = percentDecoded(input, plus);
    if (decoded === null) return [];
    return spansOf(decoded.text, needles).map(
      ([start, end]): Span => [decoded.starts[start] ?? 0, decoded.ends[end - 1] ?? input.length],
    );
  }

  /**
   * Todo se busca en el texto como llegó y se tapa de una sola vez. Tapar primero lo escrito tal
   * cual y buscar después lo escrito con `%` rompía una llave: sus líneas largas quedaban
   * tapadas una por una, el secreto entero ya no se reconocía y la línea corta quedaba a la vista.
   */
  function cover(input: string): string {
    return coverSpans(input, [
      ...spansOf(input, needles),
      ...percentSpans(input, false),
      ...(hasSpace ? percentSpans(input, true) : []),
    ]);
  }

  /**
   * Desde dónde el final del texto es el principio de un secreto: lo que queda cuando el
   * mensaje se cortó en medio de uno. Null si el final no empieza ningún secreto.
   */
  function cutSecretStart(body: string): number | null {
    let best: number | null = null;
    const last = body.charCodeAt(body.length - 1);
    for (const needle of needles) {
      const lead = leftovers.get(needle) ?? 0;
      for (let size = Math.min(needle.length - 1, body.length); size > lead; size -= 1) {
        if (needle.charCodeAt(size - 1) !== last || !body.endsWith(needle.slice(0, size))) continue;
        best = Math.min(best ?? body.length, body.length - size);
        break;
      }
    }
    return best;
  }

  const text = (input: string): string => {
    if (empty || input === "") return input;
    const clipped = input.length === MAX_SOURCE_MESSAGE_LENGTH + 1 && input.endsWith(CLIPPED);
    if (!clipped) return cover(input);
    const body = cover(input.slice(0, -1));
    const cut = cutSecretStart(body);
    return cut === null ? `${body}${CLIPPED}` : `${body.slice(0, cut)}${REDACTED_SECRET}${CLIPPED}`;
  };

  const finds = (input: string): boolean => !empty && text(input) !== input;

  function copy(value: unknown, depth: number, seen: WeakSet<object>): unknown {
    if (typeof value === "string") return text(value);
    if (value === null || typeof value !== "object") return value;
    if (value instanceof Error) return rebuild(value, depth, seen);
    if (value instanceof Date) return value;
    if (seen.has(value)) return CIRCULAR;
    if (depth > MAX_DEPTH) return TRUNCATED;
    seen.add(value);
    try {
      if (Array.isArray(value)) return value.map((item) => copy(item, depth + 1, seen));
      if (value instanceof Map) {
        return new Map(
          Array.from(value, ([k, v]) => [copy(k, depth + 1, seen), copy(v, depth + 1, seen)]),
        );
      }
      if (value instanceof Set) return new Set(Array.from(value, (v) => copy(v, depth + 1, seen)));
      const out: Record<string, unknown> = isPlainObject(value) ? {} : Object.create(null);
      for (const [key, inner] of Object.entries(value)) {
        out[text(key)] = copy(inner, depth + 1, seen);
      }
      return out;
    } finally {
      seen.delete(value);
    }
  }

  function rebuild(error: Error, depth: number, seen: WeakSet<object>): Error {
    if (seen.has(error)) return new Error(CIRCULAR);
    if (depth > MAX_DEPTH) return new Error(TRUNCATED);
    seen.add(error);
    try {
      const cause = error.cause === undefined ? {} : { cause: copy(error.cause, depth + 1, seen) };
      let out: Error;
      const errorClass = sourceErrorClass(error);
      const data = toSourceErrorData(error);
      if (errorClass !== null && data !== null) {
        out = new SourceError(errorClass, text(data.message), {
          ...(data.sourceMessage === undefined ? {} : { sourceMessage: text(data.sourceMessage) }),
          // La ayuda puede nombrar un dato de la conexión (la base): pasa por el mismo filtro.
          ...(data.help === undefined
            ? {}
            : {
                help: {
                  text: data.help.text,
                  ...(data.help.code === undefined ? {} : { code: text(data.help.code) }),
                },
              }),
          ...cause,
        });
      } else if (isAppError(error)) {
        const details = copy(error.details, depth + 1, seen);
        out = new AppError(error.code, text(error.message), {
          ...(isRecord(details) ? { details } : {}),
          ...cause,
        });
      } else {
        out = new Error(text(error.message), cause);
        out.name = text(error.name);
        // El código de un error de red o de un cliente dice qué pasó y no trae valores.
        const code: unknown = "code" in error ? error.code : undefined;
        if (typeof code === "string" || typeof code === "number") {
          Object.defineProperty(out, "code", {
            value: typeof code === "string" ? text(code) : code,
            enumerable: true,
          });
        }
      }
      if (typeof error.stack === "string") out.stack = text(error.stack);
      return out;
    } finally {
      seen.delete(error);
    }
  }

  return Object.freeze({
    empty,
    text,
    finds,
    value: (value: unknown) => (empty ? value : copy(value, 0, new WeakSet())),
    error: (error: unknown) => (empty ? error : copy(error, 0, new WeakSet())),
  });
}

/** Los valores de los campos secretos de una conexión, según su manifiesto. */
export function secretValuesOf(connector: AnyConnector, config: FieldValues): string[] {
  const values: string[] = [];
  for (const key of secretKeysOf(connector.manifest.config.fields)) {
    const value = Object.hasOwn(config, key) ? config[key] : undefined;
    if (typeof value === "string" && value !== "") values.push(value);
  }
  return values;
}

/**
 * El diagnóstico de una prueba sin los secretos de la conexión. Se copia entero, no campo por
 * campo: así tampoco pasa lo que un conector descuidado le haya sumado al informe o a un paso.
 */
export function redactTestReport(report: TestReport, redactor: SecretRedactor): TestReport {
  if (redactor.empty) return report;
  // La copia de un dato llano tiene su misma forma: solo cambian los textos con un secreto.
  return redactor.value(report) as TestReport;
}

/** Un registro que quita los secretos antes de escribir. */
export function redactingLog(log: ConnectorLog, redactor: SecretRedactor): ConnectorLog {
  if (redactor.empty) return log;
  const fieldsOf = (fields: Record<string, unknown> | undefined) => {
    if (fields === undefined) return undefined;
    const clean = redactor.value(fields);
    return isRecord(clean) ? clean : {};
  };
  return {
    debug: (msg, fields) => log.debug(redactor.text(msg), fieldsOf(fields)),
    info: (msg, fields) => log.info(redactor.text(msg), fieldsOf(fields)),
    warn: (msg, fields) => log.warn(redactor.text(msg), fieldsOf(fields)),
    error: (msg, fields) => log.error(redactor.text(msg), fieldsOf(fields)),
  };
}

async function guarded<T>(redactor: SecretRedactor, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw redactor.error(error);
  }
}

function guardCursor(cursor: ResultCursor, redactor: SecretRedactor): ResultCursor {
  return {
    columns: cursor.columns,
    next: () => guarded(redactor, () => cursor.next()),
    stats: () => {
      try {
        return cursor.stats();
      } catch (error) {
        throw redactor.error(error);
      }
    },
    close: () => guarded(redactor, () => cursor.close()),
  };
}

/**
 * El comprobante de un trabajo se guarda entre llamados, legible. El contrato dice que no lleva
 * secretos; si trae uno, es una falla del conector y no se deja pasar.
 */
function checkTicket(ticket: JobTicket, redactor: SecretRedactor): JobTicket {
  // Se mira el comprobante escrito entero y además cada texto suyo por separado: escrito
  // entero, un secreto con comillas queda con otra forma.
  const written = JSON.stringify(ticket) ?? "";
  if (redactor.finds(written) || JSON.stringify(redactor.value(ticket)) !== written) {
    throw new AppError("internal", "The connector put a connection secret in a job ticket", {
      details: { reason: "secret_in_ticket" },
    });
  }
  return ticket;
}

type MutableSession = { -readonly [K in keyof ConnectorSession]: ConnectorSession[K] };

function guardSession(session: ConnectorSession, redactor: SecretRedactor): ConnectorSession {
  const out: MutableSession = { close: () => guarded(redactor, () => session.close()) };
  const { introspect, estimate, execute, read, start, check, collect, stop } = session;
  if (introspect) {
    out.introspect = (request, call) =>
      guarded(redactor, () => introspect.call(session, request, call));
  }
  if (estimate) {
    out.estimate = (request, call) =>
      guarded(redactor, () => estimate.call(session, request, call));
  }
  if (execute) {
    out.execute = async (request, call) =>
      guardCursor(await guarded(redactor, () => execute.call(session, request, call)), redactor);
  }
  if (read) {
    out.read = async (request, call) =>
      guardCursor(await guarded(redactor, () => read.call(session, request, call)), redactor);
  }
  if (start) {
    out.start = async (request, call) =>
      checkTicket(await guarded(redactor, () => start.call(session, request, call)), redactor);
  }
  if (check) {
    out.check = (ticket, call) => guarded(redactor, () => check.call(session, ticket, call));
  }
  if (collect) {
    out.collect = async (ticket, request, call) =>
      guardCursor(
        await guarded(redactor, () => collect.call(session, ticket, request, call)),
        redactor,
      );
  }
  if (stop) {
    out.stop = (ticket, call) => guarded(redactor, () => stop.call(session, ticket, call));
  }
  return out;
}

function guardedContext(context: ConnectorContext, redactor: SecretRedactor): ConnectorContext {
  return {
    signal: context.signal,
    network: context.network,
    log: redactingLog(context.log, redactor),
  };
}

/**
 * El conector, envuelto para que ningún secreto de la conexión salga de él: cada llamado toma
 * los secretos de los datos que recibe y los quita de sus errores, de lo que escribe en el
 * registro, del diagnóstico de la prueba y de los errores de la sesión y de sus resultados.
 * Además rechaza un comprobante de trabajo que traiga un secreto.
 *
 * Quien llama a un conector con datos guardados lo hace siempre a través de esto, y le pasa en
 * `known` los secretos guardados que abrió: si una conversión de lo guardado movió uno a un
 * campo que hoy es legible, el manifiesto ya no lo marca, y sin esto saldría.
 */
export function guardConnector(
  connector: AnyConnector,
  known: Iterable<string> = [],
): AnyConnector {
  const always = [...known];
  const redactorFor = (config: FieldValues) =>
    secretRedactor([...secretValuesOf(connector, config), ...always]);
  return Object.freeze({
    manifest: connector.manifest,
    upgrades: connector.upgrades,
    ...(connector.literal === undefined ? {} : { literal: connector.literal }),
    async test(config: FieldValues, context: ConnectorContext): Promise<TestReport> {
      const redactor = redactorFor(config);
      const report = await guarded(redactor, () =>
        connector.test(config, guardedContext(context, redactor)),
      );
      return redactTestReport(report, redactor);
    },
    async open(config: FieldValues, context: ConnectorContext): Promise<ConnectorSession> {
      const redactor = redactorFor(config);
      const session = await guarded(redactor, () =>
        connector.open(config, guardedContext(context, redactor)),
      );
      return redactor.empty ? session : guardSession(session, redactor);
    },
  });
}
