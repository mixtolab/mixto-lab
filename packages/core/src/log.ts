/**
 * Registro en JSON, una línea por evento, con identificador por petición. Se lee igual en la
 * salida de un contenedor que en el panel de cualquier plataforma.
 *
 * Escribir en el registro nunca lanza un error ni deja pasar un secreto conocido: lo que no se
 * puede escribir se reemplaza por una marca.
 */
import { uuidv7 } from "./ids";

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export type LogFields = Record<string, unknown>;
export type LogSink = (line: string) => void;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  child(bindings: LogFields): Logger;
}

/** Nombres de campo que sugieren un secreto. Ante la duda se oculta de más, no de menos. */
const SECRET_KEY =
  /pass(word|phrase)?|pwd|secret|token|authorization|cookie|credential|bearer|jwt|signature|(api|master|private|encryption|signing|access)[-_]?key/i;

/**
 * Con qué empieza toda llave de un agente (ADR 0259). Vive aquí para que el registro la tape por su
 * forma, sin un nombre delante: en un texto suelto, en el mensaje de un error o en cualquier campo.
 */
export const AGENT_KEY_PREFIX = "mixto_key_";
/** También una cortada a la mitad: con el comienzo basta para saber que lo que sigue no se muestra. */
const AGENT_KEY = new RegExp(`${AGENT_KEY_PREFIX}[A-Za-z0-9_-]+`, "g");

/**
 * Nombres que, delante de `=` o `:`, anuncian un secreto dentro de un texto cualquiera:
 * `token=...`, `password: ...`, `"api_key": "..."`, `Authorization: Bearer ...`.
 *
 * - Cuenta también un nombre que termina en uno de estos: `access_token`, `refresh_token`,
 *   `client_secret`, `db_password`, `Proxy-Authorization`, `Set-Cookie`.
 * - Da igual mayúsculas o minúsculas, y cada `_` puede ser `-` o faltar: `api_key`, `API-KEY`,
 *   `apiKey` y `apikey` son el mismo nombre.
 * - `word`: el valor sin comillas llega hasta el primer espacio. `line`: hasta el final de la
 *   línea, como el de una cabecera (`Cookie: a=1; b=2`). Con comillas, hasta la que lo cierra.
 *
 * Para sumar un nombre basta agregarlo aquí: la forma de buscarlo no cambia.
 */
const SECRET_TEXT_KEYS: readonly { readonly name: string; readonly value: "word" | "line" }[] = [
  { name: "password", value: "word" },
  { name: "passwd", value: "word" },
  { name: "secret", value: "word" },
  { name: "token", value: "word" },
  { name: "api_key", value: "word" },
  { name: "private_key", value: "word" },
  { name: "secret_key", value: "word" },
  { name: "access_key", value: "word" },
  { name: "encryption_key", value: "word" },
  { name: "signing_key", value: "word" },
  { name: "master_key", value: "word" },
  { name: "passphrase", value: "word" },
  { name: "authorization", value: "line" },
  { name: "cookie", value: "line" },
];

/** Usuario y contraseña dentro de una dirección: esquema://usuario:contraseña@servidor. */
const URL_CREDENTIALS = /(:\/\/[^\s/:@]*):[^\s/]+@/g;
/** In Redis, a lone value before the @ is the password: `redis://password@host`. */
const REDIS_LONE_SECRET = /(rediss?:\/\/)[^\s/:@[]+@/gi;
/** A PEM key block, whole or cut off, also when it follows its name without quotes. */
const PEM_BLOCK =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----(?:\\+[rn])*|$)/g;
/**
 * Un nombre de parámetro, sin su `=`: `?token`, `&api_key`. Se lee la tirada entera desde el
 * primer `?` o `&`: contiene a cada nombre que empieza más adelante en ella (`?a?token`), así que
 * si ninguno de esos es de secreto, tampoco lo es la tirada, y no hace falta volver a leerla.
 */
