/**
 * El filtro de solo lectura: la tercera capa, después de la credencial (la prueba de conexión
 * avisa si puede escribir) y de la sesión (el conector la abre en modo lectura donde la fuente
 * lo permite). Es una red contra errores, no la garantía: una función de la fuente que escribe
 * (`nextval`, una función propia) pasa por aquí sin que el filtro lo sepa.
 *
 * Acepta una sola sentencia que empieza con `select`, `with` o `values` (con paréntesis antes,
 * si quiere) y que no trae ninguna de las palabras que hacen escribir a una lectura: un `with`
 * que borra, un `select ... into` que crea una tabla, una cláusula que toma candados de filas
 * (`for update`, `for no key update`, `for share`, `for key share`, con o sin `of`, `nowait` o
 * `skip locked`). Las busca en toda la sentencia, también dentro de una subconsulta o de un
 * `with`, y nunca dentro de un texto, un nombre citado o un comentario.
 *
 * Mira el esqueleto de la consulta (`PreparedQuery.skeleton`): el texto final sin ningún valor
 * adentro. Lo lee con cada forma de leer comillas y comentarios que el texto activa, igual que
 * el analizador, y rechaza si alguna encuentra un problema: lo que una fuente lee como
 * comentario, otra puede leerlo como consulta (`/*! ... *\/`). El costo de eso es un rechazo de
 * más, que quien escribe arregla: `--delete` sin espacio es un comentario para unas fuentes y
 * no para otras; `-- delete`, para todas.
 *
 * Además rechaza las funciones con que una lectura llega al servidor: leer o listar archivos,
 * abrir conexiones o correr un texto como consulta (`SERVER_ACCESS_NAMES`, ADR 0234). Estas se
 * buscan en el texto entero, también dentro de un texto, un nombre citado o un comentario. No es
 * la garantía: la da la cuenta, y el conector de Postgres no consulta con una que llegue a los
 * archivos.
 *
 * "Una sola sentencia" depende de la fuente, y el dialecto lo declara (`statementSeparator`). Si
 * hace falta un punto y coma (`semicolon`), basta con no dejar pasar ninguno seguido de algo. Si
 * no hace falta (`optional`), `select 1 drop table t` son dos sentencias: ahí el filtro rechaza
 * además las palabras que abren una sentencia.
 */
import type { SqlDialect } from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { dialectProfile, LEX_WORK_LIMIT, lex, profilesFor } from "./template";

/** Con qué puede empezar una lectura. */
export const READ_START_WORDS = ["select", "with", "values"] as const;

/**
 * Palabras que hacen escribir a una sentencia que empieza como lectura. Lo demás que escribe
 * (`drop`, `create`, `grant`) solo puede venir en otra sentencia, y eso ya se rechaza. `update`
 * cubre también `for update` y `for no key update`, y `lock`, el `lock in share mode` de otras
 * fuentes.
 */
export const WRITE_WORDS = [
  "insert",
  "update",
  "delete",
  "merge",
  "upsert",
  "into",
  "lock",
] as const;

/**
 * Palabras que abren una sentencia que no es una lectura. Solo cuentan en una fuente que separa
 * las sentencias sin punto y coma (`statementSeparator: "optional"`): ahí, una de estas en medio
 * de una lectura empieza otra sentencia. Donde hace falta el punto y coma no se miran, y una
 * columna puede llamarse así.
 *
 * Es una red, no la garantía: qué palabras abren una sentencia depende de cada fuente, y un
 * segundo `select` no se puede distinguir de una subconsulta sin leer el SQL entero. El conector
 * de una fuente así suma aquí las suyas, con su prueba. No está `fetch`: en esas fuentes cierra
 * una lectura (`offset ... fetch next ... rows only`).
 */
