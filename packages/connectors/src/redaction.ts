/**
 * Removing the secrets of a connection, by their value, from everything that leaves a connector and
 * is not source data: errors, log and test diagnosis.
 *
 * The app log already hides fields with a secret name and, in a text, what it recognizes by its
 * form: the password of an address, a header (`Authorization: ...`) or a secret name with its value
 * (`password=...`). That is not enough: it does not know where an unquoted value that brings a
 * space ends, and a source or a connector may write the password without a name in front. Here the
 * very value of each secret of the connection is looked for, and its usual forms:
 * - as is, and without the spaces at its ends;
 * - written for an address, with any mix of signs written with `%` (each program writes some signs
 *   like that and leaves others), or for a form (`+` for space);
 * - written inside a JSON text (`\"` for `"`) or quoted with backslashes;
 * - with single quotes doubled, as inside a SQL text;
 * - if the secret has several lines (a key), each long line apart;
 * - if the secret is a JSON document (the file of a service account), also each text of several
 *   lines it brings inside: the key, already without the file's slashes;
 * - what is left of it when `scrub` of `core` covered only a part (it happens with a password with
 *   an at sign and a slash written as is in an address, or with a space after `password=`);
 * - and its beginning, when the source message was cut right in the middle.
 *
 * None of this builds a regular expression with the secret: one that does not fit fails with an
 * error that brings the whole secret written.
 *
 * Rows, columns and catalog are not touched: they are source data, not the connector's.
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

/** What is left in place of a secret. It is the same mark `scrub` of `core` leaves. */
export const REDACTED_SECRET = "[redacted]";

/** A line of a multi-line secret is looked for on its own from this length. */
export const MIN_SECRET_LINE_LENGTH = 16;

const MAX_DEPTH = 8;
const TRUNCATED = "[truncated]";
const CIRCULAR = "[circular]";
/** What a source message that was cut ends with (`errors.ts`). */
const CLIPPED = "…";

export interface SecretRedactor {
  /** There is nothing to look for: everything passes as is. */
  readonly empty: boolean;
  /** The text with each secret, in any of its forms, changed for the mark. */
  text(text: string): string;
  /**
   * A copy of the value with the secrets changed in each text, at any depth. An error is built
   * again with `error`.
   */
  value(value: unknown): unknown;
  /**
   * The same error, built again without the secrets: message, source message, details, trace and
   * cause. A `SourceError` is still a `SourceError` of the same class, and an `AppError` keeps its
   * code. The rest stay as `Error` with the same name.
   */
  error(error: unknown): unknown;
  /** Whether the text brings any of the secrets, in any of its forms. */
  finds(text: string): boolean;
}

/** The ways a same text ends up written on going through another program. */
function spellings(text: string): string[] {
  const out = [text];
  const encoded = (encode: () => string) => {
    try {
      out.push(encode());
    } catch {
      // A text with a loose half character cannot be written for an address. As is it is looked for
      // all the same.
    }
  };
  encoded(() => encodeURIComponent(text));
  encoded(() => new URLSearchParams({ v: text }).toString().slice(2));
  const json = JSON.stringify(text).slice(1, -1);
  // Whoever quotes with a single quote writes the backslashes the same as JSON, but does not touch
  // the double quote, and sometimes puts a backslash on the single one.
  const bare = json.replaceAll('\\"', '"');
  out.push(json, bare, bare.replaceAll("'", "\\'"), text.replaceAll("'", "''"));
  return out;
}

/** The multi-line texts a secret shaped like a JSON document brings inside. */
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

/** The parts of a secret that are looked for apart: itself, trimmed, and its lines. */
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

/** The forms in which a secret may appear written. */
export function secretForms(secret: string): string[] {
  const forms = new Set<string>();
  for (const piece of pieces(secret)) {
    for (const spelling of spellings(piece)) forms.add(spelling);
  }
  forms.delete("");
  return [...forms];
}

