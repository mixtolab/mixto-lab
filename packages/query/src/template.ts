/**
 * The query parser. It reads the text a person (or the agent) writes and finds:
 *
 * - Parameters: `{{nombre}}`, and in a date range `{{nombre.from}}` and `{{nombre.to}}`.
 * - Context variables: `{{user.email}}`, `{{user.groups}}`, `{{workspace.timezone}}` and `{{now}}`.
 *   The server puts them.
 * - Optional blocks: `[[ and region = {{region}} ]]` goes into the query only if all its parameters
 *   have a value. A block does not go inside another and names at least one parameter.
 *
 * None of this is looked for inside a text in quotes, a quoted name or a comment: there it is part
 * of the text. A parameter in quotes (`'{{nombre}}'`) is an error, because the value is never
 * pasted into the text: it travels apart and the engine puts whatever is needed.
 *
 * To know what is in quotes, the parser reads the text with the dialect rules: texts with their
 * `stringEscape` and quoted names with their `identifierEscape`. When the source has no parameters
 * and the value is written in the text (`inline`), a mistake here would allow writing a value
 * inside a quoted text of the source, and escaping from there. That is why, with `inline` the text
 * is also read with all the known variants of quotes and comments (see `LexProfile`), and if any
 * understands it differently at a point that matters, the query is rejected as ambiguous. For the
 * same reason, there a value cannot go next to a quoted text: there are sources that read two texts
 * in a row as one.
 */
import type { SqlDialect } from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { brokenTextAt, type ContextVariable, isContextVariable, RESERVED_NAMES } from "./context";

/** Maximum length of a query text. */
export const TEMPLATE_MAX_LENGTH = 100_000;
/** How many `{{...}}` a query may have. */
export const TEMPLATE_MAX_REFERENCES = 1000;
/**
 * Work cap of the reading with all the variants: characters times readings. A query of an `inline`
 * source that goes past it is rejected (`too_complex`).
 */
export const LEX_WORK_LIMIT = 10_000_000;

// ── What comes out of the analysis ───────────────────────────────────────────────────────────

/** Where something is in the text, for the message: line and column, from 1. */
export interface TextPosition {
  readonly line: number;
  readonly column: number;
}

/** The two dates of a range, both included. */
export const RANGE_PARTS = ["from", "to"] as const;
export type RangePart = (typeof RANGE_PARTS)[number];

export type Reference =
  | { readonly kind: "parameter"; readonly name: string; readonly part: RangePart | null }
  | { readonly kind: "context"; readonly variable: ContextVariable };

export type TextPart = { readonly kind: "text"; readonly text: string };
export type ReferencePart = {
  readonly kind: "reference";
  readonly reference: Reference;
  readonly position: TextPosition;
};
export type BlockPart = {
  readonly kind: "block";
  readonly parts: readonly (TextPart | ReferencePart)[];
  /** The parameters of the block: it goes into the query only if all have a value. */
  readonly parameters: readonly string[];
  readonly position: TextPosition;
};
export type TemplatePart = TextPart | ReferencePart | BlockPart;

export interface ParsedTemplate {
  readonly parts: readonly TemplatePart[];
  /** The parameters it names, without repeating, in the order they appear. */
  readonly parameters: readonly string[];
  /** The context variables it uses, without repeating. They go into the cache key. */
  readonly contextVariables: readonly ContextVariable[];
}

/**
 * Why the query could not be used. It goes in `details.problems`, with line and column:
 * - `too_long`, `too_many_references`: it goes past the caps.
 * - `invalid_text`: it brings a null character or broken Unicode text.
 * - `invalid_placeholder`: a `{{` that is not a well written parameter or variable.
 * - `parameter_in_quotes`: a parameter inside a quoted text or a quoted name.
 * - `placeholder_in_text`: a parameter placeholder of the source (`?`, `$1`) written by hand. The
 *   engine numbers the placeholders; one written by hand would take the value of another parameter.
 * - `unknown_context_variable`: a `{{user.algo}}` that does not exist.
 * - `invalid_reference`: `{{nombre.algo}}` that is neither `from` nor `to`.
 * - `nested_block`, `unclosed_block`, `unmatched_block_end`, `empty_block`: the blocks.
 * - `ambiguous_quoting`: it cannot be known for certain whether a `{{`, `[[` or `]]` falls inside
 *   quotes or in a comment. It happens in a source that writes the values in the text, when some
 *   possible reading understands it differently or when a value goes next to a quoted text; and in
 *   any source, with two hyphens stuck to a placeholder (`--{{a}}`) if the source only reads them
 *   as a comment when followed by a space.
 * - `too_complex`: the source writes the values in the text and the query is too long to check it
 *   with all the variants.
 * - `unknown_parameter`: it names a parameter that is not declared.
 * - `range_needs_part`: a date range is used without `.from` or `.to`.
 * - `part_not_allowed`: `.from` or `.to` on a parameter that is not a range.
 */