export const STATEMENT_START_WORDS = [
  "alter",
  "backup",
  "begin",
  "break",
  "bulk",
  "call",
  "checkpoint",
  "close",
  "commit",
  "continue",
  "create",
  "dbcc",
  "deallocate",
  "declare",
  "deny",
  "disable",
  "drop",
  "enable",
  "exec",
  "execute",
  "goto",
  "grant",
  "if",
  "kill",
  "open",
  "print",
  "raiserror",
  "readtext",
  "reconfigure",
  "restore",
  "return",
  "revert",
  "revoke",
  "rollback",
  "save",
  "set",
  "setuser",
  "shutdown",
  "throw",
  "truncate",
  "updatetext",
  "use",
  "waitfor",
  "while",
  "writetext",
] as const;

/**
 * La palabra que dice que una cláusula toma candados de filas aunque no esté en `WRITE_WORDS`:
 * `share`, en `for share` y `for key share`. Sola no se rechaza, porque es un nombre de columna
 * frecuente ("participación"); se rechaza detrás de `for` o de `for key`, con nada más que
 * espacios o comentarios al medio. Una fuente que guarda los candados de filas en la tabla
 * misma escribe al tomarlos: por eso es, para el filtro, una palabra que escribe.
 */
export const ROW_LOCK_WORD = "share";

/**
 * Funciones con que una lectura llega al servidor de la fuente (ADR 0234): leen o listan sus
 * archivos, abren conexiones desde él, o corren como consulta un texto que se puede armar
 * mientras corre (y así esconder cualquiera de las anteriores). Una palabra entera, sin importar
 * mayúsculas. Los nombres que terminan en `*` valen por su principio.
 */
export const SERVER_ACCESS_NAMES = [
  "pg_read_file",
  "pg_read_binary_file",
  "pg_read_file_old",
  "pg_stat_file",
  "pg_ls_*",
  "pg_file_*",
  "pg_logdir_ls",
  "pg_hba_file_rules",
  "pg_ident_file_mappings",
  "pg_show_all_file_settings",
  "lo_import",
  "lo_export",
  "dblink",
  "dblink_*",
  "query_to_xml",
  "query_to_xmlschema",
  "query_to_xml_and_xmlschema",
  "ts_stat",
  "ts_rewrite",
] as const;

export type ReadOnlyProblemCode =
  /** No empieza con una de las palabras de lectura. */
  | "not_a_read"
  /**
   * Trae más de una sentencia: un punto y coma seguido de algo o, en una fuente que no lo pide,
   * una palabra que abre otra sentencia (va en `word`).
   */
  | "multiple_statements"
  /** Trae una palabra que escribe, o una cláusula que toma candados de filas. */
  | "write_word"
  /**
   * Nombra una función que llega al servidor (`SERVER_ACCESS_NAMES`), o un nombre escrito con
   * códigos (`U&"…"`), que la podría esconder.
   */
  | "server_access"
  /** Es demasiado largo para leerlo de todas las formas. */
  | "too_complex";

export interface ReadOnlyProblem {
  readonly problem: ReadOnlyProblemCode;
  /** La palabra, tal como la escribió quien escribió la consulta. Nunca es un valor. */
  readonly word?: string;
}

/** Tope del largo de una palabra en un problema. */
const WORD_MAX_LENGTH = 64;
const WORD = /[A-Za-z0-9_$\u0080-￿]+/g;
/** Pegada a uno de estos, una palabra es parte de un nombre o una variable, no una orden. */
const NAME_GLUE = new Set([".", "@", ":", "$"]);
const READ_START = new Set<string>(READ_START_WORDS);
const WRITE = new Set<string>(WRITE_WORDS);
const STATEMENT_START = new Set<string>(STATEMENT_START_WORDS);

/** El texto con cada trozo que no es código cambiado por un espacio. */
function codeView(text: string, hidden: readonly number[]): string {
  let out = "";
  let from = 0;
  for (let index = 0; index < hidden.length; index += 2) {
    const start = hidden[index] ?? from;
    const end = hidden[index + 1] ?? start;
    out += `${text.slice(from, start)} `;
    from = end;
  }
  return out + text.slice(from);
}

