/**
 * JSON logging, one line per event, with an identifier per request. It reads the same in a
 * container's output as in any platform's panel.
 *
 * Writing to the log never throws an error or lets a known secret through: what cannot be written
 * is replaced by a mark.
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

/** Field names that suggest a secret. When in doubt, hide too much, not too little. */
const SECRET_KEY =
  /pass(word|phrase)?|pwd|secret|token|authorization|cookie|credential|bearer|jwt|signature|(api|master|private|encryption|signing|access)[-_]?key/i;

/**
 * What every agent key starts with (ADR 0259). It lives here so that the log masks it by its form,
 * without a name in front: in a loose text, in an error message or in any field.
 */
export const AGENT_KEY_PREFIX = "mixto_key_";
/** Also one cut in half: the start is enough to know that what follows is not shown. */
const AGENT_KEY = new RegExp(`${AGENT_KEY_PREFIX}[A-Za-z0-9_-]+`, "g");

/**
 * Names that, in front of `=` or `:`, announce a secret inside any text: `token=...`,
 * `password: ...`, `"api_key": "..."`, `Authorization: Bearer ...`.
 *
 * - A name that ends in one of these also counts: `access_token`, `refresh_token`, `client_secret`,
 *   `db_password`, `Proxy-Authorization`, `Set-Cookie`.
 * - Case does not matter, and each `_` can be `-` or be missing: `api_key`, `API-KEY`, `apiKey` and
 *   `apikey` are the same name.
 * - `word`: the value without quotes goes up to the first space. `line`: to the end of the line,
 *   like that of a header (`Cookie: a=1; b=2`). With quotes, up to the one that closes it.
 *
 * To add a name it is enough to add it here: the way of searching for it does not change.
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

/** User and password inside an address: scheme://user:password@server. */
const URL_CREDENTIALS = /(:\/\/[^\s/:@]*):[^\s/]+@/g;
/** In Redis, a lone value before the @ is the password: `redis://password@host`. */
const REDIS_LONE_SECRET = /(rediss?:\/\/)[^\s/:@[]+@/gi;
/** A PEM key block, whole or cut off, also when it follows its name without quotes. */
const PEM_BLOCK =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----(?:\\+[rn])*|$)/g;
/**
 * A parameter name, without its `=`: `?token`, `&api_key`. The whole run is read from the first `?`
 * or `&`: it contains every name that starts further along in it (`?a?token`), so if none of those
 * is a secret one, neither is the run, and there is no need to read it again.
 */