const URL_PARAM = /[?&][^=&\s]*/g;
/** Nombres de parámetro que sugieren un secreto. */
const URL_SECRET_PARAM = /pass|pwd|secret|token|key|signature|credential/i;
/** Valor de un parámetro: hasta el `&` que sigue, un `#` o un espacio. */
const URL_PARAM_VALUE = /[^&\s#]*/y;

/** Un nombre de la lista con su `_` flexible, escrito para una expresión regular. */
function keyPattern(name: string): string {
  return name
    .split("_")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[-_]?");
}

function keysOf(value: "word" | "line"): string {
  return SECRET_TEXT_KEYS.filter((key) => key.value === value)
    .map((key) => keyPattern(key.name))
    .join("|");
}

/** Espacios en la misma línea, también los que no son el común (U+00A0, tabulación). */
const GAP = "[^\\S\\n\\r\\u2028\\u2029]*";

/**
 * El nombre, lo que lo cierra si va citado (una comilla, con las barras que traiga antes, o un
 * `)` o `]`: `(token)=(...)` es como Postgres nombra un valor repetido) y el separador, con
 * espacios de la misma línea alrededor: `=` o `:`, y también `=>` y `:=`, como escriben un
 * diccionario otros lenguajes. El grupo 1 es un nombre de cabecera; el 2, uno de valor de una
 * palabra.
 */
const SECRET_PAIR = new RegExp(
  `(?:(${keysOf("line")})|(${keysOf("word")}))(?:\\\\*["'\`)\\]])?${GAP}(?:=>|:=|[:=])${GAP}`,
  "gi",
);
/** Un valor sin comillas: hasta el primer espacio, o hasta el final de la línea. */
const WORD_VALUE = /\S*/y;
const LINE_VALUE = /[^\n\r\u2028\u2029]*/y;
/** Lo que, pegado a una comilla, dice que la comilla es parte del valor y no lo cierra. */
const INSIDE_WORD = /[\p{L}\p{N}_]/u;

const REDACTED = "[redacted]";
const CIRCULAR = "[circular]";
const TRUNCATED = "[truncated]";
const UNSERIALIZABLE = "[unserializable]";
const MAX_DEPTH = 6;
const RESERVED = ["time", "level", "msg"] as const;

/**
 * Los topes de una línea que no arma la app sino quien llama a la consola (ADR 0123, "Cambios de la
 * revisión"). El registro de la app y `redact` no los llevan: ahí quien escribe elige sus campos, y
 * la auditoría guarda entero lo que le pasan.
 *
 * - `items`: cuántos elementos de una colección (arreglo, conjunto, mapa u objeto) se escriben.
 * - `text`: cuántos caracteres de un texto que va dentro de un objeto.
 * - `left`: cuántos valores le quedan a la línea entera. Es lo único que cambia mientras se escribe.
 */
interface Limits {
  readonly items: number;
  readonly text: number;
  left: number;
}

/** Los de la consola de Node (`maxArrayLength` y `maxStringLength`), y un tope por línea. */
const CONSOLE_MAX_ITEMS = 100;
const CONSOLE_MAX_TEXT = 10_000;
const CONSOLE_MAX_VALUES = 10_000;

/** Si esa cantidad de barras es la de una comilla citada cero o más veces: 0, 1, 3, 7... */
function isQuoteDepth(slashes: number): boolean {
  return (slashes & (slashes + 1)) === 0;
}

/** Hasta dónde llega un valor que empieza en `start`, según su expresión (fija, con `y`). */
function valueEnd(text: string, start: number, pattern: RegExp): number {
  pattern.lastIndex = start;
  return pattern.exec(text) === null ? start : pattern.lastIndex;
}

/**
 * Dónde está la comilla que cierra un valor citado que empieza en `from`, o el final del texto
 * si no se cierra. Una comilla con barra antes no cierra (`\"`), ni una pegada a una letra, un
 * número u otra comilla igual: es parte del valor (`'it''s'`, `"ab"cd"`).
 */
function closingQuote(text: string, from: number, quote: string): number {
  let at = from;
  while (at < text.length) {
    const char = text.charAt(at);
    if (char === "\\") {
      at += 2;
      continue;
    }
    if (char === quote) {
      const next = text.charAt(at + 1);
      if (next !== quote && !INSIDE_WORD.test(next)) return at;
      at += next === quote ? 2 : 1;
      continue;
    }
    at += 1;
  }
  return text.length;
}

/**
 * Dónde termina un valor citado con comillas escritas con barra (`\"...\"`), como queda un JSON
 * citado dentro de otro texto. `slashes` son las barras de la comilla que lo abre: 1 si el JSON
 * se citó una vez, 3 si se citó dos, 7 si tres. Devuelve dónde empieza la comilla que lo cierra,
 * con sus barras, o el final del texto si no se cierra.
 *
 * Cada vez que un texto se cita, sus barras se doblan y a cada comilla se le suma una. Así, a ese
 * nivel, las barras de antes de una comilla que cierra son `slashes` más un múltiplo de
 * `2 * (slashes + 1)` (las barras con que termina el valor, ya dobladas); una comilla que es
 * parte del valor trae al menos `2 * slashes + 1`. La cuenta no adivina: es como se escribe.
 *
 * Si el valor no está bien escrito y trae una comilla con las barras de la que cierra, vale lo
 * mismo que con las comillas sin barra: pegada a una letra, un número o un `_` es parte del valor.
 */
function closingEscapedQuote(text: string, from: number, quote: string, slashes: number): number {
  const cycle = 2 * (slashes + 1);
  let run = 0;
  for (let at = from; at < text.length; at += 1) {
    const char = text.charAt(at);
    if (char === "\\") {
      run += 1;
      continue;
    }
    const closes = char === quote && run % cycle === slashes;
    if (closes && !INSIDE_WORD.test(text.charAt(at + 1))) return at - slashes;
    run = 0;
  }
  return text.length;
}

/** Los parámetros de una dirección con nombre de secreto: `?token=...`, `&api_key=...`. */
function scrubUrlParams(text: string): string {
  let out = "";
  let from = 0;
  URL_PARAM.lastIndex = 0;
  for (let match = URL_PARAM.exec(text); match !== null; match = URL_PARAM.exec(text)) {
    if (text.charAt(URL_PARAM.lastIndex) !== "=" || !URL_SECRET_PARAM.test(match[0])) continue;
    const start = URL_PARAM.lastIndex + 1;
    const end = valueEnd(text, start, URL_PARAM_VALUE);
    if (end === start) continue;
    out += `${text.slice(from, start)}${REDACTED}`;
    from = end;
    URL_PARAM.lastIndex = end;
  }
  return from === 0 ? text : `${out}${text.slice(from)}`;
}

/** Los pares nombre y valor de `SECRET_TEXT_KEYS`, en cualquier parte del texto. */
function scrubPairs(text: string): string {
  let out = "";
  let from = 0;
  SECRET_PAIR.lastIndex = 0;
  for (let match = SECRET_PAIR.exec(text); match !== null; match = SECRET_PAIR.exec(text)) {
    let start = SECRET_PAIR.lastIndex;
    // Lo que ya tapó la regla de las direcciones no se vuelve a tapar: se comería lo que sigue.
    if (text.startsWith(REDACTED, start)) continue;
    // Las barras de antes de la comilla que abre: ninguna, o las de un JSON citado una vez o
    // más (1, 3, 7...). Con otra cuenta no es una comilla que abre, y el valor va sin comillas.
    let slashes = 0;
    while (text.charAt(start + slashes) === "\\") slashes += 1;
    const quote = text.charAt(start + slashes);
    const quoted = (quote === '"' || quote === "'" || quote === "`") && isQuoteDepth(slashes);
    let end: number;
    if (quoted) {
      start += slashes + 1;
      end =
        slashes === 0
          ? closingQuote(text, start, quote)
          : closingEscapedQuote(text, start, quote, slashes);
    } else {
      end = valueEnd(text, start, match[1] === undefined ? WORD_VALUE : LINE_VALUE);
    }
    if (end === start) continue;
    out += `${text.slice(from, start)}${REDACTED}`;
    from = end;
    SECRET_PAIR.lastIndex = end;
  }
  return from === 0 ? text : `${out}${text.slice(from)}`;
}

/**
 * Oculta las credenciales que viajan dentro de un texto: la contraseña de una dirección
 * (`esquema://usuario:contraseña@`), los parámetros de una dirección con nombre de secreto
 * (`?token=`), y los pares nombre y valor de `SECRET_TEXT_KEYS`, en una cabecera
 * (`Authorization: Bearer ...`), escritos como `clave=valor` o `clave: valor`, o dentro de un
 * JSON. Una llave de agente se tapa por su forma, esté donde esté. Cada regla lee cada tramo del texto a lo más dos veces, también cuando empieza a
 * reconocer algo y no termina: el costo crece con el largo del texto, no con su cuadrado.
 */
export function scrub(text: string): string {
  const known = text
    .replace(AGENT_KEY, REDACTED)
    .replace(PEM_BLOCK, REDACTED)
    .replace(URL_CREDENTIALS, `$1:${REDACTED}@`)
    .replace(REDIS_LONE_SECRET, `$1${REDACTED}@`);
  return scrubPairs(scrubUrlParams(known));
}

/** El tamaño de un binario (un `Buffer`, un arreglo con tipo, un `ArrayBuffer`), o nulo si no es uno. */
function binarySize(value: object): number | null {
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer) {
    return value.byteLength;
  }
  return null;
}

