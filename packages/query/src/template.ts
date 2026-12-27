/**
 * El analizador de la consulta. Lee el texto que escribe una persona (o el agente) y encuentra:
 *
 * - Parámetros: `{{nombre}}`, y en un rango de fechas `{{nombre.from}}` y `{{nombre.to}}`.
 * - Variables de contexto: `{{user.email}}`, `{{user.groups}}`, `{{workspace.timezone}}` y
 *   `{{now}}`. Las pone el servidor.
 * - Bloques opcionales: `[[ and region = {{region}} ]]` entra a la consulta solo si todos sus
 *   parámetros tienen valor. Un bloque no va dentro de otro y nombra al menos un parámetro.
 *
 * Nada de esto se busca dentro de un texto entre comillas, de un nombre citado ni de un
 * comentario: ahí es parte del texto. Un parámetro entre comillas (`'{{nombre}}'`) es un error,
 * porque el valor nunca se pega en el texto: viaja aparte y el motor pone lo que haga falta.
 *
 * Para saber qué está entre comillas, el analizador lee el texto con las reglas del dialecto:
 * los textos con su `stringEscape` y los nombres citados con su `identifierEscape`.
 * Cuando la fuente no tiene parámetros y el valor se escribe en el texto (`inline`), un error
 * aquí dejaría escribir un valor dentro de un texto entre comillas de la fuente, y de ahí
 * salirse. Por eso, con `inline` el texto se lee además con todas las variantes conocidas de
 * comillas y comentarios (ver `LexProfile`), y si alguna lo entiende distinto en algún punto
 * que importa, la consulta se rechaza por ambigua. Por lo mismo, ahí un valor no puede ir junto
 * a un texto entre comillas: hay fuentes que leen dos textos seguidos como uno solo.
 */
import type { SqlDialect } from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { brokenTextAt, type ContextVariable, isContextVariable, RESERVED_NAMES } from "./context";

/** Largo máximo del texto de una consulta. */
export const TEMPLATE_MAX_LENGTH = 100_000;
/** Cuántos `{{...}}` puede tener una consulta. */
export const TEMPLATE_MAX_REFERENCES = 1000;
/**
 * Tope de trabajo de la lectura con todas las variantes: caracteres por lecturas. Una consulta
 * de una fuente `inline` que lo pase se rechaza (`too_complex`).
 */
export const LEX_WORK_LIMIT = 10_000_000;

// ── Lo que sale del análisis ───────────────────────────────────────────────────────────

/** Dónde está algo en el texto, para el mensaje: línea y columna, desde 1. */
export interface TextPosition {
  readonly line: number;
  readonly column: number;
}

/** Las dos fechas de un rango, las dos incluidas. */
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
  /** Los parámetros del bloque: entra a la consulta solo si todos tienen valor. */
  readonly parameters: readonly string[];
  readonly position: TextPosition;
};
export type TemplatePart = TextPart | ReferencePart | BlockPart;

export interface ParsedTemplate {
  readonly parts: readonly TemplatePart[];
  /** Los parámetros que nombra, sin repetir, en el orden en que aparecen. */
  readonly parameters: readonly string[];
  /** Las variables de contexto que usa, sin repetir. Entran a la llave de caché. */
  readonly contextVariables: readonly ContextVariable[];
}