/**
 * Each place where `scrub` recognizes a secret: what goes before, what goes after, and whether it
 * always leaves a sign of its own right after the mark (the at sign of an address, the quote that
 * closes a quoted value).
 */
const SCRUB_PROBES: readonly { before: string; after: string; keeps: number }[] = [
  // Inside an address it covers up to the last at sign it reaches without crossing a slash or a
  // space. Of `P@ss/w0rd` `[redacted]@ss/w0rd` is left.
  { before: "x://u:", after: "@h", keeps: 1 },
  // In a parameter with a secret name it covers up to the first `&`, `#` or space. Of `ab&cd`
  // `[redacted]&cd` is left.
  { before: "?key=", after: "", keeps: 0 },
  // A name and its value without quotes: up to the first space. Of `ab cd` `[redacted] cd` is left.
  { before: "token=", after: "", keeps: 0 },
  // That of a header: up to the end of the line.
  { before: "authorization: ", after: "", keeps: 0 },
  // With quotes: up to the quote that seems to close it. Of `ab", cd` `[redacted]", cd` is left.
  { before: 'token="', after: '"', keeps: 1 },
  { before: "token='", after: "'", keeps: 1 },
  { before: "token=`", after: "`", keeps: 1 },
  // With backslashed quotes, as in a JSON quoted once (`\"`) or twice (`\\\"`): up to the quote
  // with those same backslashes. Of `ab\", cd` `[redacted]\", cd` is left.
  ...["\\", "\\\\\\"].flatMap((slashes) =>
    ['"', "'", "`"].map((quote) => ({
      before: `token=${slashes}${quote}`,
      after: `${slashes}${quote}`,
      keeps: slashes.length + 1,
    })),
  ),
];

/**
 * What `scrub` leaves of a secret when it covers only a part, with the mark placed. It is found out
 * by asking `scrub` for each place where it recognizes a secret, not by copying its rules: if
 * `scrub` changes, this follows what it does. Of each leftover, what is not enough to recognize it
 * in a cut message are its first `lead` characters: the mark and what `scrub` always leaves after
 * it, when the leftover starts with the mark. If the beginning of the secret goes before the mark
 * (an address with its password, a `user=... password=...`), that beginning already gives it away
 * and nothing is discounted: discounting it left in sight the beginning of a secret cut right at
 * the mark.
 */
function scrubLeftovers(form: string): { text: string; lead: number }[] {
  const out: { text: string; lead: number }[] = [];
  for (const { before, after, keeps } of SCRUB_PROBES) {
    const said = scrub(`${before}${form}${after}`);
    if (!said.startsWith(before) || !said.endsWith(after)) continue;
    const left = said.slice(before.length, said.length - after.length);
    const mark = left.indexOf(REDACTED_SECRET);
    const marked = mark + REDACTED_SECRET.length + keeps;
    // With nothing of the secret after the mark there is no leftover: `'[redacted]` is how any
    // quoted value ends up, and looking for it would cover others.
    if (mark < 0 || left.length <= marked) continue;
    out.push({ text: left, lead: mark === 0 ? marked : 0 });
  }
  return out;
}

/** A stretch of the text: from where and to where, without including the end. */
type Span = readonly [start: number, end: number];

/** Where each searched text appears. */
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

/** The text with each stretch changed for the mark. Stretches that overlap count as one. */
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

/** The byte written as `%XX` at that position, or -1. */
function percentByte(input: string, at: number): number {
  if (input.charCodeAt(at) !== 37 || at + 2 >= input.length) return -1;
  const high = hexValue(input.charCodeAt(at + 1));
  const low = hexValue(input.charCodeAt(at + 2));
  return high < 0 || low < 0 ? -1 : high * 16 + low;
}

/**
 * The character written with `%` that starts at that position, and how much it takes up. Null if
 * there is none.
 */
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
 * The text with what was written with `%` read back, and from which stretch of the original each
 * character came. Null if there was nothing to read. With `plus`, each `+` is also read as a space.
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
    // A character outside the basic plane takes two places: both come from the same stretch.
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

