/**
 * Autocompletado del editor de consultas, como función pura: recibe el texto, la posición del
 * cursor y lo que el dataset ya declara, y devuelve qué ofrecer. El editor (CodeMirror) solo
 * pinta el resultado, así que esto se prueba sin navegador.
 *
 * Qué ofrece:
 * - dentro de `{{ ... }}`: los parámetros declarados y las variables del contexto, cada una
 *   completa (`user.email`): `{{user}}` sola no existe para el motor de consultas;
 * - en el resto del código: las columnas del último resultado medido y las palabras de SQL.
 * Dentro de un texto entre comillas o de un comentario no ofrece nada.
 *
 * El catálogo de la conexión (tarea 31) entra aparte, porque se pide a la red: `catalogNeedAt` dice
 * qué nombres hacen falta en el cursor (tablas después de `FROM` o `JOIN`, columnas de las tablas
 * que la consulta ya nombra) y `catalogCompletions` los vuelve opciones con lo que respondió el
 * servidor. Las dos son puras. Lo que el servidor no entrega (quien no ve toda la conexión) no se
 * ofrece: aquí no hay otra fuente de nombres.
 */
import { RESERVED_PARAMETER_NAMES } from "@mixto/core";

export type CompletionKind = "parameter" | "variable" | "column" | "keyword" | "table";

export interface Completion {
  /** Lo que se ve en la lista. */
  label: string;
  kind: CompletionKind;
  /** Lo que se escribe al elegirla (puede incluir el cierre `}}`). */
  insert: string;
  /** El tipo del parámetro o de la columna, para mostrarlo al lado. */
  detail?: string;
}

export interface CompletionResult {
  /** Desde dónde se reemplaza (la palabra que se está escribiendo). */
  from: number;
  to: number;
  options: Completion[];
}

export interface CompletionSources {
  parameters: readonly { name: string; type: string }[];
  columns: readonly { name: string; type: string }[];
}

/** Palabras de SQL que se ofrecen. Son las comunes a casi todas las fuentes. */
export const SQL_KEYWORDS: readonly string[] = [
  "ALL",
  "AND",
  "AS",
  "ASC",
  "AVG",
  "BETWEEN",
  "BY",
  "CASE",
  "COUNT",
  "DESC",
  "DISTINCT",
  "ELSE",
  "END",
  "FROM",
  "FULL",
  "GROUP",
  "HAVING",
  "IN",
  "INNER",
  "IS",
  "JOIN",
  "LEFT",
  "LIKE",
  "LIMIT",
  "MAX",
  "MIN",
  "NOT",
  "NULL",
  "OFFSET",
  "ON",
  "OR",
  "ORDER",
  "OUTER",
  "OVER",
  "PARTITION",
  "RIGHT",
  "SELECT",
  "SUM",
  "THEN",
  "UNION",
  "WHEN",
  "WHERE",
  "WITH",
];

/**
 * Las variables que el servidor llena en cada consulta, como se escriben dentro de `{{ }}`. Son
 * las del motor de consultas (ADR 0030): una raíz sola (`{{user}}`) o con otra parte
 * (`{{user.otra}}`) es un error allá, así que aquí se ofrece siempre la variable completa.
 * Cuando el motor esté en `main`, esta lista se lee de su paquete.
 */
export const CONTEXT_VARIABLES: readonly string[] = [
  "now",
  "user.email",
  "user.groups",
  "workspace.timezone",
];

/** Tope de opciones que se devuelven a la vez. */
export const MAX_COMPLETIONS = 40;

export type TextContext = "code" | "string" | "comment";

/** ¿Qué hay en la posición `pos`: código, un texto entre comillas o un comentario? */
export function textContextAt(text: string, pos: number): TextContext {
  let state: TextContext = "code";
  let quote = "";
  let i = 0;
  const end = Math.min(pos, text.length);
  let lineComment = false;
  while (i < end) {
    const ch = text.charAt(i);
    const next = text.charAt(i + 1);
    if (state === "comment") {
      if (lineComment ? ch === "\n" : ch === "*" && next === "/") {
        state = "code";
        i += lineComment ? 1 : 2;
        continue;
      }
      i += 1;
    } else if (state === "string") {
      if (ch === quote) {
        // Una comilla doble seguida de otra es una comilla dentro del texto.
        if (next === quote) {
          i += 2;
          continue;
        }
        state = "code";
      }
      i += 1;
    } else if (ch === "-" && next === "-") {
      state = "comment";
      lineComment = true;
      i += 2;
    } else if (ch === "/" && next === "*") {
      state = "comment";
      lineComment = false;
      i += 2;
    } else if (ch === "'" || ch === '"' || ch === "`") {
      state = "string";
      quote = ch;
      i += 1;
    } else {
      i += 1;
    }
  }
  return state;
}

