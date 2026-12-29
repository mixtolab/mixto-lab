/**
 * Una fórmula escrita para la fuente (ADR 0228, puntos 3 y 9): las cuentas por fila y los resúmenes.
 * Lo que va entre totales lo calcula siempre el servidor.
 *
 * Vive aquí, y no en el motor de consultas, porque la conformidad de cada conector la corre contra
 * el cálculo del servidor. Con entrada propia (`@mixto/connectors/formula`): quien no usa fórmulas,
 * como cada hilo que arma un gráfico, no carga su catálogo.
 *
 * Lo que entra al texto: las plantillas del conector, los nombres de columna que escribe quien
 * llama, y números enteros armados aquí. Todo valor de la fórmula viaja como parámetro.
 */
import { AppError } from "@mixto/core";
import {
  compileFormula,
  FORMULA_FUNCTIONS,
  FORMULA_MAX_EXPANDED_NODES,
  FORMULA_MAX_RESULT_TEXT,
  type FormulaCallNode,
  type FormulaColumnNode,
  type FormulaKind,
  type FormulaNode,
  type FormulaSettings,
  type FormulaType,
  type FormulaValue,
  writeValue,
} from "@mixto/core/formula";
import { comparedSql } from "./column-sql";
import type { ParamType } from "./connector";
import {
  FORMULA_OPERATIONS,
  type FormulaOperation,
  type FormulaValueType,
  type SqlDialect,
} from "./manifest";
import type { CommonValue } from "./values";

/** Un valor que viaja como parámetro. El mismo objeto es el mismo parámetro. */
export interface FormulaParameter {
  readonly type: ParamType;
  readonly value: CommonValue;
}
/** Un trozo de consulta: el texto y sus valores, en el orden en que aparecen. */
export type SqlFragment = readonly (string | FormulaParameter)[];

/** Lo que dice de sí una columna `datetime`: si trae instantes u horas de reloj. */
export type FormulaDatetime = "instant" | "clock";

/**
 * Una columna, ya leída como la entregaría el conector: un nombre, no una cuenta. Va con el de su
 * tabla (`f."precio"`), que no puede ser `q1`, `q2`…: así nada de lo que se arma aquí la tapa.
 */
export interface FormulaColumnSql {
  readonly sql: string;
  /** Solo de una `datetime`. Sin saberlo, la fórmula no se puede calcular en la fuente. */
  readonly datetime?: FormulaDatetime | undefined;
}

export interface FormulaSqlOptions {
  readonly dialect: SqlDialect;
  /** Lo que entregó `checkFormula` sobre esta misma fórmula. */
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
  readonly column: (node: FormulaColumnNode) => FormulaColumnSql;
  /** El valor de una variable de página, como lo entrega `readValue`. */
  readonly variable?: (name: string) => FormulaValue;
  readonly settings: FormulaSettings;
  /** El nombre de la zona de `settings.zone`: la fuente la calcula por su cuenta. */
  readonly timezone: string;
}

/**
 * Qué no puede calcular la fuente: una operación que no declara, una fecha que no se sabe leer, un
 * número escrito que no cabe en ella, o una fórmula que escrita queda demasiado grande.
 */
export type FormulaNotInSource = FormulaOperation | "datetime" | "zone" | "digits" | "size";

/**
 * Cuántas partes se escriben, como mucho. Una fórmula desplegada no pasa de 2.000 nodos; el aviso de
 * sus vacíos nombra una misma parte en varios lugares y, con condiciones dentro de condiciones, escrita
 * entera crecería sin fin. El servidor la calcula una sola vez por fila.
 */
const MOST_PARTS = 5 * FORMULA_MAX_EXPANDED_NODES;

export function formulaNotInSource(what: FormulaNotInSource): AppError {
  return new AppError("validation_failed", "The source cannot calculate this formula", {
    details: { reason: "formula_not_in_source", operation: what },
  });
}

/** El texto con sus marcas. `write` recibe cada valor en el orden en que va en el texto. */
export function writeFragment(
  fragment: SqlFragment,
  write: (parameter: FormulaParameter) => string,
): string {
  return fragment.map((piece) => (typeof piece === "string" ? piece : write(piece))).join("");
}

// ── Las piezas ─────────────────────────────────────────────────────────────────────────