const URL_PARAM = /[?&][^=&\s]*/g;
/** Parameter names that suggest a secret. */
const URL_SECRET_PARAM = /pass|pwd|secret|token|key|signature|credential/i;
/** Value of a parameter: up to the next `&`, a `#` or a space. */
const URL_PARAM_VALUE = /[^&\s#]*/y;

/** A name from the list with its flexible `_`, written for a regular expression. */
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

/** Spaces on the same line, also those that are not the common one (U+00A0, tab). */
const GAP = "[^\\S\\n\\r\\u2028\\u2029]*";

/**
 * The name, what closes it if it is quoted (a quote, with whatever backslashes it has before it, or
 * a `)` or `]`: `(token)=(...)` is how Postgres names a repeated value) and the separator, with
 * spaces of the same line around: `=` or `:`, and also `=>` and `:=`, as other languages write a
 * dictionary. Group 1 is a header name; 2, one of a single-word value.
 */
const SECRET_PAIR = new RegExp(
  `(?:(${keysOf("line")})|(${keysOf("word")}))(?:\\\\*["'\`)\\]])?${GAP}(?:=>|:=|[:=])${GAP}`,
  "gi",
);
/** A value without quotes: up to the first space, or to the end of the line. */
const WORD_VALUE = /\S*/y;
const LINE_VALUE = /[^\n\r\u2028\u2029]*/y;
/** What, stuck to a quote, says that the quote is part of the value and does not close it. */
const INSIDE_WORD = /[\p{L}\p{N}_]/u;

const REDACTED = "[redacted]";
const CIRCULAR = "[circular]";
const TRUNCATED = "[truncated]";
const UNSERIALIZABLE = "[unserializable]";
const MAX_DEPTH = 6;
const RESERVED = ["time", "level", "msg"] as const;

/**
 * The caps of a line that the app does not build but whoever calls the console does (ADR 0123,
 * «Changes from the review»). The app's log and `redact` do not have them: there whoever writes
 * chooses their fields, and the audit stores whole what it is given.
 *
 * - `items`: how many elements of a collection (array, set, map or object) are written.
 * - `text`: how many characters of a text that goes inside an object.
 * - `left`: how many values the whole line has left. It is the only thing that changes while
 *   writing.
 */
interface Limits {
  readonly items: number;
  readonly text: number;
  left: number;
}

/** Those of the Node console (`maxArrayLength` and `maxStringLength`), and a cap per line. */
const CONSOLE_MAX_ITEMS = 100;
const CONSOLE_MAX_TEXT = 10_000;
const CONSOLE_MAX_VALUES = 10_000;

/**
 * Whether that number of backslashes is that of a quote quoted zero or more times: 0, 1, 3, 7...
 */
function isQuoteDepth(slashes: number): boolean {
  return (slashes & (slashes + 1)) === 0;
}

/** How far a value that starts at `start` goes, according to its expression (fixed, with `y`). */
function valueEnd(text: string, start: number, pattern: RegExp): number {
  pattern.lastIndex = start;
  return pattern.exec(text) === null ? start : pattern.lastIndex;
}

/**
 * Where the quote that closes a quoted value starting at `from` is, or the end of the text if it is
 * not closed. A quote with a backslash before it does not close (`\"`), nor does one stuck to a
 * letter, a number or another equal quote: it is part of the value (`'it''s'`, `"ab"cd"`).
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
 * Where a value quoted with backslash-escaped quotes (`\"...\"`) ends, the way a JSON quoted inside
 * another text looks. `slashes` are the backslashes of the quote that opens it: 1 if the JSON was
 * quoted once, 3 if it was quoted twice, 7 if three times. Returns where the quote that closes it
 * starts, with its backslashes, or the end of the text if it is not closed.
 *
 * Every time a text is quoted, its backslashes are doubled and one is added to each quote. So, at
 * that level, the backslashes before a closing quote are `slashes` plus a multiple of
 * `2 * (slashes + 1)` (the backslashes the value ends with, already doubled); a quote that is part
 * of the value brings at least `2 * slashes + 1`. The count does not guess: it is how it is
 * written.
 *
 * If the value is not well written and brings a quote with the backslashes of the closing one, the
 * same applies as with quotes without backslashes: stuck to a letter, a number or a `_` it is part
 * of the value.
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

/** The parameters of an address with a secret name: `?token=...`, `&api_key=...`. */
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

/** The name and value pairs of `SECRET_TEXT_KEYS`, anywhere in the text. */
function scrubPairs(text: string): string {
  let out = "";
  let from = 0;
  SECRET_PAIR.lastIndex = 0;
  for (let match = SECRET_PAIR.exec(text); match !== null; match = SECRET_PAIR.exec(text)) {
    let start = SECRET_PAIR.lastIndex;
    // What the address rule already masked is not masked again: it would eat what follows.
    if (text.startsWith(REDACTED, start)) continue;
    // The backslashes before the opening quote: none, or those of a JSON quoted once or more (1, 3,
    // 7...). With another count it is not an opening quote, and the value goes without quotes.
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
 * Hides the credentials that travel inside a text: the password of an address (`scheme://user:password@`),
 * the parameters of an address with a secret name (`?token=`), and the name and value pairs of
 * `SECRET_TEXT_KEYS`, in a header (`Authorization: Bearer ...`), written as `key=value` or `key: value`, or
 * inside a JSON. An agent key is masked by its form, wherever it is. Each rule reads each stretch of the text
 * at most twice, also when it starts recognizing something and does not finish: the cost grows with the
 * length of the text, not with its square.
 */
export function scrub(text: string): string {
  const known = text
    .replace(AGENT_KEY, REDACTED)
    .replace(PEM_BLOCK, REDACTED)
    .replace(URL_CREDENTIALS, `$1:${REDACTED}@`)
    .replace(REDIS_LONE_SECRET, `$1${REDACTED}@`);
  return scrubPairs(scrubUrlParams(known));
}

/** The size of a binary (a `Buffer`, a typed array, an `ArrayBuffer`), or null if it is not one. */
function binarySize(value: object): number | null {
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer) {
    return value.byteLength;
  }
  return null;
}

/**
 * The first `limits.items` elements of something that can be iterated, and whether more were left.
 */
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
    // First it is masked and then cut: cutting first could split a secret and leave its start
    // without the form by which it is recognized. The loose text of a console call (`text`, one
    // level into the line) comes out whole, as in Node; the one inside an object does not.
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
      // A binary is not written byte by byte: it says nothing to whoever reads the log, it can
      // weigh hundreds of megabytes and its bytes do not go through `scrub`.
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
    // With caps, only the properties that are going to be written are read.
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
  // What was cut is stated on the line, with the name of the mark.
  if (cut) out[TRUNCATED] = true;
  return out;
}

/**
 * A database query error brings in its message the values that were sent (emails, password or link
 * hashes). The log gets the query, which says what failed, and never the values.
 */
function queryOf(error: Error): string | null {
  return "params" in error && "query" in error && typeof error.query === "string"
    ? error.query
    : null;
}

/**
 * The Postgres error classes (the first two characters of the SQLSTATE code) whose message does not
 * repeat any received value: it names objects (a constraint, a table, a column), a type or a state,
 * and the value, if any, goes in `detail`, which is not written. It is a closed list: the message
 * of a class that is not here is not written, even if diagnosis is lost (ADR 0123). Each class was
 * checked with real errors and has its case in `log.test.ts`.
 *
 * Left out on purpose, because their message can repeat a received value:
 * - 22, data exception: `invalid input syntax for type uuid: "<valor>"`,
 *   `value "<valor>" is out of range for type integer`.
 * - 42, syntax and access: `syntax error in tsquery: "<valor>"`, and a `$1::regclass` or a
 *   `set_config($1, …)` repeat the received name (`relation "<valor>" does not exist`,
 *   `unrecognized configuration parameter "<valor>"`).
 * - P0, the `RAISE` of PL/pgSQL: the text is written by whoever writes the function, ours or one in
 *   a connection's database.
 * - 53, resources ("out of memory", "sorry, too many clients already"): a real one could not be
 *   provoked in the tests, so it was not checked. The same goes for any other class.
 */
const PG_CLASSES_WITHOUT_VALUES: ReadonlySet<string> = new Set([
  // Connection and protocol: "bind message supplies 1 parameters, but prepared statement \"\"
  // requires 2", "invalid frontend message type".
  "08",
  // Integrity: "duplicate key value violates unique constraint \"x\"", "null value in column \"c\"
  // of relation \"t\"…", "…violates foreign key constraint \"x\"", "…check constraint \"x\"". The
  // repeated row or key go in `detail`.
  "23",
  // Transaction state: "current transaction is aborted…", "cannot execute INSERT in a read-only
  // transaction".
  "25",
  // Rollback: "could not serialize access due to concurrent update", "deadlock detected" (the
  // processes and transactions go in `detail`).
  "40",
  // Object not available: "could not obtain lock on row in relation \"t\"", "canceling statement
  // due to lock timeout".
  "55",
  // Intervention: "canceling statement due to statement timeout", "terminating connection due to
  // administrator command".
  "57",
]);

/**
 * The server routine that throws the `RAISE` of a PL/pgSQL function (the error's `routine` field).
 * A `RAISE ... USING ERRCODE` can carry any code, also one from the list, and its text is written
 * by whoever writes the function: that of migration 0004 repeats the workspace identifier with
 * class 23. Its message is not written, whatever its class.
 */
const PG_RAISE_ROUTINE = "exec_stmt_raise";

/** The names a Postgres error brings: they say which object failed, never a received value. */
const PG_NAME_FIELDS = ["routine", "schema", "table", "column", "dataType", "constraint"] as const;

/**
 * The SQLSTATE code of an error sent by the Postgres server, or null if it is not one. It is
 * recognized by its form (the driver delivers them with `severity` and a code of five digits or
 * capital letters), not by its class: the class name may come shortened in the built app. Without
 * `severity`, a five-letter code is from somewhere else (`EPIPE`, `EPERM`, from Node).
 */
function sqlStateOf(error: Error): string | null {
  const severity: unknown = "severity" in error ? error.severity : undefined;
  const code: unknown = "code" in error ? error.code : undefined;
  return typeof severity === "string" && typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)
    ? code
    : null;
}

