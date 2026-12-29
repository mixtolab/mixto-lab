/**
 * The read-only filter: the third layer, after the credential (the connection test warns if it can
 * write) and the session (the connector opens it in read mode where the source allows it). It is a
 * net against mistakes, not the guarantee: a source function that writes (`nextval`, a function of
 * its own) goes through here without the filter knowing.
 *
 * It accepts a single statement that starts with `select`, `with` or `values` (with parentheses
 * before, if wished) and that brings none of the words that make a read write: a `with` that
 * deletes, a `select ... into` that creates a table, a clause that takes row locks (`for update`,
 * `for no key update`, `for share`, `for key share`, with or without `of`, `nowait` or
 * `skip locked`). It looks for them in the whole statement, also inside a subquery or a `with`, and
 * never inside a text, a quoted name or a comment.
 *
 * It looks at the skeleton of the query (`PreparedQuery.skeleton`): the final text without any
 * value inside. It reads it with each way of reading quotes and comments the text activates, like
 * the parser, and rejects if any finds a problem: what one source reads as a comment, another may
 * read as a query (`/*! ... *\/`). The cost of that is an extra rejection, which whoever writes
 * fixes: `--delete` without a space is a comment for some sources and not for others; `-- delete`,
 * for all.
 *
 * It also rejects the functions with which a read reaches the server: reading or listing files,
 * opening connections or running a text as a query (`SERVER_ACCESS_NAMES`, ADR 0234). These are
 * searched for in the whole text, also inside a text, a quoted name or a comment. It is not the
 * guarantee: the account gives it, and the Postgres connector does not query with one that reaches
 * the files.
 *
 * "A single statement" depends on the source, and the dialect declares it (`statementSeparator`).
 * If a semicolon is needed (`semicolon`), it is enough to let none followed by something through.
 * If it is not needed (`optional`), `select 1 drop table t` are two statements: there the filter
 * also rejects the words that open a statement.
 */
import type { SqlDialect } from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { dialectProfile, LEX_WORK_LIMIT, lex, profilesFor } from "./template";

/** What a read may start with. */
export const READ_START_WORDS = ["select", "with", "values"] as const;

/**
 * Words that make a statement that starts as a read write. The rest of what writes (`drop`,
 * `create`, `grant`) can only come in another statement, and that is already rejected. `update`
 * also covers `for update` and `for no key update`, and `lock`, the `lock in share mode` of other
 * sources.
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
 * Words that open a statement that is not a read. They only count in a source that separates
 * statements without a semicolon (`statementSeparator: "optional"`): there, one of these in the
 * middle of a read starts another statement. Where the semicolon is needed they are not looked at,
 * and a column can be called that.
 *
 * It is a net, not the guarantee: which words open a statement depends on each source, and a second
 * `select` cannot be told from a subquery without reading the whole SQL. The connector of such a
 * source adds its own here, with its test. `fetch` is not there: in those sources it closes a read
 * (`offset ... fetch next ... rows only`).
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
 * The word that says a clause takes row locks although it is not in `WRITE_WORDS`: `share`, in
 * `for share` and `for key share`. Alone it is not rejected, because it is a frequent column name
 * (a share of a total); it is rejected behind `for` or `for key`, with nothing but spaces or
 * comments in between. A source that keeps row locks in the table itself writes on taking them:
 * that is why it is, for the filter, a word that writes.
 */
export const ROW_LOCK_WORD = "share";

/**
 * Functions with which a read reaches the source server (ADR 0234): they read or list its files,
 * open connections from it, or run as a query a text that can be built while running (and so hide
 * any of the previous ones). A whole word, regardless of case. Names ending in `*` hold by their
 * beginning.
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
  /** It does not start with one of the read words. */
  | "not_a_read"
  /**
   * It brings more than one statement: a semicolon followed by something or, in a source that does
   * not ask for it, a word that opens another statement (it goes in `word`).
   */
  | "multiple_statements"
  /** It brings a word that writes, or a clause that takes row locks. */
  | "write_word"
  /**
   * It names a function that reaches the server (`SERVER_ACCESS_NAMES`), or a name written with
   * codes (`U&"…"`), which could hide it.
   */
  | "server_access"
  /** It is too long to read it in all the ways. */
  | "too_complex";