/** Los primeros `limits.items` elementos de algo que se recorre, y si quedaron más. */
function firstItems<T>(
  items: Iterable<T>,
  limits: Limits | undefined,
): { kept: T[]; cut: boolean } {
  if (limits === undefined) return { kept: Array.from(items), cut: false };
  const kept: T[] = [];
  for (const item of items) {
    if (kept.length >= limits.items) return { kept, cut: true };
    kept.push(item);
  }
  return { kept, cut: false };
}

function clean(value: unknown, depth: number, seen: WeakSet<object>, limits?: Limits): unknown {
  if (limits !== undefined) {
    if (limits.left <= 0) return TRUNCATED;
    limits.left -= 1;
  }
  if (typeof value === "string") {
    // Primero se tapa y después se corta: cortar antes podría partir un secreto y dejar su
    // principio sin la forma por la que se lo reconoce. El texto suelto de una llamada a la consola
    // (`text`, a un nivel de la línea) sale entero, como en Node; el de adentro de un objeto no.
    const text = scrub(value);
    return limits !== undefined && depth > 1 && text.length > limits.text
      ? `${text.slice(0, limits.text)}${TRUNCATED}`
      : text;
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol") return undefined;
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (seen.has(value)) return CIRCULAR;
  if (depth > MAX_DEPTH) return TRUNCATED;
  seen.add(value);
  try {
    if (value instanceof Error) return cleanError(value, depth, seen, limits);
    if (limits !== undefined) {
      // Un binario no se escribe byte por byte: no dice nada a quien lee el registro, puede pesar
      // cientos de megas y sus bytes no pasan por `scrub`.
      const bytes = binarySize(value);
      if (bytes !== null) return `[binary ${bytes} bytes]`;
    }
    if (Array.isArray(value)) {
      const { kept, cut } = firstItems(value, limits);
      const out = kept.map((v) => clean(v, depth + 1, seen, limits));
      if (cut) out.push(TRUNCATED);
      return out;
    }
    if (value instanceof Map) {
      const { kept, cut } = firstItems(value, limits);
      const entries = kept.map(([k, v]): [string, unknown] => [String(k), v]);
      return cleanEntries(entries, depth, seen, limits, cut);
    }
    if (value instanceof Set) {
      const { kept, cut } = firstItems(value, limits);
      const out = kept.map((v) => clean(v, depth + 1, seen, limits));
      if (cut) out.push(TRUNCATED);
      return out;
    }
    if ("toJSON" in value && typeof value.toJSON === "function") {
      return clean(value.toJSON(), depth + 1, seen, limits);
    }
    if (limits === undefined) return cleanEntries(Object.entries(value), depth, seen);
    // Con topes se leen solo las propiedades que se van a escribir.
    const { kept, cut } = firstItems(Object.keys(value), limits);
    const entries = kept.map((key): [string, unknown] => [key, Reflect.get(value, key)]);
    return cleanEntries(entries, depth, seen, limits, cut);
  } catch {
    return UNSERIALIZABLE;
  } finally {
    seen.delete(value);
  }
}

function cleanEntries(
  entries: [string, unknown][],
  depth: number,
  seen: WeakSet<object>,
  limits?: Limits,
  cut = false,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, inner] of entries) {
    out[key] = SECRET_KEY.test(key) ? REDACTED : clean(inner, depth + 1, seen, limits);
  }
  // Lo que se cortó queda dicho en la línea, con el nombre de la marca.
  if (cut) out[TRUNCATED] = true;
  return out;
}

