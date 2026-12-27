/**
 * Leer el texto de una fórmula (ADR 0228, punto 1). `parseFormula` lee lo que escribe una persona y
 * `printFormula` lo vuelve a escribir desde la estructura guardada. Leer lo escrito devuelve
 * siempre la misma estructura.
 *
 * Se escribe igual en todos los países: punto decimal, coma entre argumentos y nombres de función
 * en inglés. No revisa que lo nombrado exista ni que los tipos calcen: eso es de `check.ts`.
 */
import { FORMULA_NAMES, FORMULA_OPERATORS, isCut } from "./catalog";
import {
  FORMULA_MAX_DEPTH,
  FORMULA_MAX_NODES,
  FORMULA_MAX_TEXT,
  FORMULA_VARIABLE_PATTERN,
  type FormulaNode,
  type FormulaPath,
  type FormulaProblem,
  type FormulaProblemReason,
  fitsFormulaLimits,
  formulaPointer,
  formulaProblem,
  letterCount,
} from "./nodes";
import { fitsFormulaText, formulaSchema } from "./schema";

/**
 * Cuánto puede anidarse el texto: es lo que hace crecer la pila del que lee. Cada nivel de la
 * estructura se escribe a lo más con un paréntesis propio, así que el doble alcanza para todo lo que
 * escribe `printFormula`. Los niveles se miran después, en la estructura.
 */
const MAX_OPEN = 2 * FORMULA_MAX_DEPTH;

/**
 * Qué es un nombre suelto. En un modelo, `[venta]` es una medida, una columna va con su tabla y un
 * corte (`TOTAL([venta], [zona])`) es una dimensión, que se guarda como una columna sin tabla. En
 * un dataset o un widget, dentro de un resumen o en un corte es siempre una columna; fuera, es la
 * medida que se llame así y, si no hay, la columna.
 */
export type FormulaNaming =
  | { readonly kind: "model" }
  | { readonly kind: "dataset"; readonly isMeasure: (name: string) => boolean };

export type FormulaSpan = readonly [from: number, to: number];
export type ParsedFormula =
  | {
      readonly ok: true;
      readonly formula: FormulaNode;
      /** Dónde está cada nodo en el texto, por su ruta: para marcar un problema en su lugar. */
      readonly spans: ReadonlyMap<string, FormulaSpan>;
    }
  | { readonly ok: false; readonly problem: FormulaProblem; readonly at: number };

type TokenKind = "number" | "text" | "name" | "variable" | "word" | "sign" | "end";
interface Token {
  readonly kind: TokenKind;
  readonly value: string;
  readonly from: number;
  readonly to: number;
}

class FormulaTextError extends Error {
  constructor(
    readonly at: number,
    readonly reason: FormulaProblemReason,
    readonly params: FormulaProblem["params"],
  ) {
    super(reason);
  }
}
const syntax = (at: number, expected: string) =>
  new FormulaTextError(at, "syntax", { at, expected });

const TOKEN =
  /(?<number>\d+(?:\.\d+)?)|"(?<text>(?:[^"]|"")*)"|\[(?<name>(?:[^\]]|\]\])+)\]|@(?<variable>[a-z][a-z0-9_]*)|(?<word>[A-Za-z][A-Za-z0-9_]*)|(?<sign><>|<=|>=|[-+*/&=<>(),.])/y;
const SPACE = /\s*/y;

function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  for (;;) {
    SPACE.lastIndex = at;
    at += SPACE.exec(text)?.[0].length ?? 0;
    if (at >= text.length) break;
    TOKEN.lastIndex = at;
    const match = TOKEN.exec(text);
    if (!match) throw syntax(at, "formula");
    const [kind, value] = Object.entries(match.groups ?? {}).find(([, v]) => v !== undefined) ?? [];
    if (kind === undefined || value === undefined) throw syntax(at, "formula");
    tokens.push({ kind: kind as TokenKind, value, from: at, to: at + match[0].length });
    at += match[0].length;
  }
  tokens.push({ kind: "end", value: "", from: text.length, to: text.length });
  return tokens;
}