interface Sql {
  readonly pieces: SqlFragment;
  /** Un nombre, un valor o un entero: se puede repetir sin que la consulta crezca. */
  readonly short: boolean;
  /** Cuántos `SELECT` hay uno dentro de otro. Solo los traen las plantillas. */
  readonly nested: number;
  /** De una condición escrita como un número igual a 1, el número: así no hay que escribirla dos veces. */
  readonly decided?: Sql;
  /** De una condición que se escribió a partir de su valor, el valor. */
  readonly value?: Sql;
}
const word = (text: string): Sql => ({ pieces: [text], short: true, nested: 0 });
const sql = (...parts: readonly (string | Sql)[]): Sql => ({
  pieces: parts.flatMap((part) => (typeof part === "string" ? [part] : part.pieces)),
  short: false,
  nested: Math.max(0, ...parts.map((part) => (typeof part === "string" ? 0 : part.nested))),
});
const list = (parts: readonly Sql[], separator: string): Sql =>
  sql(...parts.flatMap((part, i) => (i === 0 ? [part] : [separator, part])));

const isNumber = (type: FormulaType) =>
  type === "integer" || type === "decimal" || type === "float";
/** Lo que se escribe como una condición. Lo demás que es lógico (`IF`, `IFEMPTY`) sale de sus ramas. */
const CONDITIONS: ReadonlySet<string> = new Set([
  ...["equal", "not_equal", "less", "less_or_equal", "greater", "greater_or_equal"],
  ...["in", "and", "or", "not", "isempty", "contains", "startswith"],
]);
const SIGNS: Readonly<Record<string, string>> = {
  add: "+",
  subtract: "-",
  multiply: "*",
  equal: "=",
  not_equal: "<>",
  less: "<",
  less_or_equal: "<=",
  greater: ">",
  greater_or_equal: ">=",
};

/** De qué tipo es lo que llega a cada hueco: la fuente puede tener que decirlo para nombrarlo (`once`). */
const SLOT_TYPES: Readonly<Record<FormulaOperation, readonly FormulaValueType[]>> = {
  exact: ["decimal"],
  float: ["decimal"],
  fifteen: ["float"],
  text: ["text"],
  divide: ["float", "float"],
  // Los suyos no se nombran: es la que nombra.
  once: [],
  barrier: [],
  fits: ["decimal"],
  multiply: ["decimal", "decimal"],
  short_float: ["float"],
  condition: ["boolean"],
  // Una condición no se puede nombrar: su texto se repite (`flag`).
  flag: [],
  round: ["decimal", "integer"],
  floor: ["decimal"],
  ceiling: ["decimal"],
  truncate: ["decimal"],
  whole: ["decimal"],
  concat: ["text", "text"],
  trim: ["text"],
  length: ["text"],
  left: ["text", "integer"],
  right: ["text", "integer"],
  mid: ["text", "integer", "integer"],
  upper: ["text"],
  lower: ["text"],
  contains: ["text", "text"],
  starts_with: ["text", "text"],
  replace: ["text", "text", "text"],
  too_long: ["decimal"],
  instant_clock: ["datetime", "text"],
  clock_date: ["datetime"],
  clock_hour: ["datetime"],
  year: ["date"],
  quarter: ["date"],
  month: ["date"],
  day: ["date"],
  weekday: ["date", "integer"],
  make_date: ["decimal", "decimal", "decimal"],
  week_start: ["date", "integer"],
  month_start: ["date"],
  quarter_start: ["date"],
  year_start: ["date"],
  add_days: ["date", "integer"],
  add_months: ["date", "integer"],
  diff_days: ["date", "date"],
  diff_weeks: ["date", "date", "integer"],
  diff_months: ["date", "date"],
  diff_quarters: ["date", "date"],
  diff_years: ["date", "date"],
};

/** Una parte que se puede escribir más de una vez, y de qué es. */
interface Part {
  readonly arg: Sql;
  readonly type: FormulaValueType;
  readonly repeats: boolean;
}

/** Dentro de cuántos `SELECT` queda cada hueco de una plantilla, y cuántos escribe ella. */
function selectsIn(template: string): { readonly own: number; readonly slots: readonly number[] } {
  const slots: number[] = [];
  // Por cada paréntesis abierto, si adentro empezó un `SELECT`.
  const open: boolean[] = [];
  let own = 0;
  for (const [piece, slot] of template.matchAll(/'[^']*'|\{(\d)\}|[()]|\bSELECT\b/gi)) {
    if (piece === "(") open.push(false);
    else if (piece === ")") open.pop();
    else if (slot !== undefined) {
      const depth = open.filter(Boolean).length;
      slots[Number(slot)] = Math.max(slots[Number(slot)] ?? 0, depth);
    } else if (!piece.startsWith("'") && open.length > 0) {
      open[open.length - 1] = true;
      own = Math.max(own, open.filter(Boolean).length);
    }
  }
  return { own, slots };
}

/** Lo más que puede medir un texto en una fuente: contar más letras que eso da lo mismo. */
const MOST_LETTERS = 1_000_000_000;
/** Más que los días y los meses que hay entre los años 0001 y 9999. */
const MOST_DAYS = 4_000_000;
const MOST_MONTHS = 120_000;