/**
 * Un error de consulta a la base trae en su mensaje los valores que se enviaron (correos, hashes
 * de contraseña o de enlaces). Al registro va la consulta, que dice qué falló, y nunca los valores.
 */
function queryOf(error: Error): string | null {
  return "params" in error && "query" in error && typeof error.query === "string"
    ? error.query
    : null;
}

/**
 * Las clases de error de Postgres (los dos primeros caracteres del código SQLSTATE) cuyo mensaje no
 * repite ningún valor recibido: nombra objetos (una restricción, una tabla, una columna), un tipo o
 * un estado, y el valor, si lo hay, va en `detail`, que no se escribe. Es una lista cerrada: el
 * mensaje de una clase que no está aquí no se escribe, aunque se pierda diagnóstico (ADR 0123).
 * Cada clase se comprobó con errores de verdad y tiene su caso en `log.test.ts`.
 *
 * Fuera a propósito, porque su mensaje sí puede repetir un valor recibido:
 * - 22, excepción de datos: `invalid input syntax for type uuid: "<valor>"`,
 *   `value "<valor>" is out of range for type integer`.
 * - 42, sintaxis y acceso: `syntax error in tsquery: "<valor>"`, y un `$1::regclass` o un
 *   `set_config($1, …)` repiten el nombre recibido (`relation "<valor>" does not exist`,
 *   `unrecognized configuration parameter "<valor>"`).
 * - P0, los `RAISE` de PL/pgSQL: el texto lo escribe quien escribe la función, la nuestra o la de
 *   la base de una conexión.
 * - 53, recursos ("out of memory", "sorry, too many clients already"): no se pudo provocar uno de
 *   verdad en las pruebas, así que no se comprobó. Lo mismo vale para cualquier otra clase.
 */