/**
 * Por qué no se pudo usar la consulta. Va en `details.problems`, con línea y columna:
 * - `too_long`, `too_many_references`: se pasa de los topes.
 * - `invalid_text`: trae un carácter nulo o un texto Unicode roto.
 * - `invalid_placeholder`: un `{{` que no es un parámetro ni una variable bien escrita.
 * - `parameter_in_quotes`: un parámetro dentro de un texto entre comillas o un nombre citado.
 * - `placeholder_in_text`: una marca de parámetro de la fuente (`?`, `$1`) escrita a mano. El
 *   motor numera las marcas; una escrita a mano tomaría el valor de otro parámetro.
 * - `unknown_context_variable`: `{{user.algo}}` que no existe.
 * - `invalid_reference`: `{{nombre.algo}}` que no es `from` ni `to`.
 * - `nested_block`, `unclosed_block`, `unmatched_block_end`, `empty_block`: los bloques.
 * - `ambiguous_quoting`: no se puede saber con certeza si un `{{`, `[[` o `]]` queda entre
 *   comillas o en un comentario. Pasa en una fuente que escribe los valores en el texto, cuando
 *   alguna lectura posible lo entiende distinto o cuando un valor va junto a un texto entre
 *   comillas; y en cualquier fuente, con dos guiones pegados a una marca (`--{{a}}`) si la
 *   fuente solo los lee como comentario cuando los sigue un espacio.
 * - `too_complex`: la fuente escribe los valores en el texto y la consulta es demasiado larga
 *   para revisarla con todas las variantes.
 * - `unknown_parameter`: nombra un parámetro que no está declarado.
 * - `range_needs_part`: un rango de fechas se usa sin `.from` ni `.to`.
 * - `part_not_allowed`: `.from` o `.to` en un parámetro que no es un rango.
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

/** El error de una consulta que no se puede usar. Nombra cada problema y dónde está. */
export function templateError(problems: readonly TemplateProblem[]): AppError {
  const shown = [...problems].sort((a, b) => a.line - b.line || a.column - b.column).slice(0, 20);
  const where = shown.map((p) => `${p.problem} at ${p.line}:${p.column}`).join(", ");
  return new AppError("validation_failed", `The query text cannot be used: ${where}`, {
    details: { reason: "invalid_template", problems: shown },
  });
}

// ── Cómo se lee ────────────────────────────────────────────────────────────────────────

/** Una forma de leer comillas y comentarios. Las fuentes no se ponen de acuerdo en esto. */
export interface LexProfile {
  /**
   * La barra invertida escapa el carácter siguiente dentro de un texto entre comillas. En la
   * lectura del dialecto es su `stringEscape`.
   */
  readonly backslashEscapes: boolean;
  /**
   * La barra invertida escapa el carácter siguiente dentro de un nombre citado. En la lectura
   * del dialecto es su `identifierEscape`. No es una variante que se pruebe por separado: en las
   * demás lecturas acompaña a la de los textos (ver `profilesFor`).
   */
  readonly identifierBackslashEscapes: boolean;
  /** `E'...'` lleva escapes con barra invertida aunque el resto no los lleve. */
  readonly prefixedEscapes: boolean;
  /**
   * Un texto `E'...'` sigue en el trozo entre comillas de la línea siguiente, y ese trozo lleva
   * los mismos escapes: en `E'x'⏎'\''` la barra escapa la comilla, aunque en un texto suelto no
   * lo haga. Entre los dos trozos solo caben espacios y comentarios de línea, con al menos un
   * salto de línea.
   */
  readonly continuedEscapes: boolean;
  /** `#` abre un comentario hasta el fin de la línea. */
  readonly hashComments: boolean;
  /** `//` abre un comentario hasta el fin de la línea. */
  readonly slashComments: boolean;
  /** `--` abre un comentario solo si lo sigue un espacio, un salto o un carácter de control. */
  readonly strictDashComments: boolean;
  /** Un comentario de línea termina solo en `\n`; un `\r` suelto no lo cierra. */
  readonly lfOnlyLineEnds: boolean;
  /** Un comentario de bloque puede llevar otro adentro, y termina cuando se cierran los dos. */
  readonly nestedComments: boolean;
  /** Lo que va en un comentario que empieza con `/*!` se lee como consulta. */
  readonly executableComments: boolean;
  /** `$$...$$` y `$etiqueta$...$etiqueta$` son textos. */
  readonly dollarQuotes: boolean;
  /** `'''...'''` y `"""..."""` son textos que pueden llevar comillas sueltas. */
  readonly tripleQuotes: boolean;
  /** `q'[...]'` es un texto que termina en el cierre elegido seguido de comilla. */
  readonly alternativeQuotes: boolean;
  /** Las comillas invertidas y los corchetes citan aunque el dialecto no los use. */
  readonly extraQuotes: boolean;
}