class Emitter {
  private aliases = 0;
  private parts = 0;
  private readonly selects = new Map<string, ReturnType<typeof selectsIn>>();
  constructor(private readonly options: FormulaSqlOptions) {}

  // ── Plantillas ──

  apply(operation: FormulaOperation, ...args: readonly Sql[]): Sql {
    const template = this.options.dialect.formulas?.[operation];
    if (template === undefined) throw formulaNotInSource(operation);
    if (args.length !== FORMULA_OPERATIONS[operation]) {
      throw new AppError("internal", "A formula operation has the wrong number of slots");
    }
    return this.fill(template, args, SLOT_TYPES[operation]);
  }

  private fill(template: string, args: readonly Sql[], types: readonly FormulaValueType[]): Sql {
    const parts = template.split(/\{(\d)\}/);
    const times = (i: number) => parts.filter((part, at) => at % 2 === 1 && Number(part) === i);
    return this.once(
      args.map((arg, i) => {
        const type = types[i];
        return { arg, type: type ?? "text", repeats: type !== undefined && times(i).length > 1 };
      }),
      (ready) => ({
        ...sql(...parts.map((part, at) => (at % 2 === 0 ? part : (ready[Number(part)] ?? part)))),
        nested: this.nestedIn(template, ready),
      }),
    );
  }

  /**
   * Cuántos `SELECT` quedan uno dentro de otro al llenar la plantilla. Si solos ya pasan lo que la fuente
   * admite, no se escribe. Los de la consulta que va alrededor los cuenta quien la arma, con el texto entero.
   */
  private nestedIn(template: string, args: readonly Sql[]): number {
    let found = this.selects.get(template);
    if (found === undefined) {
      found = selectsIn(template);
      this.selects.set(template, found);
    }
    const { own, slots } = found;
    const nested = Math.max(own, ...args.map((arg, i) => (slots[i] ?? 0) + arg.nested));
    const { nestedSelects } = this.options.dialect;
    if (nestedSelects !== undefined && nested > nestedSelects) {
      throw formulaNotInSource("size");
    }
    return nested;
  }

  /** Lo que se escribe más de una vez y no es corto se calcula una vez y se nombra. */
  private once(args: readonly Part[], body: (ready: readonly Sql[]) => Sql): Sql {
    const { formulas, valueTypes } = this.options.dialect;
    if (formulas === undefined) throw formulaNotInSource("once");
    const named: { readonly value: Sql; readonly alias: string; readonly type: string }[] = [];
    const ready = args.map(({ arg, type, repeats }) => {
      if (arg.short || !repeats) return arg;
      this.aliases += 1;
      const alias = `q${this.aliases}`;
      // Si hay que decir el tipo, el valor ya va siendo de ese tipo: una columna de precisión simple se
      // guardaría con las cifras con que se muestra, y no con el número que es.
      const value = type === "float" && valueTypes !== undefined ? this.apply("float", arg) : arg;
      named.push({ value, alias, type: valueTypes?.[type] ?? "" });
      return word(`${alias}.v`);
    });
    return named.reduceRight(
      (inside, { value, alias, type }) =>
        this.fill(formulas.once, [value, inside, word(alias), word(type)], SLOT_TYPES.once),
      body(ready),
    );
  }

  // ── Nodos ──

  private typeOf(node: FormulaNode): FormulaType {
    const kind = this.options.kinds.get(node);
    if (!kind) throw new AppError("internal", "The formula was not checked before writing it");
    return kind.type;
  }

  /** Lo que no depende de la fila lo calcula el servidor: es un valor más. */
  private constant(node: FormulaNode): FormulaValue | undefined {
    const { kinds, settings, variable } = this.options;
    if (kinds.get(node)?.level !== "value") return undefined;
    return compileFormula<null>(node, {
      kinds,
      settings,
      division: "float",
      leaf: (leaf) => {
        if (leaf.kind !== "variable") return null;
        const value = variable?.(leaf.name) ?? null;
        return () => value;
      },
    })(null);
  }

  /** ¿Una condición no es un valor en esta fuente? Entonces cada una se escribe donde puede ir. */
  private get flags(): boolean {
    return this.options.dialect.formulas?.flag !== undefined;
  }

  /**
   * Un valor. `summed`: es parte de una suma exacta más larga, que mira al final si cabe.
   */
  emit(node: FormulaNode, summed = false): Sql {
    const written = this.write(node, summed);
    if (!this.flags || !this.isCondition(node)) return written;
    const { decided, value } = written;
    if (value !== undefined) return value;
    const flag =
      decided === undefined
        ? this.apply("flag", written)
        : this.once([{ arg: decided, type: "decimal", repeats: true }], ([value = decided]) =>
            this.apply("flag", sql("(", value, " = 1)")),
          );
    // Su texto va dos veces: una condición dentro de un valor dentro de otra condición crecería sin fin.
    if (flag.pieces.length > MOST_PARTS) throw formulaNotInSource("size");
    return flag;
  }