const PG_CLASSES_WITHOUT_VALUES: ReadonlySet<string> = new Set([
  // Conexión y protocolo: "bind message supplies 1 parameters, but prepared statement \"\"
  // requires 2", "invalid frontend message type".
  "08",
  // Integridad: "duplicate key value violates unique constraint \"x\"", "null value in column
  // \"c\" of relation \"t\"…", "…violates foreign key constraint \"x\"", "…check constraint \"x\"".
  // La fila o la llave repetida van en `detail`.
  "23",
  // Estado de la transacción: "current transaction is aborted…", "cannot execute INSERT in a
  // read-only transaction".
  "25",
  // Vuelta atrás: "could not serialize access due to concurrent update", "deadlock detected" (los
  // procesos y las transacciones van en `detail`).
  "40",
  // Objeto no disponible: "could not obtain lock on row in relation \"t\"", "canceling statement
  // due to lock timeout".
  "55",
  // Intervención: "canceling statement due to statement timeout", "terminating connection due to
  // administrator command".
  "57",
]);

/**
 * La rutina del servidor que lanza el `RAISE` de una función PL/pgSQL (campo `routine` del error).
 * Un `RAISE ... USING ERRCODE` puede llevar cualquier código, también uno de la lista, y su texto
 * lo escribe quien escribe la función: el de la migración 0004 repite el identificador del espacio
 * con la clase 23. Su mensaje no se escribe, sea cual sea su clase.
 */
const PG_RAISE_ROUTINE = "exec_stmt_raise";

/** Los nombres que trae un error de Postgres: dicen qué objeto falló, nunca un valor recibido. */
const PG_NAME_FIELDS = ["routine", "schema", "table", "column", "dataType", "constraint"] as const;

/**
 * El código SQLSTATE de un error que mandó el servidor de Postgres, o nulo si no es uno. Se
 * reconoce por su forma (el conductor los entrega con `severity` y un código de cinco dígitos o
 * mayúsculas), no por su clase: el nombre de la clase puede venir acortado en la app construida.
 * Sin `severity`, un código de cinco letras es de otro lado (`EPIPE`, `EPERM`, de Node).
 */
function sqlStateOf(error: Error): string | null {
  const severity: unknown = "severity" in error ? error.severity : undefined;
  const code: unknown = "code" in error ? error.code : undefined;
  return typeof severity === "string" && typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)
    ? code
    : null;
}

/**
 * El identificador con que Next marca un error que mostró como 500: sirve para encontrar su línea.
 * Solo si son dígitos: el de una redirección, por ejemplo, lleva la dirección.
 */
function digestOf(error: Error): string | null {
  const digest: unknown = "digest" in error ? error.digest : undefined;
  return typeof digest === "string" && /^[0-9]{1,20}$/.test(digest) ? digest : null;
}

/** Una traza sin encabezado: solo pasos, cada uno en su línea. */
const STACK_STEPS = /^(?:\n {4}at [^\n]*)+$/;

/**
 * Los pasos de la traza de un error (`\n    at ...`), sin su encabezado. El encabezado repite el
 * mensaje con que se creó el error, y ese mensaje puede traer saltos de línea y hasta un texto con
 * forma de paso (un valor recibido que diga `\n    at ...`): por eso no se busca dónde empieza el
 * primer paso, sino dónde termina el mensaje, que se conoce entero. Si el mensaje no está en la
 * primera línea de la traza, o lo que le sigue no son solo pasos, no se escribe ningún paso: se
 * pierde dónde pasó, nunca sale un trozo del mensaje.
 */
function stackSteps(error: Error): string {
  const stack = error.stack;
  const message: unknown = error.message;
  if (typeof stack !== "string" || typeof message !== "string") return "";
  const firstBreak = stack.indexOf("\n");
  const headEnd = firstBreak < 0 ? stack.length : firstBreak;
  if (message === "") {
    const steps = stack.slice(headEnd);
    return STACK_STEPS.test(steps) ? steps : "";
  }
  // El mensaje empieza en la primera línea, detrás del nombre. Si el nombre trae un trozo igual al
  // mensaje entero (`Error: Err`), vale la aparición a la que solo le siguen pasos.
  for (
    let at = stack.indexOf(message);
    at >= 0 && at <= headEnd;
    at = stack.indexOf(message, at + 1)
  ) {
    const steps = stack.slice(at + message.length);
    if (steps === "" || STACK_STEPS.test(steps)) return steps;
  }
  return "";
}