export type TemplateProblemCode =
  | "too_long"
  | "too_many_references"
  | "invalid_text"
  | "invalid_placeholder"
  | "parameter_in_quotes"
  | "placeholder_in_text"
  | "unknown_context_variable"
  | "invalid_reference"
  | "nested_block"
  | "unclosed_block"
  | "unmatched_block_end"
  | "empty_block"
  | "ambiguous_quoting"
  | "too_complex"
  | "unknown_parameter"
  | "range_needs_part"
  | "part_not_allowed";

export interface TemplateProblem extends TextPosition {
  readonly problem: TemplateProblemCode;
}

/** The error of a query that cannot be used. It names each problem and where it is. */
export function templateError(problems: readonly TemplateProblem[]): AppError {
  const shown = [...problems].sort((a, b) => a.line - b.line || a.column - b.column).slice(0, 20);
  const where = shown.map((p) => `${p.problem} at ${p.line}:${p.column}`).join(", ");
  return new AppError("validation_failed", `The query text cannot be used: ${where}`, {
    details: { reason: "invalid_template", problems: shown },
  });
}

// ── How it is read ────────────────────────────────────────────────────────────────────────

/** A way of reading quotes and comments. Sources do not agree on this. */
export interface LexProfile {
  /**
   * The backslash escapes the next character inside a text in quotes. In the dialect reading it is
   * its `stringEscape`.
   */
  readonly backslashEscapes: boolean;
  /**
   * The backslash escapes the next character inside a quoted name. In the dialect reading it is its
   * `identifierEscape`. It is not a variant tried on its own: in the other readings it goes along
   * with that of the texts (see `profilesFor`).
   */
  readonly identifierBackslashEscapes: boolean;
  /** `E'...'` carries backslash escapes even if the rest do not. */
  readonly prefixedEscapes: boolean;
  /**
   * An `E'...'` text goes on in the quoted piece of the next line, and that piece carries the same
   * escapes: in `E'x'⏎'\''` the backslash escapes the quote, although in a loose text it does not.
   * Between the two pieces only spaces and line comments fit, with at least one line break.
   */
  readonly continuedEscapes: boolean;
  /** `#` opens a comment to the end of the line. */
  readonly hashComments: boolean;
  /** `//` opens a comment to the end of the line. */
  readonly slashComments: boolean;
  /** `--` opens a comment only if followed by a space, a line break or a control character. */
  readonly strictDashComments: boolean;
  /** A line comment ends only at `\n`; a loose `\r` does not close it. */
  readonly lfOnlyLineEnds: boolean;
  /** A block comment may carry another inside, and ends when both are closed. */
  readonly nestedComments: boolean;
  /** What goes in a comment that starts with `/*!` is read as a query. */
  readonly executableComments: boolean;
  /** `$$...$$` and `$etiqueta$...$etiqueta$` are texts. */
  readonly dollarQuotes: boolean;
  /** `'''...'''` and `"""..."""` are texts that may carry loose quotes. */
  readonly tripleQuotes: boolean;
  /** `q'[...]'` is a text that ends at the chosen closing followed by a quote. */
  readonly alternativeQuotes: boolean;
  /** Backticks and square brackets quote even if the dialect does not use them. */
  readonly extraQuotes: boolean;
}

/** The variants that are tried one by one. That of quoted names goes with that of texts. */
type ProfileKey = Exclude<keyof LexProfile, "identifierBackslashEscapes">;

/**
 * When a variant can change the reading: if the text brings none of this, reading it with or
 * without the variant is the same and there is no need to try it.
 */