  /** Una condición: lo que va en un `WHEN`, un `AND` o un `NOT`. */
  private test(node: FormulaNode): Sql {
    const written = this.write(node);
    if (!this.flags || this.isCondition(node)) return written;
    return this.apply("condition", written);
  }

  /**
   * Una condición que escribe la fuente. Nombrar sus partes pide un `SELECT`, y si una condición no es un valor
   * no puede salir de ahí: sale su valor, y la condición se arma afuera.
   */
  private question(operation: "contains" | "starts_with", ...args: readonly Sql[]): Sql {
    if (!this.flags || args.every(({ short }) => short)) return this.apply(operation, ...args);
    const value = this.once(
      args.map((arg) => ({ arg, type: "text", repeats: true })),
      (ready) => this.apply("flag", this.apply(operation, ...ready)),
    );
    return { ...this.apply("condition", value), value };
  }

  /** Si `write` da una condición y no un valor. */
  private isCondition(node: FormulaNode): boolean {
    return (
      node.kind === "call" &&
      CONDITIONS.has(node.fn) &&
      this.options.kinds.get(node)?.level !== "value"
    );
  }

  private write(node: FormulaNode, summed = false): Sql {
    this.parts += 1;
    if (this.parts > MOST_PARTS) throw formulaNotInSource("size");
    const type = this.typeOf(node);
    const constant = this.constant(node);
    if (constant !== undefined) return this.value(writeValue(constant, type), type);
    switch (node.kind) {
      case "column": {
        const column = word(this.options.column(node).sql);
        if (type === "integer") return this.apply("exact", column);
        if (type === "decimal") return this.fits(column);
        const converts =
          type === "boolean" &&
          !this.flags &&
          this.options.dialect.formulas?.condition !== undefined;
        return converts ? this.apply("condition", column) : column;
      }
      case "call":
        return this.call(node, type, summed);
      default:
        throw new AppError("internal", "A part of the formula has no value in the source");
    }
  }

  private value(value: CommonValue, type: FormulaType): Sql {
    if (type === "json" || type === "binary") throw new AppError("internal", "Not a formula value");
    if (type === "boolean" && !this.flags) {
      return word(value === null ? "(1 = NULL)" : value ? "TRUE" : "FALSE");
    }
    // Un entero viaja como decimal: si no, el que no cabe en el entero de la fuente fallaría.
    const parameter: FormulaParameter =
      type === "integer"
        ? { type: "decimal", value: value === null ? null : String(value) }
        : { type, value };
    const marked: Sql = { pieces: [parameter], short: true, nested: 0 };
    if (type === "text") return { ...this.apply("text", marked), short: true };
    if (isNumber(type) && type !== "float") this.sourceHolds(String(value));
    return marked;
  }

  // ── Los límites de la fuente (`exactNumbers`) ──

  /** Un número escrito que no cabe no se manda: la fuente lo cortaría. */
  private sourceHolds(written: string): void {
    const { exactNumbers } = this.options.dialect;
    if (exactNumbers === undefined) return;
    const [whole = "", decimals = ""] = written.replace("-", "").split(".");
    if (whole.length > exactNumbers.whole || decimals.length > exactNumbers.decimals) {
      throw formulaNotInSource("digits");
    }
  }
  /** Un número exacto recién leído o calculado: si no cabe, la consulta falla. */
  private fits(value: Sql): Sql {
    return this.options.dialect.formulas?.fits === undefined ? value : this.apply("fits", value);
  }
  private multiply(a: Sql, b: Sql, float: boolean): Sql {
    if (float) return sql("(", a, " * ", b, ")");
    const written = this.options.dialect.formulas?.multiply !== undefined;
    return this.fits(written ? this.apply("multiply", a, b) : sql("(", a, " * ", b, ")"));
  }

