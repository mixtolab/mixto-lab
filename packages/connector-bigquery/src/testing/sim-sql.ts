/**
 * The little SQL the fake source understands: what the conformance suite builds and what the
 * connector sends on its own. Nothing more.
 *
 *   SELECT * | <number> [FROM <path>] [WHERE <column> = <value>] [LIMIT <n>] [;]
 *   SELECT * FROM <path> WHERE <value> < <value>
 *   DELETE FROM <path> WHERE <column> = <value>
 *   <statement> ; <statement> ...   (a script: `SCRIPT`, without running what it brings)
 *
 * A path is two to three names (`dataset.table` or `project.dataset.table`). A name goes between
 * backticks, with the backslash as escape, as the real source says it, or without quotes. A value
 * is a `?` placeholder, a quoted text or a number. Everything else is a syntax error, which repeats
 * part of the query in its message: that way the tests see whether the connector lets through what
 * it sent the source. Two statements in a row without a semicolon are one too: in the real source
 * it is needed.
 */

export class SimSqlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SimSqlError";
  }
}

type Token =
  | { readonly kind: "word"; readonly text: string }
  | { readonly kind: "quoted"; readonly text: string }
  | { readonly kind: "string"; readonly text: string }
  | { readonly kind: "number"; readonly text: string }
  | { readonly kind: "symbol"; readonly text: string };

const ESCAPES: Readonly<Record<string, string>> = {
  n: "\n",
  r: "\r",
  t: "\t",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "`": "`",
  "?": "?",
};

/** Reads a text or a quoted name, with the backslash as escape. */
function readQuoted(sql: string, start: number, close: string): { text: string; end: number } {
  let text = "";
  let index = start + 1;
  while (index < sql.length) {
    const char = sql.charAt(index);
    if (char === "\\") {
      const next = sql.charAt(index + 1);
      if (!(next in ESCAPES)) throw new SimSqlError(`Illegal escape sequence: \\${next}`);
      text += ESCAPES[next];
      index += 2;
      continue;
    }
    if (char === close) return { text, end: index + 1 };
    text += char;
    index += 1;
  }
  throw new SimSqlError(`Unclosed string literal at [1:${start + 1}]`);
}

function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < sql.length) {
    const char = sql.charAt(index);
    if (/\s/.test(char)) {
      index += 1;
    } else if (char === "`") {
      const { text, end } = readQuoted(sql, index, "`");
      if (text === "") throw new SimSqlError("Invalid empty identifier");
      tokens.push({ kind: "quoted", text });
      index = end;
    } else if (char === "'" || char === '"') {
      const { text, end } = readQuoted(sql, index, char);
      tokens.push({ kind: "string", text });
      index = end;
    } else if (/[A-Za-z_]/.test(char)) {
      const match = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(sql.slice(index));
      const text = match?.[0] ?? char;
      tokens.push({ kind: "word", text });
      index += text.length;
    } else if (/[0-9]/.test(char)) {
      const text = /^[0-9]+/.exec(sql.slice(index))?.[0] ?? char;
      tokens.push({ kind: "number", text });
      index += text.length;
    } else if ("*.,=<?;()".includes(char)) {
      tokens.push({ kind: "symbol", text: char });
      index += 1;
    } else {
      throw new SimSqlError(`Syntax error: Illegal input character "${char}" at [1:${index + 1}]`);
    }
  }
  return tokens;
}

export type Operand =
  | { readonly kind: "param"; readonly index: number }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "number"; readonly value: string };

/** What goes after `WHERE`: a column equal to a value, or a value less than another. */
export type SimWhere =
  | { readonly kind: "column"; readonly column: string; readonly value: Operand }
  | { readonly kind: "values"; readonly left: Operand; readonly right: Operand };

export interface SimStatement {
  /** What the source would say it is: `SELECT`, `DELETE`... */
  readonly statementType: string;
  readonly select?: { readonly constant: string | undefined };
  /** Table path: names of project (if it brings it), dataset and table. */
  readonly table?: readonly string[];
  readonly where?: SimWhere;
  readonly limit?: number;
  /** How many `?` placeholders it brings. */
  readonly paramCount: number;
}

