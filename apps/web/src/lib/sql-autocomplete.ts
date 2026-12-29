/**
 * Query editor autocomplete, as a pure function: it receives the text, the cursor position and what
 * the dataset already declares, and returns what to offer. The editor (CodeMirror) only paints the
 * result, so this is tested without a browser.
 *
 * What it offers:
 * - inside `{{ ... }}`: the declared parameters and the context variables, each one complete
 *   (`user.email`): `{{user}}` alone does not exist for the query engine;
 * - in the rest of the code: the columns of the last measured result and the SQL words. Inside a
 *   text in quotes or a comment it offers nothing.
 *
 * The connection catalog (task 31) comes in separately, because it is asked over the network:
 * `catalogNeedAt` says which names are needed at the cursor (tables after `FROM` or `JOIN`, columns
 * of the tables the query already names) and `catalogCompletions` turns them into options with what
 * the server answered. Both are pure. What the server does not deliver (whoever does not see the
 * whole connection) is not offered: there is no other source of names here.
 */
import { RESERVED_PARAMETER_NAMES } from "@mixto/core";

export type CompletionKind = "parameter" | "variable" | "column" | "keyword" | "table";

export interface Completion {
  /** What is seen in the list. */
  label: string;
  kind: CompletionKind;
  /** What is typed on choosing it (it may include the closing `}}`). */
  insert: string;
  /** The type of the parameter or column, to show it beside. */
  detail?: string;
}

export interface CompletionResult {
  /** From where it is replaced (the word being typed). */
  from: number;
  to: number;
  options: Completion[];
}

export interface CompletionSources {
  parameters: readonly { name: string; type: string }[];
  columns: readonly { name: string; type: string }[];
}

/** SQL words that are offered. They are those common to almost all sources. */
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
 * The variables the server fills in each query, as written inside `{{ }}`. They are those of the
 * query engine (ADR 0030): a root alone (`{{user}}`) or with another part (`{{user.otra}}`) is an
 * error there, so here the whole variable is always offered. When the engine is on `main`, this
 * list is read from its package.
 */
export const CONTEXT_VARIABLES: readonly string[] = [
  "now",
  "user.email",
  "user.groups",
  "workspace.timezone",
];

/** Cap of options returned at once. */
export const MAX_COMPLETIONS = 40;

export type TextContext = "code" | "string" | "comment";

/** What is at position `pos`: code, a text in quotes or a comment? */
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
        // A double quote followed by another is a quote inside the text.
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
/** `{{name.` with a half-written part: this is how a date range is used. */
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

  // If the closing is already written, it is not repeated.
  const closing = after.startsWith("}}") ? "" : "}}";

  const part = PART_OPEN.exec(before);
  if (part) {
    const [, name = "", prefix = ""] = part;
    const reserved: readonly string[] = RESERVED_PARAMETER_NAMES;
    let options: Completion[];
    if (reserved.includes(name)) {
      // `{{user.`: the parts of that context variable.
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
    // A date range is used by its two ends: each one is offered, not the name alone.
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

// ── The connection catalog ─────────────────────────────────────────────────────────────────

/** A table the catalog offers: its path, from the general to the particular. */
export interface CatalogTableHint {
  path: readonly string[];
  kind: "table" | "view" | "other";
}

/** The columns of a catalog table. */
export interface CatalogColumnsHint {
  path: readonly string[];
  columns: readonly { name: string; type: string }[];
}

/**
 * Where the catalog comes from: two questions to the server. Whoever cannot see it gets empty lists.
 */
export interface CatalogLookup {
  tables(query: string): Promise<readonly CatalogTableHint[]>;
  columns(paths: readonly (readonly string[])[]): Promise<readonly CatalogColumnsHint[]>;
}

/** A table the query names after `FROM` or `JOIN`, with its alias if it brings one. */
export interface TableRef {
  path: string[];
  alias: string | null;
}

export type CatalogNeed =
  | { kind: "tables"; query: string; from: number; to: number }
  | {
      kind: "columns";
      /** What was typed before the dot (`p.`), or `null` if there is none. */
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
 * The text with comments and texts in single or back quotes erased (same length), to search only in
 * what is code. What goes in double quotes is kept: it is a name. One pass, without reading from
 * the start again.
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

/** The tables the query names after `FROM` and `JOIN`. It does not see those of a comma list. */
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

/** Which catalog names are needed at the cursor, or `null` if none is offered there. */
export function catalogNeedAt(text: string, cursor: number): CatalogNeed | null {
  if (textContextAt(text, cursor) !== "code") return null;
  const before = codeOnly(text.slice(0, cursor));
  // Inside `{{ }}` the parameters rule, not the catalog.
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

/** A source name as it is written: plain if it is, in double quotes if not. */
export function writeName(name: string): string {
  return SIMPLE_NAME.test(name) ? name : `"${name.replaceAll('"', '""')}"`;
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The query tables `qualifier` refers to: by their alias, or by their name. */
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

/** The catalog options for what is needed at the cursor. `null` if there are none. */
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
 * Asks the catalog what is needed at the cursor and builds the options. A catalog failure offers
 * nothing and does not interrupt: completing is a help.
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
 * Joins the catalog options with the usual ones. If they start at the same place, the catalog ones
 * go first and without repeating a name; if not, the catalog ones rule (they are those of what was
 * typed up to the dot or the table).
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