const PROFILE_TRIGGERS: Readonly<Record<ProfileKey, (text: string) => boolean>> = {
  backslashEscapes: (text) => text.includes("\\"),
  prefixedEscapes: (text) => text.includes("\\"),
  // Without a backslash, a piece reads the same with escapes or without them.
  continuedEscapes: (text) => text.includes("\\") && /[eE]'/.test(text) && /[\n\r]/.test(text),
  hashComments: (text) => text.includes("#"),
  slashComments: (text) => text.includes("//"),
  strictDashComments: (text) => text.includes("--"),
  lfOnlyLineEnds: (text) => text.includes("\r"),
  nestedComments: (text) => text.includes("/*"),
  executableComments: (text) => /\/\*M?!/.test(text),
  dollarQuotes: (text) => text.includes("$"),
  tripleQuotes: (text) => text.includes("'''") || text.includes('"""'),
  alternativeQuotes: (text) => /[qQ]'/.test(text),
  extraQuotes: (text) => text.includes("`") || text.includes("["),
};

const PROFILE_KEYS = Object.keys(PROFILE_TRIGGERS) as ProfileKey[];

/**
 * The reading that corresponds to the dialect. How texts and names are escaped is declared by the
 * dialect, each on its side (`stringEscape`, `identifierEscape`): they do not have to be the same.
 * The rest comes from how it quotes its names.
 */
export function dialectProfile(dialect: SqlDialect): LexProfile {
  const backtick = dialect.identifierQuote === "backtick";
  const doubleQuote = dialect.identifierQuote === "double_quote";
  return {
    backslashEscapes: dialect.stringEscape === "backslash",
    identifierBackslashEscapes: dialect.identifierEscape === "backslash",
    prefixedEscapes: doubleQuote,
    continuedEscapes: doubleQuote,
    hashComments: backtick,
    slashComments: false,
    strictDashComments: backtick,
    lfOnlyLineEnds: false,
    nestedComments: false,
    executableComments: false,
    dollarQuotes: doubleQuote,
    tripleQuotes: backtick,
    alternativeQuotes: false,
    extraQuotes: false,
  };
}

/**
 * The readings to compare for a text: each combination of the variants that can change something in
 * it. The others stay as in the base reading.
 *
 * The backslash inside a quoted name is not one more variant (it would double the readings of every
 * text with a backslash): it goes along with that of the texts. Where the backslash escapes in
 * texts, it is also read as an escape in names; where it does not, what the dialect declares holds.
 * That way there are always the reading in which the backslash escapes everywhere and that of the
 * dialect. If the dialect declares that the backslash escapes in texts and not in names, its exact
 * reading does not come out of that rule: it is added apart, because it is the one the source most
 * likely reads.
 */
export function profilesFor(text: string, base: LexProfile): LexProfile[] {
  const relevant = PROFILE_KEYS.filter((key) => PROFILE_TRIGGERS[key](text));
  const hasBackslash = text.includes("\\");
  const exact = base.identifierBackslashEscapes;
  const out: LexProfile[] = [];
  for (let bits = 0; bits < 1 << relevant.length; bits += 1) {
    const toggled: Record<ProfileKey, boolean> = { ...base };
    relevant.forEach((key, index) => {
      toggled[key] = (bits & (1 << index)) !== 0;
    });
    // Without a backslash in the text there is nothing to read differently: what the dialect says
    // stays.
    const together = hasBackslash ? exact || toggled.backslashEscapes : exact;
    out.push({ ...toggled, identifierBackslashEscapes: together });
    if (together !== exact && toggled.backslashEscapes === base.backslashEscapes) {
      out.push({ ...toggled, identifierBackslashEscapes: exact });
    }
  }
  return out;
}

/** Something that matters to build the query, with where it starts and where it ends. */
interface Mark {
  readonly kind: "reference" | "open" | "close";
  readonly start: number;
  readonly end: number;
  /** What goes between `{{` and `}}`, without spaces. */
  readonly name?: string;
}

export interface Lexed {
  readonly marks: readonly Mark[];
  readonly problems: readonly { problem: TemplateProblemCode; at: number }[];
  /**
   * Where a value is left next to a text in quotes, with nothing but spaces and comments between
   * the two. It only matters in a source that writes the values in the text.
   */
  readonly glued: readonly number[];
  /**
   * What is not code, as start and end pairs: texts and quoted names, comments, and the opening and
   * closing of a comment that is read as a query (its content is code). The read-only filter uses
   * it.
   */
  readonly hidden: readonly number[];
}