/** Un error se escribe con su código, sus detalles y su causa: quien opera necesita la causa. */
function cleanError(
  error: Error,
  depth: number,
  seen: WeakSet<object>,
  limits?: Limits,
): Record<string, unknown> {
  const query = queryOf(error);
  const sqlState = sqlStateOf(error);
  // Un error de Postgres no escribe su mensaje si es de una clase que puede repetir lo recibido, o
  // si es el `RAISE` de una función, que escribe lo que quiere con el código que quiere.
  const withheld =
    sqlState !== null &&
    (!PG_CLASSES_WITHOUT_VALUES.has(sqlState.slice(0, 2)) ||
      ("routine" in error && error.routine === PG_RAISE_ROUTINE));
  const message = withheld
    ? REDACTED
    : scrub(query === null ? error.message : `Failed query: ${query}`);
  const out: Record<string, unknown> = { name: error.name, message };
  if (typeof error.stack === "string") {
    // La traza repite el mensaje original en su encabezado: se conservan solo los pasos.
    const rebuilt = query !== null || withheld;
    out.stack = scrub(rebuilt ? `${error.name}: ${message}${stackSteps(error)}` : error.stack);
  }
  const code: unknown = "code" in error ? error.code : undefined;
  const details: unknown = "details" in error ? error.details : undefined;
  if (typeof code === "string" || typeof code === "number") out.code = code;
  if (sqlState !== null) {
    for (const field of PG_NAME_FIELDS) {
      const name: unknown = field in error ? Reflect.get(error, field) : undefined;
      if (typeof name === "string") out[field] = scrub(name);
    }
  }
  const digest = digestOf(error);
  if (digest !== null) out.digest = digest;
  if (details !== undefined) out.details = clean(details, depth + 1, seen, limits);
  if (error.cause !== undefined) out.cause = clean(error.cause, depth + 1, seen, limits);
  return out;
}

/**
 * Deja un valor listo para el registro: oculta los campos cuyo nombre sugiere un secreto y, en
 * cada texto, las credenciales que reconoce `scrub`, a cualquier profundidad. Corta las
 * referencias circulares y lo que está demasiado anidado, en vez de dejarlo pasar sin revisar.
 */
export function redact(value: unknown): unknown {
  return clean(value, 0, new WeakSet());
}

const defaultSink: LogSink = (line) => {
  if (typeof process !== "undefined" && typeof process.stdout?.write === "function") {
    process.stdout.write(`${line}\n`);
  } else {
    console.log(line);
  }
};

interface LoggerOptions {
  level?: LogLevel;
  bindings?: LogFields;
  sink?: LogSink;
  now?: () => Date;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  return buildLogger(options, false);
}

/** El registro. Con `limited`, cada línea lleva los topes de la consola (ver `Limits`). */
function buildLogger(options: LoggerOptions, limited: boolean): Logger {
  const threshold = LOG_LEVELS.indexOf(options.level ?? "info");
  const sink = options.sink ?? defaultSink;
  const now = options.now ?? (() => new Date());
  const bindings = options.bindings ?? {};

  const write = (level: LogLevel, msg: string, fields: LogFields = {}) => {
    if (LOG_LEVELS.indexOf(level) < threshold) return;
    const head = { time: now().toISOString(), level, msg: scrub(msg) };
    let line: string;
    try {
      const limits: Limits | undefined = limited
        ? { items: CONSOLE_MAX_ITEMS, text: CONSOLE_MAX_TEXT, left: CONSOLE_MAX_VALUES }
        : undefined;
      const all = Object.entries({ ...bindings, ...fields });
      const entry = cleanEntries(all, 0, new WeakSet(), limits);
      // Un campo no puede pisar la hora, el nivel ni el mensaje: se guarda con otro nombre.
      for (const key of RESERVED) {
        if (key in entry) {
          entry[`_${key}`] = entry[key];
          delete entry[key];
        }
      }
      line = JSON.stringify({ ...head, ...entry });
    } catch {
      line = JSON.stringify({ ...head, logError: UNSERIALIZABLE });
    }
    sink(line);
  };

  return {
    debug: (msg, fields) => write("debug", msg, fields),
    info: (msg, fields) => write("info", msg, fields),
    warn: (msg, fields) => write("warn", msg, fields),
    error: (msg, fields) => write("error", msg, fields),
    child: (more) => buildLogger({ ...options, bindings: { ...bindings, ...more } }, limited),
  };
}

export function newRequestId(): string {
  return uuidv7();
}

// ── La consola del proceso (ADR 0123) ─────────────────────────────────────────────────