const shown = (word: string) => word.slice(0, WORD_MAX_LENGTH);

/** Una palabra del código, con dónde está y si es parte de un nombre. */
interface CodeWord {
  readonly lower: string;
  readonly start: number;
  readonly end: number;
  readonly namePart: boolean;
}

/**
 * Lo que puede separar dos palabras de una cláusula: espacios y caracteres de control. Hay fuentes
 * que leen un carácter de control como un espacio; contarlo aquí solo puede rechazar de más.
 */
const BLANK_ONLY = /^[\s\p{Cc}]+$/u;

/** Las dos palabras van seguidas, con nada más que espacios al medio (un comentario ya lo es). */
const adjacent = (code: string, first: CodeWord, second: CodeWord) =>
  BLANK_ONLY.test(code.slice(first.end, second.start));

/**
 * `for` como orden y no como nombre. Pegado a un número cuenta igual (`1for`, `1.for`): hay
 * fuentes que leen el número y después la palabra, como con las palabras que escriben.
 */
const isForWord = (word: CodeWord) =>
  word.lower === "for"
    ? !word.namePart
    : !NAME_START.test(word.lower) && word.lower.endsWith("for");

/** `share` cierra una cláusula de candados: va detrás de `for` o de `for key`. */
function closesRowLock(code: string, share: CodeWord, words: readonly CodeWord[]): boolean {
  if (share.lower !== ROW_LOCK_WORD || share.namePart) return false;
  const previous = words.at(-1);
  if (previous === undefined || !adjacent(code, previous, share)) return false;
  if (isForWord(previous)) return true;
  const beforeKey = words.at(-2);
  return (
    previous.lower === "key" &&
    !previous.namePart &&
    beforeKey !== undefined &&
    adjacent(code, beforeKey, previous) &&
    isForWord(beforeKey)
  );
}