/** Un nodo con su lugar en el texto, mientras se lee. */
interface Placed {
  readonly node: FormulaNode;
  readonly span: FormulaSpan;
  readonly args: readonly Placed[];
}

class Reader {
  private at = 0;
  private nodes = 0;
  /** Dentro de un resumen o en un corte de `TOTAL`: ahí un nombre suelto es una columna. */
  private inColumns = false;
  private inCut = false;
  constructor(
    private readonly tokens: readonly Token[],
    private readonly naming: FormulaNaming,
  ) {}

  read(): Placed {
    const all = this.expression(0, 1);
    if (this.peek().kind !== "end") throw syntax(this.peek().from, "operator");
    return all;
  }

  private peek(ahead = 0): Token {
    const token = this.tokens[Math.min(this.at + ahead, this.tokens.length - 1)];
    if (!token) throw syntax(0, "formula");
    return token;
  }
  private take(): Token {
    const token = this.peek();
    this.at += 1;
    return token;
  }
  private isSign(value: string, ahead = 0): boolean {
    const token = this.peek(ahead);
    return token.kind === "sign" && token.value === value;
  }
  private expect(sign: string): Token {
    if (!this.isSign(sign)) throw syntax(this.peek().from, sign);
    return this.take();
  }
  private placed(node: FormulaNode, span: FormulaSpan, args: readonly Placed[] = []): Placed {
    this.nodes += 1;
    if (this.nodes > FORMULA_MAX_NODES) {
      throw new FormulaTextError(span[0], "too_large", {
        what: "nodes",
        maximum: FORMULA_MAX_NODES,
      });
    }
    return { node, span, args };
  }
  private call(fn: string, args: readonly Placed[], span: FormulaSpan): Placed {
    return this.placed({ kind: "call", fn, args: args.map((arg) => arg.node) }, span, args);
  }

  /** `depth` cuenta paréntesis, signos y argumentos abiertos. */
  private expression(power: number, depth: number): Placed {
    let left = this.operand(depth);
    for (;;) {
      const token = this.peek();
      const operator = token.kind === "sign" ? FORMULA_OPERATORS.get(token.value) : undefined;
      if (!operator || operator.power <= power) return left;
      this.take();
      const right = this.expression(operator.power, depth + 1);
      left = this.call(operator.fn, [left, right], [left.span[0], right.span[1]]);
      // `1 < 2 < 3` no dice lo que parece.
      const next = this.peek();
      if (operator.power === 1 && FORMULA_OPERATORS.get(next.value)?.power === 1) {
        if (next.kind === "sign") throw syntax(next.from, "AND");
      }
    }
  }

  private operand(depth: number): Placed {
    if (depth > MAX_OPEN) {
      throw new FormulaTextError(this.peek().from, "too_large", {
        what: "depth",
        maximum: FORMULA_MAX_DEPTH,
      });
    }
    const token = this.take();
    const span: FormulaSpan = [token.from, token.to];
    switch (token.kind) {
      case "number": {
        const value = token.value.replace(/^0+(?=\d)/, "");
        const type = value.includes(".") ? "decimal" : "integer";
        return this.placed({ kind: "value", type, value }, span);
      }
      case "text":
        return this.placed(
          { kind: "value", type: "text", value: token.value.replaceAll('""', '"') },
          span,
        );
      case "name":
        return this.named(token);
      case "variable":
        if (!FORMULA_VARIABLE_PATTERN.test(token.value)) throw syntax(token.from, "variable");
        return this.placed({ kind: "variable", name: token.value }, span);
      case "word":
        return this.word(token, depth);
      case "sign":
        if (token.value === "(") {
          const inside = this.expression(0, depth + 1);
          const close = this.expect(")");
          return { ...inside, span: [token.from, close.to] };
        }
        if (token.value === "-") {
          const inside = this.operand(depth + 1);
          return this.call("negate", [inside], [token.from, inside.span[1]]);
        }
        throw syntax(token.from, "value");
      case "end":
        throw syntax(token.from, "value");
    }
  }