  /** Un número, aproximado si `float` lo pide; si no, como es. */
  private number(node: FormulaNode, float: boolean): Sql {
    const value = this.emit(node);
    return float && this.typeOf(node) !== "float" ? this.apply("float", value) : value;
  }
  /** Un número exacto: de uno aproximado, sus 15 cifras. */
  private exact(node: FormulaNode): Sql {
    const value = this.emit(node);
    return this.typeOf(node) === "float" ? this.apply("fifteen", value) : value;
  }
  /** Para comparar. */
  private comparable(node: FormulaNode): Sql {
    if (isNumber(this.typeOf(node))) return this.exact(node);
    return this.compared(this.typeOf(node), this.emit(node));
  }
  /** Un texto, como la fuente lo compara letra por letra (`distinctText`). */
  private compared(type: FormulaType, value: Sql): Sql {
    const written = comparedSql(this.options.dialect, type, "{0}");
    return written === "{0}" ? value : this.fill(written, [value], []);
  }
  /** ¿Hay un aproximado, y la fuente no puede escribir siempre sus 15 cifras exactas? */
  private comparesShort(nodes: readonly FormulaNode[]): boolean {
    const declared = this.options.dialect.formulas?.short_float !== undefined;
    return declared && nodes.some((node) => this.typeOf(node) === "float");
  }
  private isAnyOf([first, ...others]: readonly FormulaNode[]): Sql {
    const equals = others.flatMap((other) => (first ? [this.compare(first, "=", other)] : []));
    return sql("(", list(equals, " OR "), ")");
  }
  private compare(left: FormulaNode, sign: string, right: FormulaNode): Sql {
    const floats = [left, right].filter((node) => this.typeOf(node) === "float").length;
    if (!this.comparesShort([left, right])) {
      return sql("(", this.comparable(left), ` ${sign} `, this.comparable(right), ")");
    }
    const short = (node: FormulaNode, value: Sql) =>
      this.apply(this.typeOf(node) === "float" ? "short_float" : "float", value);
    // Dos aproximados de 15 cifras son iguales solo si sus cifras lo son.
    if (floats === 2) {
      return sql(
        ...["(", short(left, this.emit(left)), ` ${sign} `, short(right, this.emit(right)), ")"],
      );
    }
    // Contra un exacto también, salvo si como aproximados son el mismo: ahí deciden sus cifras.
    const decided = this.once(
      [left, right].map((node) => ({
        arg: this.emit(node),
        type: this.typeOf(node) === "float" ? "float" : "decimal",
        repeats: true,
      })),
      ([a = word("NULL"), b = word("NULL")]) =>
        this.once(
          [short(left, a), short(right, b)].map((arg) => ({ arg, type: "float", repeats: true })),
          ([shortA = a, shortB = b]) => {
            const digits = (node: FormulaNode, value: Sql) =>
              this.typeOf(node) === "float" ? this.apply("fifteen", value) : value;
            const exact = [digits(left, a), ` ${sign} `, digits(right, b)];
            if (this.flags) {
              // Un `CASE` no puede dar una condición: da un número, y vacío si falta uno de los dos.
              return sql(
                ...["CASE WHEN ", shortA, " = ", shortB, " THEN CASE WHEN ", ...exact],
                ...[" THEN 1 ELSE 0 END WHEN ", shortA, ` ${sign} `, shortB, " THEN 1 WHEN "],
                ...[shortA, " <> ", shortB, " THEN 0 END"],
              );
            }
            return sql(
              ...["CASE WHEN ", shortA, " = ", shortB, " THEN ", ...exact],
              ...[" ELSE ", shortA, ` ${sign} `, shortB, " END"],
            );
          },
        ),
    );
    return this.flags ? { ...sql("(", decided, " = 1)"), decided } : decided;
  }

  /** Una cantidad sin decimales, entre esos dos topes: más allá, el resultado es el mismo. */
  private count(node: FormulaNode, minimum: number, maximum: number, times = 1): Sql {
    const constant = this.constant(node);
    if (constant !== undefined && constant !== null) {
      const whole = Number(writeValue(constant, "decimal"));
      const cut = Math.trunc(whole) * times;
      const kept = Math.min(maximum, Math.max(minimum, cut)) + 0;
      return word(kept < 0 ? `(${kept})` : String(kept));
    }
    const exact = this.apply("truncate", this.exact(node));
    const all = times === 1 ? exact : sql("(", exact, ` * ${times})`);
    return this.once([{ arg: all, type: "decimal", repeats: true }], ([value = all]) =>
      this.apply(
        "whole",
        sql(
          ...["CASE WHEN ", value, ` < ${minimum} THEN ${minimum} WHEN `, value],
          ...[` > ${maximum} THEN ${maximum} ELSE `, value, " END"],
        ),
      ),
    );
  }

  // ── Fechas ──

  /**
   * Si un `datetime` es un instante o una hora de reloj; `null`, si siempre está vacío. Uno que mezcla
   * los dos no se escribe.
   */
  private datetime(node: FormulaNode): FormulaDatetime | null {
    const constant = this.constant(node);
    if (constant === null) return null;
    if (typeof constant === "string") return constant.endsWith("Z") ? "instant" : "clock";
    if (node.kind === "column") {
      const { datetime } = this.options.column(node);
      if (datetime === undefined) throw formulaNotInSource("datetime");
      return datetime;
    }
    if (node.kind !== "call") throw formulaNotInSource("datetime");
    const kinds = node.args
      .filter((arg) => this.typeOf(arg) === "datetime")
      .flatMap((arg) => this.datetime(arg) ?? []);
    const [first = null] = kinds;
    if (kinds.some((kind) => kind !== first)) throw formulaNotInSource("datetime");
    return first;
  }