const REFERENCE = /\{\{[ \t]*([a-z][a-z0-9_]{0,62}(?:\.[a-z][a-z0-9_]{0,62})?)[ \t]*\}\}/y;

function referenceAt(text: string, at: number): { name: string; end: number } | null {
  REFERENCE.lastIndex = at;
  const match = REFERENCE.exec(text);
  return match?.[1] === undefined ? null : { name: match[1], end: at + match[0].length };
}

const IDENTIFIER_CHAR = /[A-Za-z0-9_$\u0080-￿]/;
// The tag follows the rules of an unquoted name: it also carries letters outside ASCII.
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/y;
const EXECUTABLE_OPEN = /\/\*M?!\d*/y;
const ALTERNATIVE_OPEN = /[nN]?[qQ]'([^\s])/y;
const ALTERNATIVE_CLOSE: Readonly<Record<string, string>> = {
  "[": "]",
  "{": "}",
  "(": ")",
  "<": ">",
};
const DIGITS = /\d+/y;
// There are sources that do not distinguish case in the name of a placeholder: `@P1` is `@p1`.
const NAMED_PLACEHOLDER = /[pP]\d+(?![A-Za-z0-9_])/y;
const BLANK = /\s/;

function matchesAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/** A parameter placeholder of the source written by hand, outside quotes and comments. */
function rawPlaceholderAt(text: string, at: number, dialect: SqlDialect): boolean {
  const { parameters } = dialect;
  if (parameters.style === "positional") return text[at] === "?";
  // Stuck to a name, the placeholder is part of the name (`precio$1`), not a parameter.
  if (IDENTIFIER_CHAR.test(text[at - 1] ?? " ")) return false;
  switch (parameters.style) {
    case "numbered":
      return (
        text.startsWith(parameters.prefix, at) &&
        matchesAt(DIGITS, text, at + parameters.prefix.length) !== null
      );
    case "named":
      return (
        text.startsWith(parameters.prefix, at) &&
        matchesAt(NAMED_PLACEHOLDER, text, at + parameters.prefix.length) !== null
      );
    case "inline":
      return false;
  }
}