const PLACEHOLDER_OPEN = /\{\{\s*([a-z0-9_]*)$/;
/** `{{nombre.` con una parte a medias: así se usa un rango de fechas. */
const PART_OPEN = /\{\{\s*([a-z][a-z0-9_]*)\.([a-z_]*)$/;
const RANGE_PARTS = ["from", "to"] as const;
const WORD_BEFORE = /[A-Za-z_][A-Za-z0-9_]*$/;

function byLabel(a: Completion, b: Completion): number {
  return a.label.localeCompare(b.label);
}

function startsWith(label: string, prefix: string): boolean {
  return label.toLowerCase().startsWith(prefix.toLowerCase());
}

export function completionsAt(
  text: string,
  cursor: number,
  sources: CompletionSources,
): CompletionResult | null {
  if (textContextAt(text, cursor) !== "code") return null;
  const before = text.slice(0, cursor);
  const after = text.slice(cursor);

  // Si el cierre ya está escrito, no se repite.
  const closing = after.startsWith("}}") ? "" : "}}";

  const part = PART_OPEN.exec(before);
  if (part) {
    const [, name = "", prefix = ""] = part;
    const reserved: readonly string[] = RESERVED_PARAMETER_NAMES;
    let options: Completion[];
    if (reserved.includes(name)) {
      // `{{user.`: las partes de esa variable del contexto.
      options = CONTEXT_VARIABLES.filter((v) => v.startsWith(`${name}.`))
        .map((v) => v.slice(name.length + 1))
        .filter((x) => startsWith(x, prefix))
        .map((x) => ({ label: x, kind: "variable" as const, insert: `${x}${closing}` }));
    } else {
      const range = sources.parameters.find((p) => p.name === name && p.type === "date_range");
      if (!range) return null;
      options = RANGE_PARTS.filter((x) => startsWith(x, prefix)).map((x) => ({
        label: x,
        kind: "parameter" as const,
        insert: `${x}${closing}`,
        detail: range.type,
      }));
    }
    return options.length > 0 ? { from: cursor - prefix.length, to: cursor, options } : null;
  }

  const placeholder = PLACEHOLDER_OPEN.exec(before);
  if (placeholder) {
    const prefix = placeholder[1] ?? "";
    // Un rango de fechas se usa por sus dos extremos: se ofrece cada uno, no el nombre solo.
    const declared: Completion[] = sources.parameters
      .flatMap((p) =>
        p.type === "date_range"
          ? RANGE_PARTS.map((x) => ({ name: `${p.name}.${x}`, type: p.type, base: p.name }))
          : [{ name: p.name, type: p.type, base: p.name }],
      )
      .filter((p) => startsWith(p.name, prefix) || startsWith(p.base, prefix))
      .map((p) => ({
        label: p.name,
        kind: "parameter" as const,
        insert: `${p.name}${closing}`,
        detail: p.type,
      }))
      .sort(byLabel);
    const context: Completion[] = CONTEXT_VARIABLES.filter((name) => startsWith(name, prefix)).map(
      (name) => ({ label: name, kind: "variable" as const, insert: `${name}${closing}` }),
    );
    const options = [...declared, ...context.sort(byLabel)].slice(0, MAX_COMPLETIONS);
    return options.length > 0 ? { from: cursor - prefix.length, to: cursor, options } : null;
  }

  const word = WORD_BEFORE.exec(before)?.[0];
  if (!word) return null;
  const columns: Completion[] = sources.columns
    .filter((c) => startsWith(c.name, word) && c.name !== word)
    .map((c) => ({ label: c.name, kind: "column" as const, insert: c.name, detail: c.type }))
    .sort(byLabel);
  const upper = word === word.toUpperCase();
  const keywords: Completion[] = SQL_KEYWORDS.filter(
    (k) => startsWith(k, word) && k.toLowerCase() !== word.toLowerCase(),
  ).map((k) => ({
    label: k,
    kind: "keyword" as const,
    insert: upper || word.length === 0 ? k : k.toLowerCase(),
  }));
  const options = [...columns, ...keywords].slice(0, MAX_COMPLETIONS);
  return options.length > 0 ? { from: cursor - word.length, to: cursor, options } : null;
}

// ── El catálogo de la conexión ─────────────────────────────────────────────────────────────────

/** Una tabla que ofrece el catálogo: su ruta, de lo general a lo particular. */
export interface CatalogTableHint {
  path: readonly string[];
  kind: "table" | "view" | "other";
}

/** Las columnas de una tabla del catálogo. */
export interface CatalogColumnsHint {
  path: readonly string[];
  columns: readonly { name: string; type: string }[];
}

/** De dónde sale el catálogo: dos preguntas al servidor. Quien no puede verlo recibe listas vacías. */
export interface CatalogLookup {
  tables(query: string): Promise<readonly CatalogTableHint[]>;
  columns(paths: readonly (readonly string[])[]): Promise<readonly CatalogColumnsHint[]>;
}

/** Una tabla que la consulta nombra después de `FROM` o `JOIN`, con su alias si lo trae. */
export interface TableRef {
  path: string[];
  alias: string | null;
}

export type CatalogNeed =
  | { kind: "tables"; query: string; from: number; to: number }
  | {
      kind: "columns";
      /** Lo que se escribió antes del punto (`p.`), o `null` si no hay. */
      qualifier: string | null;
      prefix: string;
      from: number;
      to: number;
      refs: TableRef[];
    };

const IDENT = '(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)';
const DOTTED = `${IDENT}(?:\\s*\\.\\s*${IDENT})*`;
const TABLE_REF = new RegExp(
  `\\b(?:from|join)\\s+(${DOTTED})(?:\\s+(?:as\\s+)?([A-Za-z_][A-Za-z0-9_$]*))?`,
  "gi",
);
const TABLE_TYPING = /\b(?:from|join)\s+([A-Za-z0-9_$".]*)$/i;
const QUALIFIED = /(?:^|[^A-Za-z0-9_$."])("[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\.([A-Za-z0-9_$]*)$/;
const NOT_AN_ALIAS = new Set([
  ...SQL_KEYWORDS.map((k) => k.toLowerCase()),
  "cross",
  "natural",
  "using",
  "lateral",
  "returning",
  "window",
]);

const unquote = (name: string): string =>
  name.startsWith('"') && name.endsWith('"') ? name.slice(1, -1) : name;

/**
 * El texto con los comentarios y los textos entre comillas simples o invertidas borrados (mismo
 * largo), para buscar solo en lo que es código. Lo que va entre comillas dobles se conserva: es un
 * nombre. Una pasada, sin volver a leer desde el principio.
 */
function codeOnly(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    const next = text.charAt(i + 1);
    if (ch === "-" && next === "-") {
      const end = text.indexOf("\n", i);
      const stop = end === -1 ? text.length : end;
      out += " ".repeat(stop - i);
      i = stop;
    } else if (ch === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += " ".repeat(stop - i);
      i = stop;
    } else if (ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < text.length) {
        if (text.charAt(j) === ch) {
          if (text.charAt(j + 1) === ch) j += 2;
          else break;
        } else j += 1;
      }
      const stop = Math.min(text.length, j + 1);
      out += " ".repeat(stop - i);
      i = stop;
    } else if (ch === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text.charAt(j) === '"') {
          if (text.charAt(j + 1) === '"') j += 2;
          else break;
        } else j += 1;
      }
      const stop = Math.min(text.length, j + 1);
      out += text.slice(i, stop);
      i = stop;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

/** Las tablas que nombra la consulta después de `FROM` y `JOIN`. No ve las de una lista con comas. */
export function tableRefsIn(text: string): TableRef[] {
  const refs: TableRef[] = [];
  for (const match of codeOnly(text).matchAll(TABLE_REF)) {
    const [, dotted = "", alias] = match;
    const path = dotted
      .split(".")
      .map((part) => unquote(part.trim()))
      .filter((part) => part !== "");
    if (path.length === 0) continue;
    const named = alias !== undefined && !NOT_AN_ALIAS.has(alias.toLowerCase());
    refs.push({ path, alias: named ? alias : null });
  }
  return refs;
}

/** Qué nombres del catálogo hacen falta en el cursor, o `null` si ahí no se ofrece ninguno. */
export function catalogNeedAt(text: string, cursor: number): CatalogNeed | null {
  if (textContextAt(text, cursor) !== "code") return null;
  const before = codeOnly(text.slice(0, cursor));
  // Dentro de `{{ }}` mandan los parámetros, no el catálogo.
  if (PLACEHOLDER_OPEN.test(before) || PART_OPEN.test(before)) return null;
  const typing = TABLE_TYPING.exec(before);
  if (typing) {
    const typed = typing[1] ?? "";
    return {
      kind: "tables",
      query: typed.replaceAll('"', ""),
      from: cursor - typed.length,
      to: cursor,
    };
  }
  const refs = tableRefsIn(text);
  if (refs.length === 0) return null;
  const qualified = QUALIFIED.exec(before);
  if (qualified) {
    const prefix = qualified[2] ?? "";
    return {
      kind: "columns",
      qualifier: unquote(qualified[1] ?? ""),
      prefix,
      from: cursor - prefix.length,
      to: cursor,
      refs,
    };
  }
  const word = WORD_BEFORE.exec(before)?.[0];
  if (!word) return null;
  return {
    kind: "columns",
    qualifier: null,
    prefix: word,
    from: cursor - word.length,
    to: cursor,
    refs,
  };
}

const SIMPLE_NAME = /^[A-Za-z_][A-Za-z0-9_$]*$/;

/** Un nombre de la fuente tal como se escribe: llano si lo es, entre comillas dobles si no. */
export function writeName(name: string): string {
  return SIMPLE_NAME.test(name) ? name : `"${name.replaceAll('"', '""')}"`;
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Las tablas de la consulta a las que se refiere `qualifier`: por su alias, o por su nombre. */
export function refsFor(refs: readonly TableRef[], qualifier: string | null): TableRef[] {
  if (qualifier === null) return [...refs];
  const byAlias = refs.filter((ref) => ref.alias !== null && sameName(ref.alias, qualifier));
  if (byAlias.length > 0) return byAlias;
  return refs.filter(
    (ref) =>
      ref.alias === null &&
      (sameName(ref.path.at(-1) ?? "", qualifier) || sameName(ref.path.join("."), qualifier)),
  );
}

/** Las opciones del catálogo para lo que hace falta en el cursor. `null` si no hay ninguna. */
export function catalogCompletions(
  need: CatalogNeed,
  found: { tables: readonly CatalogTableHint[]; columns: readonly CatalogColumnsHint[] },
): CompletionResult | null {
  let options: Completion[];
  if (need.kind === "tables") {
    options = found.tables.map((table) => {
      const written = table.path.map(writeName).join(".");
      return {
        label: table.path.join("."),
        kind: "table" as const,
        insert: written,
        detail: table.kind,
      };
    });
  } else {
    const wanted = refsFor(need.refs, need.qualifier);
    const seen = new Set<string>();
    options = [];
    for (const ref of wanted) {
      const columns = found.columns.find(
        (c) => c.path.length === ref.path.length && c.path.every((part, i) => part === ref.path[i]),
      );
      for (const column of columns?.columns ?? []) {
        if (!startsWith(column.name, need.prefix) || column.name === need.prefix) continue;
        const key = column.name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        options.push({
          label: column.name,
          kind: "column",
          insert: writeName(column.name),
          detail: `${ref.alias ?? ref.path.at(-1) ?? ""} · ${column.type}`,
        });
      }
    }
    options.sort(byLabel);
  }
  options = options.slice(0, MAX_COMPLETIONS);
  return options.length > 0 ? { from: need.from, to: need.to, options } : null;
}

/**
 * Pregunta al catálogo lo que hace falta en el cursor y arma las opciones. Un fallo del catálogo
 * no ofrece nada y no interrumpe: completar es una ayuda.
 */
export async function completeFromCatalog(
  text: string,
  cursor: number,
  lookup: CatalogLookup,
): Promise<CompletionResult | null> {
  const need = catalogNeedAt(text, cursor);
  if (need === null) return null;
  try {
    if (need.kind === "tables") {
      return catalogCompletions(need, { tables: await lookup.tables(need.query), columns: [] });
    }
    const wanted = refsFor(need.refs, need.qualifier).map((ref) => ref.path);
    if (wanted.length === 0) return null;
    return catalogCompletions(need, { tables: [], columns: await lookup.columns(wanted) });
  } catch {
    return null;
  }
}

/**
 * Junta las opciones del catálogo con las de siempre. Si empiezan en el mismo lugar van las del
 * catálogo primero y sin repetir un nombre; si no, mandan las del catálogo (son las de lo escrito
 * hasta el punto o la tabla).
 */
export function mergeCompletions(
  own: CompletionResult | null,
  catalog: CompletionResult | null,
): CompletionResult | null {
  if (catalog === null) return own;
  if (own === null || own.from !== catalog.from) return catalog;
  const seen = new Set(catalog.options.map((o) => o.label.toLowerCase()));
  const rest = own.options.filter((o) => !seen.has(o.label.toLowerCase()));
  return { ...catalog, options: [...catalog.options, ...rest].slice(0, MAX_COMPLETIONS) };
}