/** Las variantes que se prueban una por una. La de los nombres citados va con la de los textos. */
type ProfileKey = Exclude<keyof LexProfile, "identifierBackslashEscapes">;

/**
 * Cuándo una variante puede cambiar la lectura: si el texto no trae nada de esto, leerlo con
 * o sin la variante da lo mismo y no hace falta probarla.
 */
const PROFILE_TRIGGERS: Readonly<Record<ProfileKey, (text: string) => boolean>> = {
  backslashEscapes: (text) => text.includes("\\"),
  prefixedEscapes: (text) => text.includes("\\"),
  // Sin una barra, un trozo se lee igual con escapes o sin ellos.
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
 * La lectura que corresponde al dialecto. Cómo se escapan los textos y los nombres lo declara el
 * dialecto, cada uno por su lado (`stringEscape`, `identifierEscape`): no tienen por qué ser
 * iguales. Lo demás sale de cómo cita sus nombres.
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
 * Las lecturas que hay que comparar para un texto: cada combinación de las variantes que pueden
 * cambiar algo en él. Las demás quedan como en la lectura base.
 *
 * La barra invertida dentro de un nombre citado no es una variante más (doblaría las lecturas de
 * todo texto con una barra): acompaña a la de los textos. Donde la barra escapa en los textos,
 * se lee también como escape en los nombres; donde no, vale lo que declara el dialecto. Así
 * siempre están la lectura en que la barra escapa en todas partes y la del dialecto. Si el
 * dialecto declara que la barra escapa en los textos y no en los nombres, su lectura exacta no
 * sale de esa regla: se suma aparte, porque es la que con más razón lee la fuente.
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
    // Sin una barra en el texto no hay nada que leer distinto: queda lo que dice el dialecto.
    const together = hasBackslash ? exact || toggled.backslashEscapes : exact;
    out.push({ ...toggled, identifierBackslashEscapes: together });
    if (together !== exact && toggled.backslashEscapes === base.backslashEscapes) {
      out.push({ ...toggled, identifierBackslashEscapes: exact });
    }
  }
  return out;
}

/** Algo que importa para armar la consulta, con dónde empieza y dónde termina. */
interface Mark {
  readonly kind: "reference" | "open" | "close";
  readonly start: number;
  readonly end: number;
  /** Lo que va entre `{{` y `}}`, sin espacios. */
  readonly name?: string;
}