/** Reads the text with a way of reading and returns what matters, in order. */
export function lex(text: string, dialect: SqlDialect, profile: LexProfile): Lexed {
  const marks: Mark[] = [];
  const problems: { problem: TemplateProblemCode; at: number }[] = [];
  const glued: number[] = [];
  const hidden: number[] = [];
  const hide = (start: number, end: number): number => {
    hidden.push(start, end);
    return end;
  };
  const n = text.length;
  // The last thing written before this point, not counting spaces or comments: it may be a text in
  // quotes, a value, or neither. An optional block may go in or not, so after its `]]` both stories
  // hold: the one that goes through the block and the one that skips it.
  let lastText = false;
  let lastValue = false;
  let blockText = false;
  let blockValue = false;
  const other = (): void => {
    lastText = false;
    lastValue = false;
  };
  /** A text in single or double quotes starts at `start`. */
  const textStarts = (start: number): void => {
    if (lastValue) glued.push(start);
    lastText = true;
    lastValue = false;
  };
  const identifierClose =
    dialect.identifierQuote === "backtick"
      ? "`"
      : dialect.identifierQuote === "bracket"
        ? "]"
        : '"';
  const identifierOpen = dialect.identifierQuote === "bracket" ? "[" : identifierClose;
  const identifierBackslash = profile.identifierBackslashEscapes;
  const startsWord = (at: number) => !IDENTIFIER_CHAR.test(text[at - 1] ?? " ");

  /** A parameter inside quotes: it is noted and the quoted text goes on being read. */
  const quotedReference = (at: number): void => {
    if (text.startsWith("{{", at) && referenceAt(text, at) !== null) {
      problems.push({ problem: "parameter_in_quotes", at });
    }
  };

  /** Walks a quoted text from its opening. It returns where the reading goes on. */
  const quoted = (start: number, openLength: number, close: string, backslash: boolean) => {
    let at = start + openLength;
    while (at < n) {
      if (backslash && text[at] === "\\") {
        at += 2;
        continue;
      }
      if (text.startsWith(close, at)) {
        // A single repeated quote is the written quote; one of three is not repeated.
        if (close.length === 1 && text.startsWith(close, at + 1)) {
          at += 2;
          continue;
        }
        return at + close.length;
      }
      quotedReference(at);
      at += 1;
    }
    return n;
  };

  /** Walks a text that ends at `close`, without escapes. */
  const until = (from: number, close: string): number => {
    const found = text.indexOf(close, from);
    const end = found === -1 ? n : found + close.length;
    for (let inside = from; inside < Math.min(end, n); inside += 1) quotedReference(inside);
    return end;
  };

  const lineEnd = (from: number): number => {
    let at = from;
    while (at < n && text[at] !== "\n" && (profile.lfOnlyLineEnds || text[at] !== "\r")) at += 1;
    return at;
  };

  const markAt = (at: number): boolean =>
    text.startsWith("[[", at) ||
    text.startsWith("]]", at) ||
    (text.startsWith("{{", at) && referenceAt(text, at) !== null);

  /** Two hyphens that, in this reading, open a comment. It notes nothing. */
  const opensDashComment = (at: number): boolean => {
    if (!text.startsWith("--", at)) return false;
    if (!profile.strictDashComments) return true;
    const next = text.charCodeAt(at + 2);
    return Number.isNaN(next) || next <= 32;
  };

  const dashComment = (at: number): boolean => {
    if (opensDashComment(at)) return true;
    // What the engine puts or removes is separated by a space from what is beside it: with a
    // placeholder stuck to the two hyphens, that space would turn them into a comment.
    if (text.startsWith("--", at) && markAt(at + 2)) {
      problems.push({ problem: "ambiguous_quoting", at: at + 2 });
    }
    return false;
  };

  /**
   * Where a text that ended at `from` goes on: the quote that opens its next piece, or -1 if it
   * does not. It goes on if between the two pieces there are only spaces and line comments, and at
   * least one line break.
   */
  const continuedAt = (from: number): number => {
    let at = from;
    let newLine = false;
    while (at < n) {
      const char = text[at];
      if (char === "\n" || char === "\r") newLine = true;
      else if (opensDashComment(at)) {
        at = lineEnd(at);
        continue;
      } else if (char !== " " && char !== "\t" && char !== "\f" && char !== "\v") break;
      at += 1;
    }
    return newLine && text[at] === "'" ? at : -1;
  };

  const blockComment = (start: number): number => {
    let depth = 1;
    let at = start + 2;
    while (at < n) {
      if (text.startsWith("*/", at)) {
        depth -= 1;
        at += 2;
        if (depth === 0 || !profile.nestedComments) return at;
        continue;
      }
      if (profile.nestedComments && text.startsWith("/*", at)) {
        depth += 1;
        at += 2;
        continue;
      }
      at += 1;
    }
    return n;
  };

  let executableDepth = 0;
  let at = 0;
  while (at < n) {
    const char = text[at] ?? "";
    if (text.startsWith("{{", at)) {
      const reference = referenceAt(text, at);
      if (reference === null) {
        problems.push({ problem: "invalid_placeholder", at });
        other();
        at += 2;
      } else {
        marks.push({ kind: "reference", start: at, end: reference.end, name: reference.name });
        if (lastText) glued.push(at);
        lastText = false;
        lastValue = true;
        at = reference.end;
      }
      continue;
    }
    if (text.startsWith("[[", at)) {
      marks.push({ kind: "open", start: at, end: at + 2 });
      blockText = lastText;
      blockValue = lastValue;
      at += 2;
      continue;
    }
    if (text.startsWith("]]", at)) {
      marks.push({ kind: "close", start: at, end: at + 2 });
      lastText ||= blockText;
      lastValue ||= blockValue;
      at += 2;
      continue;
    }
    if (
      dashComment(at) ||
      (profile.hashComments && char === "#") ||
      (profile.slashComments && text.startsWith("//", at))
    ) {
      at = hide(at, lineEnd(at));
      continue;
    }
    if (text.startsWith("/*", at)) {
      const executable = profile.executableComments ? matchesAt(EXECUTABLE_OPEN, text, at) : null;
      if (executable !== null) {
        executableDepth += 1;
        at = hide(at, at + executable[0].length);
      } else {
        at = hide(at, blockComment(at));
      }
      continue;
    }
    if (executableDepth > 0 && text.startsWith("*/", at)) {
      executableDepth -= 1;
      at = hide(at, at + 2);
      continue;
    }
    if (profile.dollarQuotes && char === "$" && startsWord(at)) {
      const tag = matchesAt(DOLLAR_TAG, text, at)?.[0];
      if (tag !== undefined) {
        other();
        at = hide(at, until(at + tag.length, tag));
        continue;
      }
    }
    if (rawPlaceholderAt(text, at, dialect)) {
      problems.push({ problem: "placeholder_in_text", at });
      other();
      at += 1;
      continue;
    }
    if (profile.alternativeQuotes && startsWord(at)) {
      const open = matchesAt(ALTERNATIVE_OPEN, text, at);
      const delimiter = open?.[1];
      if (open !== null && delimiter !== undefined) {
        textStarts(at);
        const close = `${ALTERNATIVE_CLOSE[delimiter] ?? delimiter}'`;
        at = hide(at, until(at + open[0].length, close));
        continue;
      }
    }
    if (
      (profile.prefixedEscapes || profile.backslashEscapes) &&
      (char === "E" || char === "e") &&
      text[at + 1] === "'" &&
      startsWord(at)
    ) {
      textStarts(at);
      let end = quoted(at + 1, 1, "'", true);
      if (profile.continuedEscapes) {
        // Each piece that follows carries the escapes of the first. What there is between the
        // pieces are spaces and comments: none of that is code.
        for (let next = continuedAt(end); next !== -1; next = continuedAt(end)) {
          end = quoted(next, 1, "'", true);
        }
      }
      at = hide(at, end);
      continue;
    }
    if (char === "'" || char === '"') {
      textStarts(at);
      const triple = char.repeat(3);
      // A double quote is a quoted name in the dialect that quotes with it, and a text in the
      // others: each one is read with its escape.
      const backslash = char === identifierClose ? identifierBackslash : profile.backslashEscapes;
      at = hide(
        at,
        profile.tripleQuotes && text.startsWith(triple, at)
          ? quoted(at, 3, triple, backslash)
          : quoted(at, 1, char, backslash),
      );
      continue;
    }
    if (char === identifierOpen) {
      other();
      at = hide(at, quoted(at, 1, identifierClose, identifierBackslash));
      continue;
    }
    if (profile.extraQuotes && (char === "`" || char === "[")) {
      other();
      const close = char === "`" ? "`" : "]";
      at = hide(at, quoted(at, 1, close, identifierBackslash));
      continue;
    }
    if ((lastText || lastValue) && !BLANK.test(char)) other();
    at += 1;
  }
  return { marks, problems, glued, hidden };
}