  /** La hora de reloj de un `datetime`: la de un instante, en la zona de la configuración. */
  private clock(node: FormulaNode): Sql {
    const value = this.emit(node);
    if (this.datetime(node) !== "instant") return value;
    const { timezone } = this.options;
    // Un desfase (`+05:30`) no es un nombre, y hay fuentes que lo leen al revés.
    if (/^[+-]/.test(timezone)) throw formulaNotInSource("zone");
    return this.apply("instant_clock", value, this.value(timezone, "text"));
  }
  private day(node: FormulaNode): Sql {
    return this.typeOf(node) === "date"
      ? this.emit(node)
      : this.apply("clock_date", this.clock(node));
  }
  /** Cuántos días se corre el lunes para llegar al primero de la semana configurada. */
  private get weekShift(): Sql {
    return word(String((8 - this.options.settings.weekStart) % 7));
  }
  private period(node: FormulaNode | undefined): string {
    if (node?.kind !== "value" || typeof node.value !== "string") {
      throw new AppError("internal", "A period of the formula was not checked");
    }
    return node.value;
  }

  // ── Texto ──

  /** `text` si no pasa el tope; si lo pasa, la consulta falla. El largo se mira antes de armarlo. */
  private bounded(letters: Sql, text: Sql): Sql {
    return sql(
      ...["CASE WHEN ", letters, ` > ${FORMULA_MAX_RESULT_TEXT} THEN `],
      ...[this.apply("too_long", sql("(", letters, ")")), " ELSE ", text, " END"],
    );
  }
  private concat(node: FormulaNode): Sql {
    const parts: Sql[] = [];
    const collect = (part: FormulaNode): void => {
      const joins = part.kind === "call" && part.fn === "concat";
      if (joins && this.options.kinds.get(part)?.level !== "value") part.args.forEach(collect);
      else parts.push(this.emit(part));
    };
    collect(node);
    return this.once(
      parts.map((arg) => ({ arg, type: "text", repeats: true })),
      (ready) => {
        const [first = word("NULL"), ...rest] = ready;
        return this.bounded(
          list(
            ready.map((part) => this.apply("length", part)),
            " + ",
          ),
          rest.reduce((joined, part) => this.apply("concat", joined, part), first),
        );
      },
    );
  }
  private replace(args: readonly FormulaNode[]): Sql {
    return this.once(
      args.map((arg) => ({ arg: this.emit(arg), type: "text", repeats: true })),
      ([text = word("NULL"), from = word("NULL"), to = word("NULL")]) => {
        const length = (value: Sql) => this.apply("length", value);
        const without = this.apply("replace", text, from, this.value("", "text"));
        // Cuántas veces está `from`, por las letras que faltan al sacarlo.
        const times = sql("(", length(text), " - ", length(without), ") / ", length(from));
        const total = sql(
          ...[length(text), " + ", times, " * (", length(to), " - ", length(from), ")"],
        );
        const replaced = this.bounded(total, this.apply("replace", text, from, to));
        return sql(
          // Buscar un texto sin letras no cambia nada, pero sigue vacío si `to` está vacío.
          ...["CASE WHEN ", length(from), " = 0 AND ", to, " IS NOT NULL THEN ", text],
          ...[" WHEN ", length(from), " > 0 THEN ", replaced, " END"],
        );
      },
    );
  }

  // ── Funciones ──