  private named(token: Token): Placed {
    const first = token.value.replaceAll("]]", "]");
    if (this.isSign(".") && this.peek(1).kind === "name") {
      this.take();
      const second = this.take();
      return this.placed(
        { kind: "column", table: first, name: second.value.replaceAll("]]", "]") },
        [token.from, second.to],
      );
    }
    const measure =
      this.naming.kind === "model" ? !this.inCut : !this.inColumns && this.naming.isMeasure(first);
    return this.placed({ kind: measure ? "measure" : "column", name: first }, [
      token.from,
      token.to,
    ]);
  }

  private word(token: Token, depth: number): Placed {
    const word = token.value.toUpperCase();
    if (word === "TRUE" || word === "FALSE") {
      return this.placed({ kind: "value", type: "boolean", value: word === "TRUE" }, [
        token.from,
        token.to,
      ]);
    }
    const fn = FORMULA_NAMES.get(word);
    if (!fn) {
      throw new FormulaTextError(token.from, "unknown_function", { name: token.value });
    }
    this.expect("(");
    const args: Placed[] = [];
    if (!this.isSign(")")) {
      do {
        const rule = fn.args[args.length];
        const [outside, outsideCut] = [this.inColumns, this.inCut];
        this.inCut = isCut(fn, args.length);
        this.inColumns = outside || fn.use === "summary" || this.inCut;
        const arg = this.expression(0, depth + 1);
        [this.inColumns, this.inCut] = [outside, outsideCut];
        args.push(rule === "table" ? this.asTable(arg) : arg);
      } while (this.isSign(",") && this.take());
    }
    const close = this.expect(")");
    return this.call(fn.id, args, [token.from, close.to]);
  }

  /** En `COUNTROWS([ventas])`, de un modelo, el nombre es una tabla. */
  private asTable(arg: Placed): Placed {
    if (this.naming.kind !== "model" || arg.node.kind !== "measure") return arg;
    return { ...arg, node: { kind: "table", name: arg.node.name } };
  }
}

export function parseFormula(text: string, naming: FormulaNaming): ParsedFormula {
  const failed = (at: number, problem: FormulaProblem): ParsedFormula => ({
    ok: false,
    problem,
    at,
  });
  const tooLong = (at: number) =>
    failed(at, formulaProblem([], "too_large", { what: "text", maximum: FORMULA_MAX_TEXT }));
  if (letterCount(text) > FORMULA_MAX_TEXT) return tooLong(FORMULA_MAX_TEXT);
  try {
    const all = new Reader(tokensOf(text), naming).read();
    // Una suma larga (`a + b + c …`) también tiene niveles: la mira el mismo tope que lo guardado.
    if (!fitsFormulaLimits(all.node)) {
      return failed(
        0,
        formulaProblem([], "too_large", { what: "depth", maximum: FORMULA_MAX_DEPTH }),
      );
    }
    // Sin espacios cabía y con los suyos no: lo que se guarda es lo que se vuelve a escribir.
    if (!fitsFormulaText(all.node)) return tooLong(0);
    // Lo que se escribió tiene que poder guardarse: el esquema es uno solo.
    if (!formulaSchema.safeParse(all.node).success) {
      return failed(0, formulaProblem([], "syntax", { at: 0, expected: "formula" }));
    }
    const spans = new Map<string, FormulaSpan>();
    const place = (placed: Placed, path: FormulaPath): void => {
      spans.set(formulaPointer(path), placed.span);
      placed.args.forEach((arg, i) => {
        place(arg, [...path, i]);
      });
    };
    place(all, []);
    return { ok: true, formula: all.node, spans };
  } catch (error) {
    if (!(error instanceof FormulaTextError)) throw error;
    return failed(error.at, formulaProblem([], error.reason, error.params));
  }
}