// ── The analysis ────────────────────────────────────────────────────────────────────────

/**
 * Returns the function that gives line and column of a position in the text. It notes only once
 * where each line starts: a query with thousands of problems does not reread the text for each one.
 */
export function positionFinder(text: string): (at: number) => TextPosition {
  let starts: number[] | undefined;
  return (at) => {
    if (starts === undefined) {
      starts = [0];
      for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        if (char === "\n" || (char === "\r" && text[index + 1] !== "\n")) starts.push(index + 1);
      }
    }
    // The last line that starts at `at` or before.
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((starts[middle] ?? 0) <= at) low = middle;
      else high = middle - 1;
    }
    return { line: low + 1, column: at - (starts[low] ?? 0) + 1 };
  };
}

/** Line and column of a position in the text. */
export function positionOf(text: string, at: number): TextPosition {
  return positionFinder(text)(at);
}

function classify(name: string): Reference | TemplateProblemCode {
  if (isContextVariable(name)) return { kind: "context", variable: name };
  const [first = "", part] = name.split(".");
  if ((RESERVED_NAMES as readonly string[]).includes(first)) return "unknown_context_variable";
  if (part === undefined) return { kind: "parameter", name: first, part: null };
  if (part === "from" || part === "to") return { kind: "parameter", name: first, part };
  return "invalid_reference";
}

/** The first position where two readings do not find the same, or null if they agree. */
function firstDifference(a: readonly Mark[], b: readonly Mark[]): number | null {
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const left = a[index];
    const right = b[index];
    if (left?.kind !== right?.kind || left?.start !== right?.start || left?.end !== right?.end) {
      return Math.min(
        left?.start ?? Number.POSITIVE_INFINITY,
        right?.start ?? Number.POSITIVE_INFINITY,
      );
    }
  }
  return null;
}