export interface ReadOnlyProblem {
  readonly problem: ReadOnlyProblemCode;
  /** The word, as whoever wrote the query wrote it. It is never a value. */
  readonly word?: string;
}

/** Cap of the length of a word in a problem. */
const WORD_MAX_LENGTH = 64;
const WORD = /[A-Za-z0-9_$\u0080-￿]+/g;
/** Stuck to one of these, a word is part of a name or a variable, not a command. */
const NAME_GLUE = new Set([".", "@", ":", "$"]);
const READ_START = new Set<string>(READ_START_WORDS);
const WRITE = new Set<string>(WRITE_WORDS);
const STATEMENT_START = new Set<string>(STATEMENT_START_WORDS);

/** The text with each piece that is not code changed to a space. */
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

/** A word of the code, with where it is and whether it is part of a name. */
interface CodeWord {
  readonly lower: string;
  readonly start: number;
  readonly end: number;
  readonly namePart: boolean;
}

/**
 * What can separate two words of a clause: spaces and control characters. There are sources that
 * read a control character as a space; counting it here can only reject too much.
 */
const BLANK_ONLY = /^[\s\p{Cc}]+$/u;

/**
 * The two words go one after the other, with nothing but spaces in between (a comment already is
 * one).
 */
const adjacent = (code: string, first: CodeWord, second: CodeWord) =>
  BLANK_ONLY.test(code.slice(first.end, second.start));

/**
 * `for` as a command and not as a name. Stuck to a number it counts the same (`1for`, `1.for`):
 * there are sources that read the number and then the word, as with the words that write.
 */
const isForWord = (word: CodeWord) =>
  word.lower === "for"
    ? !word.namePart
    : !NAME_START.test(word.lower) && word.lower.endsWith("for");

/** `share` closes a locking clause: it goes behind `for` or `for key`. */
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
      // `1into`: there are sources that read the number and then the word.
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
 * The word opens a statement. Stuck to a number it counts the same (`1drop`, `1.drop`): there are
 * sources that read the number and then the word, as with the words that write.
 */
function opensStatement(word: CodeWord): boolean {
  if (STATEMENT_START.has(word.lower)) return !word.namePart;
  return (
    !NAME_START.test(word.lower) &&
    STATEMENT_START_WORDS.some((start) => word.lower.endsWith(start))
  );
}

/** What a name starts with. What starts with a digit or with `$` may be a number. */
const NAME_START = /^[a-z_\u0080-\uffff]/;
const WORD_CHAR = /[A-Za-z0-9_$\u0080-\uffff]/;

/**
 * Says whether the word starting at `at` is stuck to something that makes it part of a name. A dot
 * after a number does not count: in `1.into` there are sources that read the number `1.` and then
 * the word.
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
/** `U&"…"`: a name quoted with codes, where `pg\005Fread_file` is `pg_read_file`. */
const CODED_NAME = /(?<![A-Za-z0-9_$\u0080-\uffff])[uU]&"/;

/**
 * The functions that reach the server, in the whole text: a quoted name can name them, and inside a
 * text or a comment there is no need to tell them apart. In front of the word a stuck number is
 * removed (`1lo_export`), since there are sources that read it apart.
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

/** The problems of the text as a read-only query, without repeating. Empty if it passes. */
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

/** Cap of problems in the error. */
const MAX_PROBLEMS = 20;

/**
 * It cuts with `validation_failed` (reason `not_read_only`) if the text is not a single read
 * statement. It receives the skeleton, never the text with values.
 */
export function assertReadOnly(skeleton: string, dialect: SqlDialect): void {
  const problems = readOnlyProblems(skeleton, dialect);
  if (problems.length === 0) return;
  throw new AppError("validation_failed", "The query must be a single statement that only reads", {
    details: { reason: "not_read_only", problems: problems.slice(0, MAX_PROBLEMS) },
  });
}