/**
 * The identifier with which Next marks an error that it showed as a 500: it serves to find its
 * line. Only if it is digits: that of a redirect, for example, carries the address.
 */
function digestOf(error: Error): string | null {
  const digest: unknown = "digest" in error ? error.digest : undefined;
  return typeof digest === "string" && /^[0-9]{1,20}$/.test(digest) ? digest : null;
}

/** A stack trace without a header: only steps, each on its own line. */
const STACK_STEPS = /^(?:\n {4}at [^\n]*)+$/;

/**
 * The steps of an error's stack trace (`\n    at ...`), without its header. The header repeats the
 * message the error was created with, and that message can bring line breaks and even a text shaped
 * like a step (a received value that says `\n    at ...`): that is why one does not look for where
 * the first step starts, but for where the message ends, which is known whole. If the message is
 * not on the first line of the stack, or what follows it is not only steps, no step is written:
 * where it happened is lost, a piece of the message never gets out.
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
  // The message starts on the first line, after the name. If the name brings a piece equal to the
  // whole message (`Error: Err`), the occurrence followed only by steps is the one.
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

/**
 * An error is written with its code, its details and its cause: whoever operates needs the cause.
 */
function cleanError(
  error: Error,
  depth: number,
  seen: WeakSet<object>,
  limits?: Limits,
): Record<string, unknown> {
  const query = queryOf(error);
  const sqlState = sqlStateOf(error);
  // A Postgres error does not write its message if it is of a class that can repeat what was
  // received, or if it is the `RAISE` of a function, which writes whatever it wants with whatever
  // code it wants.
  const withheld =
    sqlState !== null &&
    (!PG_CLASSES_WITHOUT_VALUES.has(sqlState.slice(0, 2)) ||
      ("routine" in error && error.routine === PG_RAISE_ROUTINE));
  const message = withheld
    ? REDACTED
    : scrub(query === null ? error.message : `Failed query: ${query}`);
  const out: Record<string, unknown> = { name: error.name, message };
  if (typeof error.stack === "string") {
    // The stack repeats the original message in its header: only the steps are kept.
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
 * Leaves a value ready for the log: it hides the fields whose name suggests a secret and, in each
 * text, the credentials that `scrub` recognizes, at any depth. It cuts circular references and what
 * is nested too deep, instead of letting it through unchecked.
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

/** The log. With `limited`, each line has the console's caps (see `Limits`). */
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
      // A field cannot overwrite the time, the level or the message: it is stored under another
      // name.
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

// ── The process console (ADR 0123) ────────────────────────────────────────────────────

/**
 * The console methods that print values: the level of their line and the output they go to,
 * standard (`out`) or error (`err`), as in Node.
 *
 * The others stay as they are. `count`, `timeLog` and `timeEnd` write with `this.log`, which is the
 * one from here: theirs comes out masked all the same. `time`, `countReset`, `groupEnd`, `clear`,
 * `profile` and `timeStamp` print no value. `dir` and `dirxml` write without going through `log`,
 * and `table`, `trace` and `assert` turn their values into text first: that is why they are changed
 * themselves.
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
 * Where the mark that a console was already changed is kept. It goes on the console itself, with a
 * `Symbol.for` key: the app loads this module more than once in the same process (see `AppError`),
 * and each copy has to see that another already changed it.
 */
const CONSOLE_KEY = Symbol.for("mixto.log.console");

/** The format marks of the console (`%s`, `%d`, …), the same as `util.format`'s. */
const CONSOLE_FORMAT = /%[sdifjoOc%]/g;

function isPrimitive(value: unknown): boolean {
  return value === null || (typeof value !== "object" && typeof value !== "function");
}

/**
 * The arguments of a console call as log fields: `text` joins what is text or number, with the
 * format marks applied, and `args` keeps the objects and errors as they are, so that the log masks
 * them by their form (a query error, without its values). An object is never turned into text here:
 * its text could bring what its form lets one see.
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

/** The steps of a stack trace, without its first line. */
function framesOf(stack: string | undefined): string {
  if (stack === undefined) return "";
  const first = stack.indexOf("\n");
  return first >= 0 ? stack.slice(first + 1) : "";
}

/**
 * Makes everything printed through this process's console come out as a log line, with each value
 * masked the way `redact` masks it (ADR 0123). Returns what undoes it.
 *
 * Why: an error that nobody catches in a page, a route or an action is printed by Next, not the app,
 * with `console.error` and the error as is. Node shows it whole, and the error of a query brings in
 * its message and in `params` the values that were sent, among them the session cookie token. Next
 * does not allow changing how it prints or silencing it (`onRequestError` arrives after printing), so
 * what it prints through is changed: the console.
 *
 * - Each method of `CONSOLE_METHODS` builds a single JSON line (`msg: "console.<method>"`) and hands
 *   it to the method that was there before (the `log` one for standard output, the `error` one for
 *   the error output), without writing on its own: what someone else put on the console before keeps
 *   working.
 * - `assert` writes only if its first argument is false; `trace` carries the steps of its stack;
 *   `group` writes its title and does not indent, so no line starts with spaces.
 * - The app's own log writes straight to the output (`process.stdout.write`): its lines do not go
 *   through here or get wrapped again.
 * - Each line has caps, as the Node console has them: a binary comes out with its size and not byte
 *   by byte, a collection is cut at 100 elements, a text inside an object at 10,000 characters, and
 *   the whole line at 10,000 values. What is cut is marked with `[truncated]`. Without them, a
 *   `console.log` of a large byte array left the process out of memory. The loose text of the call
 *   comes out whole.
 * - Calling it again on the same console does not change it again. Importing this module changes
 *   nothing: it has to be called. The app calls it in `register()`, before serving
 *   (`instrumentation.ts`).
 *
 * It assumes that everything printed goes through the console methods and that nobody saved one of
 * them before calling it. If not, that prints as before; nothing else is lost or changed.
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
    // The console's own; if it is not its own but inherited, the inherited one, which is not
    // changed.
    const original: unknown = previous.get(method)?.value ?? Reflect.get(target, method);
    return (line) => {
      if (typeof original === "function") Reflect.apply(original, target, [line]);
    };
  };
  // With caps: what arrives through the console was chosen by someone else, and it can be huge.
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
    // `dir` and `table` receive options after the value; what is printed is the value.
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
    // What cannot be replaced is left: the console keeps working, even if that is not masked.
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