class Reader {
  private position = 0;
  paramCount = 0;
  constructor(
    private readonly tokens: readonly Token[],
    private readonly sql: string,
  ) {}

  peek(): Token | undefined {
    return this.tokens[this.position];
  }

  next(): Token | undefined {
    const token = this.tokens[this.position];
    this.position += 1;
    return token;
  }

  fail(): never {
    const token = this.peek();
    const shown = token === undefined ? "end of script" : `"${token.text}"`;
    throw new SimSqlError(`Syntax error: Unexpected ${shown} in: ${this.sql}`);
  }

  keyword(word: string): boolean {
    const token = this.peek();
    if (token?.kind === "word" && token.text.toUpperCase() === word) {
      this.position += 1;
      return true;
    }
    return false;
  }

  expectKeyword(word: string): void {
    if (!this.keyword(word)) this.fail();
  }

  symbol(text: string): boolean {
    const token = this.peek();
    if (token?.kind === "symbol" && token.text === text) {
      this.position += 1;
      return true;
    }
    return false;
  }

  name(): string {
    const token = this.next();
    if (token?.kind === "quoted" || token?.kind === "word") return token.text;
    this.position -= 1;
    return this.fail();
  }

  path(): string[] {
    const parts = [this.name()];
    while (this.symbol(".")) parts.push(this.name());
    if (parts.length < 2 || parts.length > 3) this.fail();
    return parts;
  }

  operand(): Operand {
    const token = this.next();
    if (token?.kind === "string") return { kind: "text", value: token.text };
    if (token?.kind === "number") return { kind: "number", value: token.text };
    if (token?.kind === "symbol" && token.text === "?") {
      this.paramCount += 1;
      return { kind: "param", index: this.paramCount - 1 };
    }
    this.position -= 1;
    return this.fail();
  }

  where(): SimWhere {
    const first = this.peek();
    if (first?.kind === "quoted" || first?.kind === "word") {
      const column = this.name();
      if (!this.symbol("=")) this.fail();
      return { kind: "column", column, value: this.operand() };
    }
    const left = this.operand();
    if (!this.symbol("<")) this.fail();
    return { kind: "values", left, right: this.operand() };
  }

  end(): void {
    this.symbol(";");
    if (this.peek() !== undefined) this.fail();
  }
}

export function parseSimSql(sql: string): SimStatement {
  const tokens = tokenize(sql);
  // More than one statement is a script: the real source says so in the dry run (`SCRIPT`),
  // whatever it brings inside. This one does not run it; it only counts the job.
  const end = tokens.findIndex((token) => token.kind === "symbol" && token.text === ";");
  if (end !== -1 && end < tokens.length - 1) {
    const marks = tokens.filter((token) => token.kind === "symbol" && token.text === "?");
    return { statementType: "SCRIPT", paramCount: marks.length };
  }
  const reader: Reader = new Reader(tokens, sql);
  if (reader.keyword("SELECT")) {
    let constant: string | undefined;
    if (!reader.symbol("*")) {
      const token = reader.next();
      if (token === undefined || token.kind !== "number") reader.fail();
      constant = token.text;
    }
    let table: string[] | undefined;
    let where: SimWhere | undefined;
    let limit: number | undefined;
    if (reader.keyword("FROM")) {
      table = reader.path();
      if (reader.keyword("WHERE")) where = reader.where();
      if (reader.keyword("LIMIT")) {
        const token = reader.next();
        if (token === undefined || token.kind !== "number") reader.fail();
        limit = Number(token.text);
      }
    } else if (constant === undefined) {
      reader.fail();
    }
    reader.end();
    return {
      statementType: "SELECT",
      select: { constant },
      ...(table === undefined ? {} : { table }),
      ...(where === undefined ? {} : { where }),
      ...(limit === undefined ? {} : { limit }),
      paramCount: reader.paramCount,
    };
  }
  if (reader.keyword("DELETE")) {
    reader.expectKeyword("FROM");
    const table = reader.path();
    reader.expectKeyword("WHERE");
    const where = reader.where();
    reader.end();
    return { statementType: "DELETE", table, where, paramCount: reader.paramCount };
  }
  return reader.fail();
}
