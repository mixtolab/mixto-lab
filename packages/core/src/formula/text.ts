/**
 * Reading the text of a formula (ADR 0228, point 1). `parseFormula` reads what a person writes and
 * `printFormula` writes it again from the stored structure. Reading what was written always returns
 * the same structure.
 *
 * It is written the same in every country: decimal point, comma between arguments and function
 * names in English. It does not check that what is named exists or that the types fit: that belongs
 * to `check.ts`.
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
 * How deeply the text can nest: it is what makes the reader's stack grow. Each level of the
 * structure is written with at most one parenthesis of its own, so double is enough for everything
 * `printFormula` writes. The levels are checked afterwards, in the structure.
 */
const MAX_OPEN = 2 * FORMULA_MAX_DEPTH;

/**
 * What a bare name is. In a model, `[venta]` is a measure, a column goes with its table and a cut
 * (`TOTAL([venta], [zona])`) is a dimension, which is stored as a column without a table. In a
 * dataset or a widget, inside a summary or in a cut it is always a column; outside, it is the
 * measure with that name and, if there is none, the column.
 */
export type FormulaNaming =
  | { readonly kind: "model" }
  | { readonly kind: "dataset"; readonly isMeasure: (name: string) => boolean };

export type FormulaSpan = readonly [from: number, to: number];
export type ParsedFormula =
  | {
      readonly ok: true;
      readonly formula: FormulaNode;
      /** Where each node is in the text, by its path: to mark a problem in its place. */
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

/** A node with its place in the text, while it is read. */
interface Placed {
  readonly node: FormulaNode;
  readonly span: FormulaSpan;
  readonly args: readonly Placed[];
}

class Reader {
  private at = 0;
  private nodes = 0;
  /** Inside a summary or in a `TOTAL` cut: there a bare name is a column. */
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

  /** `depth` counts open parentheses, signs and arguments. */
  private expression(power: number, depth: number): Placed {
    let left = this.operand(depth);
    for (;;) {
      const token = this.peek();
      const operator = token.kind === "sign" ? FORMULA_OPERATORS.get(token.value) : undefined;
      if (!operator || operator.power <= power) return left;
      this.take();
      const right = this.expression(operator.power, depth + 1);
      left = this.call(operator.fn, [left, right], [left.span[0], right.span[1]]);
      // `1 < 2 < 3` does not say what it looks like.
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

  /** In `COUNTROWS([ventas])`, of a model, the name is a table. */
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
    // A long sum (`a + b + c …`) also has levels: the same cap as what is stored looks at it.
    if (!fitsFormulaLimits(all.node)) {
      return failed(
        0,
        formulaProblem([], "too_large", { what: "depth", maximum: FORMULA_MAX_DEPTH }),
      );
    }
    // It fit without spaces and with its own it does not: what is stored is what gets written
    // again.
    if (!fitsFormulaText(all.node)) return tooLong(0);
    // What was written has to be storable: there is only one schema.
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