  private call(node: FormulaCallNode, type: FormulaType, summed: boolean): Sql {
    const { args } = node;
    const arg = (i: number): FormulaNode => {
      const found = args[i];
      if (!found) throw new AppError("internal", "The formula was not checked before writing it");
      return found;
    };
    const exact = (value: Sql): Sql => this.apply("exact", value);
    const branch = (value: FormulaNode): Sql =>
      isNumber(type) ? this.number(value, type === "float") : this.emit(value);
    if (type === "datetime") this.datetime(node);
    const sign = SIGNS[node.fn];

    switch (node.fn) {
      case "add":
      case "subtract": {
        if (type === "float") return sql("(", branch(arg(0)), ` ${sign} `, branch(arg(1)), ")");
        // Cada parte cabe, así que una suma larga se pasa por muy poco: se mira una vez, al final.
        const total = sql("(", this.emit(arg(0), true), ` ${sign} `, this.emit(arg(1), true), ")");
        return summed ? total : this.fits(total);
      }
      case "multiply":
        return this.multiply(branch(arg(0)), branch(arg(1)), type === "float");
      case "divide":
        return this.apply("divide", this.number(arg(0), true), this.number(arg(1), true));
      case "negate":
        return sql("(- ", summed ? this.emit(arg(0), true) : branch(arg(0)), ")");
      case "abs":
        return sql("ABS(", branch(arg(0)), ")");
      case "equal":
      case "not_equal":
      case "less":
      case "less_or_equal":
      case "greater":
      case "greater_or_equal":
        this.sameDatetimes(args);
        return this.compare(arg(0), sign ?? "=", arg(1));
      case "in":
        this.sameDatetimes(args);
        if (this.comparesShort(args)) return this.isAnyOf(args);
        return sql(
          ...["(", this.comparable(arg(0)), " IN ("],
          ...[
            list(
              args.slice(1).map((one) => this.comparable(one)),
              ", ",
            ),
            "))",
          ],
        );
      case "and":
      case "or":
        return sql(
          "(",
          list(
            args.map((one) => this.test(one)),
            ` ${node.fn.toUpperCase()} `,
          ),
          ")",
        );
      case "not":
        return sql("(NOT ", this.test(arg(0)), ")");
      case "if":
      case "case":
        return this.choose(args, branch);
      case "ifempty":
        return sql("COALESCE(", branch(arg(0)), ", ", branch(arg(1)), ")");
      case "isempty":
        return sql("(", this.emit(arg(0)), " IS NULL)");

      case "round": {
        const places = this.constant(arg(1));
        const written = String(writeValue(places ?? null, "integer"));
        if (!/^-?\d{1,2}$/.test(written)) throw new AppError("internal", "Unchecked decimals");
        return this.fits(this.apply("round", this.exact(arg(0)), word(written)));
      }
      case "floor":
      case "ceiling":
        return this.fits(this.apply(node.fn, this.exact(arg(0))));

      case "concat":
        return this.concat(node);
      case "len":
        return exact(this.apply("length", this.emit(arg(0))));
      case "left":
      case "right":
        return this.apply(node.fn, this.emit(arg(0)), this.count(arg(1), 0, MOST_LETTERS));
      case "mid":
        return this.apply(
          "mid",
          this.emit(arg(0)),
          this.count(arg(1), 1, MOST_LETTERS),
          this.count(arg(2), 0, MOST_LETTERS),
        );
      case "trim":
        return this.options.dialect.formulas?.trim === undefined
          ? sql("TRIM(BOTH ' ' FROM ", this.emit(arg(0)), ")")
          : this.apply("trim", this.emit(arg(0)));
      case "upper":
      case "lower":
        return this.apply(node.fn, this.emit(arg(0)));
      case "contains":
        return this.question("contains", this.emit(arg(0)), this.emit(arg(1)));
      case "startswith":
        return this.question("starts_with", this.emit(arg(0)), this.emit(arg(1)));
      case "replace":
        return this.replace(args);

      case "year":
      case "quarter":
      case "month":
      case "day":
        return exact(this.apply(node.fn, this.day(arg(0))));
      case "weekday":
        return exact(this.apply("weekday", this.day(arg(0)), this.weekShift));
      case "hour":
        return exact(this.apply("clock_hour", this.clock(arg(0))));
      case "date":
        return this.apply("make_date", ...[0, 1, 2].map((i) => this.exact(arg(i))));
      case "periodstart":
        return this.periodStart(this.day(arg(0)), this.period(args[1]));
      case "dateadd":
        return this.dateAdd(this.day(arg(0)), arg(1), this.period(args[2]));
      case "datediff":
        return exact(this.dateDiff(this.day(arg(0)), this.day(arg(1)), this.period(args[2])));
      default:
        throw new AppError("internal", "A part of the formula has no value in the source");
    }
  }

  /** `IF` y `CASE`: parejas de condición y valor, y al final, lo que vale si ninguna se cumple. */
  private choose(args: readonly FormulaNode[], branch: (value: FormulaNode) => Sql): Sql {
    const parts: (string | Sql)[] = ["CASE"];
    let left = args;
    for (;;) {
      const [condition, value, ...rest] = left;
      if (condition === undefined || value === undefined) break;
      parts.push(" WHEN ", this.test(condition), " THEN ", branch(value));
      const [otherwise] = rest;
      // Un `IF` en el «si no» de otro son más casos del mismo: hay fuentes que admiten pocos, uno dentro de otro.
      const more = rest.length === 1 && otherwise !== undefined && this.isChoice(otherwise);
      left = more ? otherwise.args : rest;
    }
    const [otherwise] = left;
    if (otherwise) parts.push(" ELSE ", branch(otherwise));
    return sql(...parts, " END");
  }
  private isChoice(node: FormulaNode): node is FormulaCallNode {
    if (node.kind !== "call" || this.constant(node) !== undefined) return false;
    this.parts += 1;
    return node.fn === "if" || node.fn === "case";
  }