export interface Lexed {
  readonly marks: readonly Mark[];
  readonly problems: readonly { problem: TemplateProblemCode; at: number }[];
  /**
   * Dónde un valor queda junto a un texto entre comillas, sin nada más que espacios y
   * comentarios entre los dos. Solo importa en una fuente que escribe los valores en el texto.
   */
  readonly glued: readonly number[];
  /**
   * Lo que no es código, como pares de inicio y fin: textos y nombres citados, comentarios, y
   * la apertura y el cierre de un comentario que se lee como consulta (su contenido sí es
   * código). Lo usa el filtro de solo lectura.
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
// La etiqueta sigue las reglas de un nombre sin comillas: también lleva letras fuera de ASCII.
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
// Hay fuentes que no distinguen mayúsculas en el nombre de una marca: `@P1` es `@p1`.
const NAMED_PLACEHOLDER = /[pP]\d+(?![A-Za-z0-9_])/y;
const BLANK = /\s/;

function matchesAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/** Una marca de parámetro de la fuente escrita a mano, fuera de comillas y comentarios. */
function rawPlaceholderAt(text: string, at: number, dialect: SqlDialect): boolean {
  const { parameters } = dialect;
  if (parameters.style === "positional") return text[at] === "?";
  // Pegada a un nombre, la marca es parte del nombre (`precio$1`), no un parámetro.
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

/** Lee el texto con una forma de leer y devuelve lo que importa, en orden. */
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
  // Lo último que queda escrito antes de este punto, sin contar espacios ni comentarios:
  // puede ser un texto entre comillas, un valor, o ninguno de los dos. Un bloque opcional puede
  // entrar o no, así que después de su `]]` valen las dos historias: la que pasa por el bloque
  // y la que se lo salta.
  let lastText = false;
  let lastValue = false;
  let blockText = false;
  let blockValue = false;
  const other = (): void => {
    lastText = false;
    lastValue = false;
  };
  /** Un texto entre comillas simples o dobles empieza en `start`. */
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

  /** Un parámetro dentro de comillas: se anota y se sigue leyendo el texto citado. */
  const quotedReference = (at: number): void => {
    if (text.startsWith("{{", at) && referenceAt(text, at) !== null) {
      problems.push({ problem: "parameter_in_quotes", at });
    }
  };

  /** Recorre un texto citado desde su apertura. Devuelve dónde sigue la lectura. */
  const quoted = (start: number, openLength: number, close: string, backslash: boolean) => {
    let at = start + openLength;
    while (at < n) {
      if (backslash && text[at] === "\\") {
        at += 2;
        continue;
      }
      if (text.startsWith(close, at)) {
        // Una sola comilla repetida es la comilla escrita; una de tres no se repite.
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

  /** Recorre un texto que termina en `close`, sin escapes. */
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

  /** Dos guiones que, en esta lectura, abren un comentario. No anota nada. */
  const opensDashComment = (at: number): boolean => {
    if (!text.startsWith("--", at)) return false;
    if (!profile.strictDashComments) return true;
    const next = text.charCodeAt(at + 2);
    return Number.isNaN(next) || next <= 32;
  };

  const dashComment = (at: number): boolean => {
    if (opensDashComment(at)) return true;
    // Lo que el motor pone o quita queda separado por un espacio de lo que tiene al lado: con
    // una marca pegada a los dos guiones, ese espacio los volvería comentario.
    if (text.startsWith("--", at) && markAt(at + 2)) {
      problems.push({ problem: "ambiguous_quoting", at: at + 2 });
    }
    return false;
  };

  /**
   * Dónde sigue un texto que terminó en `from`: la comilla que abre su trozo siguiente, o -1 si
   * no sigue. Sigue si entre los dos trozos solo hay espacios y comentarios de línea, y al menos
   * un salto de línea.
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
        // Cada trozo que sigue lleva los escapes del primero. Lo que hay entre los trozos son
        // espacios y comentarios: nada de eso es código.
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
      // Una comilla doble es un nombre citado en el dialecto que cita con ella, y un texto en
      // los demás: cada uno se lee con su escape.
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

// ── El análisis ────────────────────────────────────────────────────────────────────────

/**
 * Devuelve la función que da línea y columna de una posición del texto. Anota una sola vez
 * dónde empieza cada línea: una consulta con miles de problemas no relee el texto por cada uno.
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
    // La última línea que empieza en `at` o antes.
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

/** Línea y columna de una posición del texto. */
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

/** La primera posición donde dos lecturas no encuentran lo mismo, o null si coinciden. */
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
 * Revisa que ninguna otra lectura posible entienda distinto el texto, y que en ninguna un valor
 * quede junto a un texto entre comillas. Devuelve dónde, o null.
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
 * Lee el texto de una consulta con las reglas de su dialecto. Lanza `validation_failed`
 * (motivo `invalid_template`) con cada problema y dónde está. El texto es de quien escribe la
 * consulta: los problemas lo ubican por línea y columna, sin repetirlo.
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

  // Sin parámetros propios de la fuente, toda otra lectura posible tiene que coincidir.
  if (problems.length === 0 && dialect.parameters.style === "inline") {
    const ambiguous = ambiguity(text, dialect, base);
    if (ambiguous !== null) problems.push({ problem: ambiguous.problem, ...at(ambiguous.at) });
  }

  const references = base.marks.filter((mark) => mark.kind === "reference").length;
  if (references > TEMPLATE_MAX_REFERENCES) {
    // Con marcas de más no se sigue: armar las partes de un texto así es trabajo perdido.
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