/**
 * Los métodos de la consola que imprimen valores: el nivel de su línea y la salida a la que van,
 * la estándar (`out`) o la de error (`err`), como en Node.
 *
 * Los demás quedan como están. `count`, `timeLog` y `timeEnd` escriben con `this.log`, que es el
 * de aquí: lo suyo sale tapado igual. `time`, `countReset`, `groupEnd`, `clear`, `profile` y
 * `timeStamp` no imprimen ningún valor. `dir` y `dirxml` escriben sin pasar por `log`, y `table`,
 * `trace` y `assert` convierten sus valores a texto antes: por eso se cambian ellos mismos.
 */
const CONSOLE_METHODS = {
  debug: { level: "debug", stream: "out" },
  info: { level: "info", stream: "out" },
  log: { level: "info", stream: "out" },
  dir: { level: "info", stream: "out" },
  dirxml: { level: "info", stream: "out" },
  table: { level: "info", stream: "out" },
  group: { level: "info", stream: "out" },
  groupCollapsed: { level: "info", stream: "out" },
  warn: { level: "warn", stream: "err" },
  trace: { level: "warn", stream: "err" },
  error: { level: "error", stream: "err" },
  assert: { level: "error", stream: "err" },
} as const satisfies Record<string, { level: LogLevel; stream: "out" | "err" }>;

type ConsoleMethod = keyof typeof CONSOLE_METHODS;

const CONSOLE_METHOD_NAMES = Object.keys(CONSOLE_METHODS) as ConsoleMethod[];

/**
 * Dónde queda la marca de que una consola ya se cambió. Va en la consola misma, con una llave de
 * `Symbol.for`: la app carga este módulo más de una vez en el mismo proceso (ver `AppError`), y
 * cada copia tiene que ver que otra ya la cambió.
 */
const CONSOLE_KEY = Symbol.for("mixto.log.console");

/** Las marcas de formato de la consola (`%s`, `%d`, …), las mismas de `util.format`. */
const CONSOLE_FORMAT = /%[sdifjoOc%]/g;

function isPrimitive(value: unknown): boolean {
  return value === null || (typeof value !== "object" && typeof value !== "function");
}

/**
 * Los argumentos de una llamada a la consola como campos del registro: `text` junta lo que es
 * texto o número, con las marcas de formato aplicadas, y `args` guarda los objetos y los errores
 * tal cual, para que el registro los tape por su forma (un error de consulta, sin sus valores). Un
 * objeto nunca se convierte a texto aquí: su texto podría traer lo que su forma deja ver.
 */
function consoleFields(args: readonly unknown[]): LogFields {
  const text: string[] = [];
  const values: unknown[] = [];
  let next = 0;
  const first = args[0];
  if (typeof first === "string") {
    next = 1;
    text.push(
      first.replace(CONSOLE_FORMAT, (mark) => {
        if (mark === "%%") return "%";
        if (next >= args.length) return mark;
        const value = args[next];
        next += 1;
        if (mark === "%c") return "";
        if (isPrimitive(value)) return String(value);
        values.push(value);
        return mark;
      }),
    );
  }
  for (const value of args.slice(next)) {
    if (isPrimitive(value)) text.push(String(value));
    else values.push(value);
  }
  const fields: LogFields = {};
  if (text.length > 0) fields.text = text.join(" ");
  if (values.length > 0) fields.args = values;
  return fields;
}

/** Los pasos de una traza, sin su primera línea. */
function framesOf(stack: string | undefined): string {
  if (stack === undefined) return "";
  const first = stack.indexOf("\n");
  return first >= 0 ? stack.slice(first + 1) : "";
}

/**
 * Hace que todo lo que se imprima por la consola de este proceso salga como una línea del
 * registro, con cada valor tapado como lo tapa `redact` (ADR 0123). Devuelve con qué deshacerlo.
 *
 * Por qué: un error que nadie atrapa en una página, una ruta o una acción lo imprime Next, no la
 * app, con `console.error` y el error tal cual. Node lo muestra entero, y el error de una consulta
 * trae en su mensaje y en `params` los valores que se mandaron, entre ellos el token de la cookie
 * de sesión. Next no deja cambiar cómo imprime ni callarlo (`onRequestError` llega después
 * de imprimir), así que se cambia por donde imprime: la consola.
 *
 * - Cada método de `CONSOLE_METHODS` arma una sola línea JSON (`msg: "console.<método>"`) y se la
 *   entrega al método que había antes (el `log` para la salida estándar, el `error` para la de
 *   error), sin escribir por su cuenta: lo que otro puso antes en la consola sigue andando.
 * - `assert` escribe solo si su primer argumento es falso; `trace` lleva los pasos de su traza;
 *   `group` escribe su título y no corre la sangría, así ninguna línea empieza con espacios.
 * - El registro propio de la app escribe directo a la salida (`process.stdout.write`): sus líneas
 *   no pasan por aquí ni se vuelven a envolver.
 * - Cada línea tiene topes, como los tiene la consola de Node: un binario sale con su tamaño y no
 *   byte por byte, una colección se corta en 100 elementos, un texto dentro de un objeto en 10 000
 *   caracteres, y la línea entera en 10 000 valores. Lo cortado queda marcado con `[truncated]`.
 *   Sin ellos, un `console.log` de un arreglo de bytes grande dejaba al proceso sin memoria. El
 *   texto suelto de la llamada sale entero.
 * - Llamarla de nuevo sobre la misma consola no la cambia otra vez. Importar este módulo no cambia
 *   nada: hay que llamarla. La app la llama en `register()`, antes de atender (`instrumentation.ts`).
 *
 * Supone que todo lo que se imprime pasa por los métodos de la consola y que nadie guardó uno de
 * ellos antes de llamarla. Si no, eso se imprime como antes; no se pierde ni se cambia nada más.
 */
