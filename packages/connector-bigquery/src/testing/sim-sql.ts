/**
 * El poco de SQL que entiende la fuente de mentira: lo que arma la suite de conformidad y lo que
 * el conector manda por su cuenta. Nada más.
 *
 *   SELECT * | <número> [FROM <ruta>] [WHERE <columna> = <valor>] [LIMIT <n>] [;]
 *   SELECT * FROM <ruta> WHERE <valor> < <valor>
 *   DELETE FROM <ruta> WHERE <columna> = <valor>
 *   <sentencia> ; <sentencia> ...   (un guion: `SCRIPT`, sin ejecutar lo que trae)
 *
 * Una ruta son de dos a tres nombres (`conjunto.tabla` o `proyecto.conjunto.tabla`). Un nombre
 * va entre comillas invertidas, con la barra invertida como escape, como lo dice la fuente de
 * verdad, o sin comillas. Un valor es una marca `?`, un texto entre comillas o un número.
 * Todo lo demás es un error de sintaxis, que repite parte de la consulta en su mensaje: así las
 * pruebas ven si el conector deja pasar lo que le mandó a la fuente. Dos sentencias seguidas sin
 * punto y coma también lo son: en la fuente de verdad hace falta.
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

/** Lee un texto o un nombre entre comillas, con la barra invertida como escape. */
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

/** Lo que va después de `WHERE`: una columna igual a un valor, o un valor menor que otro. */
export type SimWhere =
  | { readonly kind: "column"; readonly column: string; readonly value: Operand }
  | { readonly kind: "values"; readonly left: Operand; readonly right: Operand };

export interface SimStatement {
  /** Lo que la fuente diría que es: `SELECT`, `DELETE`... */
  readonly statementType: string;
  readonly select?: { readonly constant: string | undefined };
  /** Ruta de la tabla: nombres de proyecto (si lo trae), conjunto y tabla. */
  readonly table?: readonly string[];
  readonly where?: SimWhere;
  readonly limit?: number;
  /** Cuántas marcas `?` trae. */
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
  // Más de una sentencia es un guion: la fuente de verdad lo dice así en el ensayo (`SCRIPT`),
  // sea lo que sea que traiga adentro. Esta no lo ejecuta; solo cuenta el trabajo.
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