  /** Un instante y una hora de reloj no se comparan (ADR 0225, punto 3.8). */
  private sameDatetimes(args: readonly FormulaNode[]): void {
    const kinds = new Set(
      args
        .filter((arg) => this.typeOf(arg) === "datetime")
        .flatMap((arg) => this.datetime(arg) ?? []),
    );
    if (kinds.size > 1) {
      throw new AppError("validation_failed", "The formula compares a local time with an instant", {
        details: { reason: "date_type_mismatch" },
      });
    }
  }

  private periodStart(day: Sql, period: string): Sql {
    switch (period) {
      case "day":
        return day;
      case "week":
        return this.apply("week_start", day, this.weekShift);
      case "month":
        return this.apply("month_start", day);
      case "quarter":
        return this.apply("quarter_start", day);
      default:
        return this.apply("year_start", day);
    }
  }
  private dateAdd(day: Sql, count: FormulaNode, period: string): Sql {
    if (period === "day" || period === "week") {
      const days = this.count(count, -MOST_DAYS, MOST_DAYS, period === "week" ? 7 : 1);
      return this.apply("add_days", day, days);
    }
    const times = period === "year" ? 12 : period === "quarter" ? 3 : 1;
    const months = this.count(count, -MOST_MONTHS, MOST_MONTHS, times);
    return this.apply("add_months", day, months);
  }
  private dateDiff(from: Sql, to: Sql, period: string): Sql {
    switch (period) {
      case "day":
        return this.apply("diff_days", from, to);
      case "week":
        return this.apply("diff_weeks", from, to, this.weekShift);
      case "month":
        return this.apply("diff_months", from, to);
      case "quarter":
        return this.apply("diff_quarters", from, to);
      default:
        return this.apply("diff_years", from, to);
    }
  }

  // ── Resúmenes ──

  /** Lo que un resumen junta: en las filas que su condición deja fuera, vacío. */
  summary(node: FormulaCallNode): FormulaSummarySql {
    const rules = FORMULA_FUNCTIONS.get(node.fn)?.args ?? [];
    const skip = rules[0] === "table" && node.args[0]?.kind !== "table" ? 1 : 0;
    const condition = node.args.find((_, i) => rules[i + skip] === "boolean");
    const value = node.args.find((_, i) => !["boolean", "table"].includes(rules[i + skip] ?? ""));
    const when = (what: Sql): SqlFragment =>
      (condition ? sql("CASE WHEN ", this.test(condition), " THEN ", what, " END") : what).pieces;
    if (node.fn === "countrows") {
      return condition
        ? { aggregate: "count", type: "decimal", value: when(word("1")) }
        : { aggregate: "count_rows", type: "integer", value: null };
    }
    if (!value) throw new AppError("internal", "A summary of the formula was not checked");
    const type = this.typeOf(value);
    const own = type === "integer" ? "decimal" : type;
    switch (node.fn) {
      case "count":
        return { aggregate: "count", type: own, value: when(this.emit(value)) };
      case "countunique":
        if (this.comparesShort([value])) {
          const short = this.apply("short_float", this.emit(value));
          return { aggregate: "count_distinct", type: "float", value: when(short) };
        }
        return {
          aggregate: "count_distinct",
          type: isNumber(type) ? "decimal" : type,
          value: when(isNumber(type) ? this.exact(value) : this.emit(value)),
        };
      case "sum":
      case "min":
      case "max":
        return { aggregate: node.fn, type: own, value: when(this.emit(value)) };
      case "average":
        return { aggregate: "avg", type: own, value: when(this.emit(value)) };
      default:
        throw new AppError("internal", "Not a summary the source can calculate");
    }
  }
}

/** Un resumen, listo para agrupar. */
export interface FormulaSummarySql {
  readonly aggregate: "count_rows" | "count" | "count_distinct" | "sum" | "avg" | "min" | "max";
  /** El tipo de `value`. Un entero se resume como decimal: su suma puede no caber en un entero. */
  readonly type: FormulaType;
  /** Lo que se junta, por fila. `null` solo para contar filas. */
  readonly value: SqlFragment | null;
}

/** La cuenta por fila. */
export function formulaSql(formula: FormulaNode, options: FormulaSqlOptions): SqlFragment {
  return new Emitter(options).emit(formula).pieces;
}

/** Lo que junta un resumen (`SUM`, `COUNTROWS`…). */
export function formulaSummarySql(
  summary: FormulaCallNode,
  options: FormulaSqlOptions,
): FormulaSummarySql {
  return new Emitter(options).summary(summary);
}