function problemsIn(code: string, statementWords: boolean): ReadOnlyProblem[] {
  const problems: ReadOnlyProblem[] = [];
  const end = code.indexOf(";");
  if (end !== -1 && /[^\s;]/.test(code.slice(end))) {
    problems.push({ problem: "multiple_statements" });
  }
  const first = /^[\s(]*([A-Za-z0-9_$\u0080-￿]*)/.exec(code)?.[1] ?? "";
  if (!READ_START.has(first.toLowerCase())) {
    problems.push(
      first === "" ? { problem: "not_a_read" } : { problem: "not_a_read", word: shown(first) },
    );
  }
  const words: CodeWord[] = [];
  for (const match of code.matchAll(WORD)) {
    const word = match[0].toLowerCase();
    const current: CodeWord = {
      lower: word,
      start: match.index,
      end: match.index + match[0].length,
      namePart: isNamePart(code, match.index),
    };
    if (WRITE.has(word)) {
      if (!current.namePart) {
        problems.push({ problem: "write_word", word: shown(match[0]) });
      }
    } else if (!NAME_START.test(word) && WRITE_WORDS.some((write) => word.endsWith(write))) {
      // `1into`: hay fuentes que leen el número y después la palabra.
      problems.push({ problem: "write_word", word: shown(match[0]) });
    } else if (closesRowLock(code, current, words)) {
      problems.push({ problem: "write_word", word: shown(match[0]) });
    } else if (statementWords && opensStatement(current)) {
      problems.push({ problem: "multiple_statements", word: shown(match[0]) });
    }
    words.push(current);
  }
  return problems;
}

/**
 * La palabra abre una sentencia. Pegada a un número cuenta igual (`1drop`, `1.drop`): hay fuentes
 * que leen el número y después la palabra, como con las palabras que escriben.
 */
function opensStatement(word: CodeWord): boolean {
  if (STATEMENT_START.has(word.lower)) return !word.namePart;
  return (
    !NAME_START.test(word.lower) &&
    STATEMENT_START_WORDS.some((start) => word.lower.endsWith(start))
  );
}

/** Con qué empieza un nombre. Lo que empieza con un dígito o con `$` puede ser un número. */
const NAME_START = /^[a-z_\u0080-\uffff]/;
const WORD_CHAR = /[A-Za-z0-9_$\u0080-\uffff]/;

/**
 * Dice si la palabra que empieza en `at` va pegada a algo que la hace parte de un nombre. Un
 * punto después de un número no cuenta: en `1.into` hay fuentes que leen el número `1.` y
 * después la palabra.
 */
function isNamePart(code: string, at: number): boolean {
  const before = code[at - 1] ?? " ";
  if (!NAME_GLUE.has(before)) return false;
  if (before !== ".") return true;
  let start = at - 1;
  while (start > 0 && WORD_CHAR.test(code[start - 1] ?? "")) start -= 1;
  const owner = code.slice(start, at - 1);
  return owner === "" || NAME_START.test(owner.toLowerCase());
}

const SERVER_WHOLE = new Set<string>(SERVER_ACCESS_NAMES.filter((name) => !name.endsWith("*")));
const SERVER_STARTS = SERVER_ACCESS_NAMES.filter((name) => name.endsWith("*")).map((name) =>
  name.slice(0, -1),
);
/** `U&"…"`: un nombre citado con códigos, donde `pg\005Fread_file` es `pg_read_file`. */
const CODED_NAME = /(?<![A-Za-z0-9_$\u0080-\uffff])[uU]&"/;

/**
 * Las funciones que llegan al servidor, en el texto entero: un nombre citado las puede nombrar, y
 * dentro de un texto o un comentario no hace falta distinguirlas. Delante de la palabra se quita
 * un número pegado (`1lo_export`), que hay fuentes que leen aparte.
 */
function serverAccessProblems(sql: string): ReadOnlyProblem[] {
  const problems: ReadOnlyProblem[] = [];
  for (const [written] of sql.matchAll(WORD)) {
    const word = written.toLowerCase().replace(/^[0-9$]+/, "");
    if (SERVER_WHOLE.has(word) || SERVER_STARTS.some((start) => word.startsWith(start))) {
      problems.push({ problem: "server_access", word: shown(written) });
    }
  }
  if (CODED_NAME.test(sql)) problems.push({ problem: "server_access", word: 'U&"' });
  return problems;
}

/** Los problemas del texto como consulta de solo lectura, sin repetir. Vacío si pasa. */
export function readOnlyProblems(sql: string, dialect: SqlDialect): ReadOnlyProblem[] {
  const profiles = profilesFor(sql, dialectProfile(dialect));
  if (profiles.length * Math.max(sql.length, 1) > LEX_WORK_LIMIT) {
    return [{ problem: "too_complex" }];
  }
  const statementWords = dialect.statementSeparator === "optional";
  const found = new Map<string, ReadOnlyProblem>();
  const add = (problem: ReadOnlyProblem) =>
    found.set(`${problem.problem}:${problem.word?.toLowerCase() ?? ""}`, problem);
  for (const profile of profiles) {
    const code = codeView(sql, lex(sql, dialect, profile).hidden);
    problemsIn(code, statementWords).forEach(add);
  }
  serverAccessProblems(sql).forEach(add);
  return [...found.values()];
}

/** Tope de problemas en el error. */
const MAX_PROBLEMS = 20;

/**
 * Corta con `validation_failed` (motivo `not_read_only`) si el texto no es una sola sentencia
 * de lectura. Recibe el esqueleto, nunca el texto con valores.
 */
export function assertReadOnly(skeleton: string, dialect: SqlDialect): void {
  const problems = readOnlyProblems(skeleton, dialect);
  if (problems.length === 0) return;
  throw new AppError("validation_failed", "The query must be a single statement that only reads", {
    details: { reason: "not_read_only", problems: problems.slice(0, MAX_PROBLEMS) },
  });
}