/** A redactor for these secrets. Empty ones are ignored. */
export function secretRedactor(secrets: Iterable<string>): SecretRedactor {
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (typeof secret === "string" && secret !== "") {
      for (const form of secretForms(secret)) forms.add(form);
    }
  }
  // What `scrub` leaves when it passed before: the form with a part already covered, or its
  // leftover after the mark.
  const leftovers = new Map<string, number>();
  for (const form of [...forms]) {
    forms.add(scrub(form));
    for (const { text, lead } of scrubLeftovers(form)) {
      // If two places leave the same leftover, the shorter `lead` holds: it covers more.
      leftovers.set(text, Math.min(lead, leftovers.get(text) ?? lead));
    }
  }
  forms.delete(REDACTED_SECRET);
  const needles = [...forms, ...leftovers.keys()];
  const empty = needles.length === 0;
  const hasSpace = needles.some((needle) => needle.includes(" "));

  /**
   * What is written with `%`, in any mix: it is read, searched and the original stretch is
   * returned.
   */
  function percentSpans(input: string, plus: boolean): Span[] {
    const decoded = percentDecoded(input, plus);
    if (decoded === null) return [];
    return spansOf(decoded.text, needles).map(
      ([start, end]): Span => [decoded.starts[start] ?? 0, decoded.ends[end - 1] ?? input.length],
    );
  }

  /**
   * Everything is searched in the text as it arrived and covered in one go. Covering first what was
   * written as is and searching afterwards what was written with `%` broke a key: its long lines
   * were covered one by one, the whole secret was no longer recognized and the short line stayed in
   * sight.
   */
  function cover(input: string): string {
    return coverSpans(input, [
      ...spansOf(input, needles),
      ...percentSpans(input, false),
      ...(hasSpace ? percentSpans(input, true) : []),
    ]);
  }

  /**
   * From where the end of the text is the beginning of a secret: what is left when the message was
   * cut in the middle of one. Null if the end does not start any secret.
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
          // The help may name a piece of connection data (the database): it goes through the same
          // filter.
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
        // The code of a network or client error says what happened and brings no values.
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

/** The values of the secret fields of a connection, according to its manifest. */
export function secretValuesOf(connector: AnyConnector, config: FieldValues): string[] {
  const values: string[] = [];
  for (const key of secretKeysOf(connector.manifest.config.fields)) {
    const value = Object.hasOwn(config, key) ? config[key] : undefined;
    if (typeof value === "string" && value !== "") values.push(value);
  }
  return values;
}

/**
 * The diagnosis of a test without the connection secrets. It is copied whole, not field by field:
 * that way what a careless connector added to the report or to a step does not pass either.
 */
export function redactTestReport(report: TestReport, redactor: SecretRedactor): TestReport {
  if (redactor.empty) return report;
  // The copy of plain data has its same shape: only the texts with a secret change.
  return redactor.value(report) as TestReport;
}

/** A log that removes the secrets before writing. */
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
 * The receipt of a job is kept between calls, readable. The contract says it carries no secrets; if
 * it brings one, it is a failure of the connector and it is not let through.
 */
function checkTicket(ticket: JobTicket, redactor: SecretRedactor): JobTicket {
  // The whole written receipt is looked at and also each text of it apart: written whole, a secret
  // with quotes ends up with another form.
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
 * The connector, wrapped so that no secret of the connection comes out of it: each call takes the
 * secrets of the data it receives and removes them from its errors, from what it writes in the log,
 * from the test diagnosis and from the errors of the session and its results. It also rejects a job
 * receipt that brings a secret.
 *
 * Whoever calls a connector with stored data always does it through this, and passes it in `known`
 * the stored secrets it opened: if a conversion of what was stored moved one to a field that today
 * is readable, the manifest no longer marks it, and without this it would get out.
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