/**
 * Checks that no other possible reading understands the text differently, and that in none a value
 * is left next to a text in quotes. It returns where, or null.
 */
function ambiguity(
  text: string,
  dialect: SqlDialect,
  base: Lexed,
): { problem: "ambiguous_quoting" | "too_complex"; at: number } | null {
  const profiles = profilesFor(text, dialectProfile(dialect));
  if (profiles.length * text.length > LEX_WORK_LIMIT) return { problem: "too_complex", at: 0 };
  for (const profile of profiles) {
    const read = lex(text, dialect, profile);
    const differs = firstDifference(base.marks, read.marks);
    if (differs !== null) return { problem: "ambiguous_quoting", at: differs };
    const glued = read.glued[0];
    if (glued !== undefined) return { problem: "ambiguous_quoting", at: glued };
  }
  return null;
}

/**
 * Reads the text of a query with the rules of its dialect. It throws `validation_failed` (reason
 * `invalid_template`) with each problem and where it is. The text belongs to whoever writes the
 * query: the problems place it by line and column, without repeating it.
 */
export function parseTemplate(text: string, dialect: SqlDialect): ParsedTemplate {
  if (typeof text !== "string") throw new AppError("internal", "A query text must be a string");
  if (text.length > TEMPLATE_MAX_LENGTH) {
    throw templateError([{ problem: "too_long", line: 1, column: 1 }]);
  }
  const at = positionFinder(text);
  const invalid = brokenTextAt(text);
  if (invalid !== -1) throw templateError([{ problem: "invalid_text", ...at(invalid) }]);

  const base = lex(text, dialect, dialectProfile(dialect));
  const problems: TemplateProblem[] = base.problems.map((p) => ({
    problem: p.problem,
    ...at(p.at),
  }));

  // Without parameters of its own in the source, every other possible reading has to agree.
  if (problems.length === 0 && dialect.parameters.style === "inline") {
    const ambiguous = ambiguity(text, dialect, base);
    if (ambiguous !== null) problems.push({ problem: ambiguous.problem, ...at(ambiguous.at) });
  }

  const references = base.marks.filter((mark) => mark.kind === "reference").length;
  if (references > TEMPLATE_MAX_REFERENCES) {
    // With too many placeholders one does not go on: building the parts of such a text is wasted
    // work.
    throw templateError([...problems, { problem: "too_many_references", line: 1, column: 1 }]);
  }

  const parts: TemplatePart[] = [];
  const parameters: string[] = [];
  const contextVariables: ContextVariable[] = [];
  let block: { parts: (TextPart | ReferencePart)[]; parameters: string[]; start: number } | null =
    null;
  let cursor = 0;
  const pushText = (end: number) => {
    if (end <= cursor) return;
    const part: TextPart = { kind: "text", text: text.slice(cursor, end) };
    (block?.parts ?? parts).push(part);
  };

  for (const mark of base.marks) {
    pushText(mark.start);
    cursor = mark.end;
    if (mark.kind === "reference") {
      const reference = classify(mark.name ?? "");
      if (typeof reference === "string") {
        problems.push({ problem: reference, ...at(mark.start) });
        continue;
      }
      const part: ReferencePart = { kind: "reference", reference, position: at(mark.start) };
      if (reference.kind === "parameter") {
        if (!parameters.includes(reference.name)) parameters.push(reference.name);
        if (block !== null && !block.parameters.includes(reference.name)) {
          block.parameters.push(reference.name);
        }
      } else if (!contextVariables.includes(reference.variable)) {
        contextVariables.push(reference.variable);
      }
      (block?.parts ?? parts).push(part);
    } else if (mark.kind === "open") {
      if (block !== null) problems.push({ problem: "nested_block", ...at(mark.start) });
      else block = { parts: [], parameters: [], start: mark.start };
    } else if (block === null) {
      problems.push({ problem: "unmatched_block_end", ...at(mark.start) });
    } else {
      if (block.parameters.length === 0)
        problems.push({ problem: "empty_block", ...at(block.start) });
      parts.push({
        kind: "block",
        parts: block.parts,
        parameters: block.parameters,
        position: at(block.start),
      });
      block = null;
    }
  }
  if (block !== null) problems.push({ problem: "unclosed_block", ...at(block.start) });
  pushText(text.length);

  if (problems.length > 0) throw templateError(problems);
  return { parts, parameters, contextVariables };
}