export function routeConsoleThroughLog(target: Console = console): () => void {
  const installed: unknown = Reflect.get(target, CONSOLE_KEY);
  if (typeof installed === "function") return () => Reflect.apply(installed, undefined, []);

  const previous = new Map<ConsoleMethod, PropertyDescriptor>();
  for (const name of CONSOLE_METHOD_NAMES) {
    const descriptor = Object.getOwnPropertyDescriptor(target, name);
    if (descriptor && typeof descriptor.value === "function") previous.set(name, descriptor);
  }
  const writerOf = (method: "log" | "error"): LogSink => {
    // El de la consola misma; si no es suyo sino heredado, el heredado, que no se cambia.
    const original: unknown = previous.get(method)?.value ?? Reflect.get(target, method);
    return (line) => {
      if (typeof original === "function") Reflect.apply(original, target, [line]);
    };
  };
  // Con topes: lo que llega por la consola lo eligió otro, y puede ser enorme.
  const loggers = {
    out: buildLogger({ level: "debug", sink: writerOf("log") }, true),
    err: buildLogger({ level: "debug", sink: writerOf("error") }, true),
  };
  const write = (name: ConsoleMethod, fields: LogFields): void => {
    const { level, stream } = CONSOLE_METHODS[name];
    loggers[stream][level](`console.${name}`, fields);
  };

  const replacements: Record<ConsoleMethod, (...args: unknown[]) => void> = {
    debug: (...args) => write("debug", consoleFields(args)),
    info: (...args) => write("info", consoleFields(args)),
    log: (...args) => write("log", consoleFields(args)),
    dirxml: (...args) => write("dirxml", consoleFields(args)),
    warn: (...args) => write("warn", consoleFields(args)),
    error: (...args) => write("error", consoleFields(args)),
    // `dir` y `table` reciben opciones después del valor; lo que se imprime es el valor.
    dir: (...args) => write("dir", consoleFields(args.slice(0, 1))),
    table: (...args) => write("table", consoleFields(args.slice(0, 1))),
    group: (...args) => {
      if (args.length > 0) write("group", consoleFields(args));
    },
    groupCollapsed: (...args) => {
      if (args.length > 0) write("groupCollapsed", consoleFields(args));
    },
    trace: function trace(...args) {
      const holder: { stack?: string } = {};
      Error.captureStackTrace(holder, trace);
      write("trace", { ...consoleFields(args), stack: framesOf(holder.stack) });
    },
    assert: (...args) => {
      const [condition, ...data] = args;
      if (condition) return;
      const [first, ...rest] = data;
      write(
        "assert",
        consoleFields(
          typeof first === "string"
            ? [`Assertion failed: ${first}`, ...rest]
            : ["Assertion failed", ...data],
        ),
      );
    },
  };

  const changed: ConsoleMethod[] = [];
  for (const [name, descriptor] of previous) {
    // Lo que no se puede reemplazar se deja: la consola sigue andando, aunque eso no se tape.
    if (!descriptor.writable && !descriptor.configurable) continue;
    Object.defineProperty(target, name, {
      value: replacements[name],
      writable: true,
      configurable: true,
      enumerable: descriptor.enumerable ?? true,
    });
    changed.push(name);
  }
  const restore = (): void => {
    if (Reflect.get(target, CONSOLE_KEY) !== restore) return;
    for (const name of changed) {
      const descriptor = previous.get(name);
      if (descriptor) Object.defineProperty(target, name, descriptor);
    }
    Reflect.deleteProperty(target, CONSOLE_KEY);
  };
  Object.defineProperty(target, CONSOLE_KEY, { value: restore, configurable: true });
  return restore;
}
