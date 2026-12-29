/**
 * Las fórmulas de la conformidad (ADR 0228, punto 9): la fuente y el servidor calculan lo mismo, fila
 * por fila. Un conector que declara `dialect.formulas` pasa por una lista escrita, armada con las
 * orillas que rompen plantillas, y por fórmulas al azar, que encuentran las que nadie pensó.
 */

import { isAppError, zoneClock } from "@mixto/core";
import {
  checkFormula,
  compileFormula,
  type Exact,
  exactOf,
  type FormulaKind,
  type FormulaNode,
  type FormulaSettings,
  type FormulaType,
  type FormulaValue,
  parseFormula,
  printFormula,
  readValue,
  writeValue,
} from "@mixto/core/formula";
import { randomRowFormula, seededRandom } from "@mixto/core/formula/random";
import { columnValueSql } from "../column-sql";
import type { QueryParam } from "../connector";
import { type FormulaParameter, formulaSql, type SqlFragment, writeFragment } from "../formula-sql";
import {
  parameterTypeKey,
  placeholder,
  qualifiedName,
  quoteIdentifier,
  type SqlDialect,
} from "../manifest";
import { type CommonValue, isInstant, type Row } from "../values";
import type { FixtureTable } from "./fixture";

interface Place {
  readonly timezone: string;
  readonly weekStart: number;
}
const FIRST_PLACE: Place = { timezone: "UTC", weekStart: 1 };

const HOUR = 3_600_000;
/** Lo que tiene de raro una zona, mirando cuánto se adelanta a UTC en un instante. */
type Oddity = (offset: (instant: string) => number) => boolean;
const ODDITIES: readonly Oddity[] = [
  // Cambia de hora justo después de uno de los instantes de la tabla.
  (offset) => offset("2026-11-01T05:59:59Z") !== offset("2026-11-01T06:00:00Z"),
  // No va en horas enteras.
  (offset) => offset("2024-01-01T02:30:00Z") % HOUR !== 0,
  // Alguna vez se saltó un día entero.
  (offset) => offset("2012-01-01T00:00:00Z") - offset("2011-12-29T00:00:00Z") > 20 * HOUR,
];

/**
 * Dónde se prueba: UTC y una zona por cada rareza, la primera que la tenga entre las que puede elegir una
 * persona. Se buscan por lo que hacen y no por su nombre; las semanas parten en días distintos.
 */
function placesToTry(): readonly Place[] {
  const zones = Intl.supportedValuesOf("timeZone");
  const odd = ODDITIES.map((has, i): Place => {
    const timezone = zones.find((zone) => {
      const clock = zoneClock(zone);
      return has((instant) => clock.at(Date.parse(instant)).offset);
    });
    // Sin ella, la suite diría que probó algo que no probó.
    if (timezone === undefined) throw new Error(`no time zone has the oddity ${i + 1}`);
    return { timezone, weekStart: [7, 6, 3][i] ?? 1 };
  });
  return [FIRST_PLACE, ...odd];
}

/** Un texto que crece tres veces: con 50 letras pasa el tope de un texto; con 40, cabe. */
const grown = (letters: number) => {
  const many = `"${"a".repeat(letters)}"`;
  return `REPLACE(REPLACE(REPLACE([nombre] & "a", "a", ${many}), "a", ${many}), "a", ${many})`;
};

/** Lo que suele fallar. Los nombres son los de la tabla `formulas`. */
export const FORMULA_CASES: readonly string[] = [
  // Cuentas: el vacío, el cero, y los tipos que se juntan.
  "[precio] / [cantidad]",
  "[cantidad] / [piso]",
  "[peso] / [tasa]",
  "[precio] - [costo] * 2",
  "[cantidad] * 9999999999999999999 * [piso]",
  "[cantidad] * [cantidad] * [cantidad] * [cantidad]",
  "-[cantidad] - -[precio]",
  "[peso] + [precio]",
  "ABS([costo]) + ABS([peso])",
  "IF([activa], [cantidad], [peso])",
  "IF([cantidad] > 5, [precio], [cantidad] / 3) * 3",
  "IFEMPTY([peso], [precio])",
  "[precio] = [peso]",
  "[tasa] * 3 = 1",
  "IN([tasa], 0.2, 0.7, [peso])",
  "IN([cantidad], 1, 7, [piso])",
  "ROUND([precio], 1)",
  "ROUND([precio], 0)",
  "ROUND([precio], -2)",
  "ROUND([peso], 2)",
  "ROUND([tasa] / 3, 12)",
  "[tasa] = 0.123456789012345",
  "[tasa] < 0.123456789012346",
  // Restos de una cuenta aproximada: casi cero, y no cero.
  "[tasa] * 3 - [peso] = 0",
  "0.1 / 3 - [tasa] / 10 > 0",
  "CEILING([tasa] / 9999999999999999999)",
  "FLOOR([peso] / 9999999999999999999)",
  "[peso] / 9999999999999999999 = [tasa] / 9999999999999999999",
  "[peso] / 9999999999999999999 < [costo]",
  // Más cifras que las que guardan algunas fuentes.
  "[costo] * [costo] * [costo] * [costo] * [costo] * [costo]",
  "([precio] * [costo]) * ([precio] * [costo]) * [costo]",
  "[cantidad] * 9999999999999999999 * 9999999999999999999 + [precio]",
  "FLOOR([costo]) - CEILING([costo])",
  "FLOOR([peso]) + CEILING([tasa])",
  // Largas: una suma de muchas partes, y cuentas dentro de cuentas.
  Array.from({ length: 60 }, (_, i) => (i % 2 === 0 ? "[precio]" : "[costo]")).join(" + "),
  Array.from({ length: 30 }).reduce<string>(
    (inner) => `((${inner} + [costo]) * 1 - [costo])`,
    "[precio]",
  ),
  // Condiciones: lo que decide gana aunque falte otro dato.
  "AND([activa], [cantidad] > 0)",
  "OR([activa], [cantidad] > 0)",
  "NOT(AND([activa], ISEMPTY([nombre])))",
  'CASE([cantidad] < 0, "menos", [cantidad] = 0, "cero", [cantidad] > 10, [nombre])',
  "CASE([cantidad] < 0, 1, [cantidad] > 10, [precio], [peso])",
  "OR(ISEMPTY([documento]), ISEMPTY([instante]))",
  "[activa] = ([cantidad] > 0)",
  "[activa] <> TRUE",
  // Texto: letras fuera del plano básico, vacíos sin letras, comodines y barras.
  "LEN([nombre])",
  'LEFT([nombre], 2) & "|" & RIGHT([nombre], 2)',
  "LEFT([nombre], [cantidad])",
  "RIGHT([nombre], [cantidad] / 2)",
  "MID([nombre], [piso], [cantidad])",
  "MID([nombre], -3, 2)",
  "MID([nombre], 2, 99999999999999999999)",
  'LEFT([nombre], 0) = ""',
  'TRIM([nombre]) & "."',
  "UPPER([nombre]) & LOWER([nombre])",
  "UPPER([nota]) = [nota]",
  '[nombre] = "zeta"',
  'IN([nombre], "Zeta", "ñandú", [nota])',
  "CONTAINS([nombre], [nota])",
  'CONTAINS([nombre], "%")',
  'CONTAINS([nombre], "\\")',
  'CONTAINS([nombre], "")',
  "STARTSWITH([nombre], [nota])",
  'STARTSWITH([nombre], "")',
  'STARTSWITH([nombre], "a%b_")',
  'STARTSWITH([nombre], "_n")',
  'REPLACE([nombre], [nota], "-")',
  'REPLACE([nombre], "a", [nota])',
  'REPLACE([nombre], "", [nota])',
  'REPLACE("aaa", "aa", [nombre])',
  '[nombre] & [nota] & "\'; --" & [nombre]',
  // Un texto demasiado largo falla en los dos lados, y solo si se llega a armar.
  grown(50),
  `LEN(${grown(40)})`,
  `IF(LEN([nombre]) > 1000, ${grown(50)}, "corto")`,
  `LEN(${grown(40)} & ${grown(40)})`,
  // Fechas: bordes del calendario, semanas, fines de mes y zonas.
  "YEAR([alta]) * 10000 + MONTH([alta]) * 100 + DAY([alta])",
  "QUARTER([alta]) + WEEKDAY([alta])",
  "YEAR([baja])",
  'PERIODSTART([alta], "week")',
  'PERIODSTART([alta], "month")',
  'PERIODSTART([alta], "quarter")',
  'PERIODSTART([instante], "quarter")',
  'PERIODSTART([reloj], "year")',
  'PERIODSTART([reloj], "day")',
  'DATEADD([alta], [cantidad], "day")',
  'DATEADD([alta], [cantidad], "week")',
  'DATEADD([alta], [cantidad], "month")',
  'DATEADD([alta], -[cantidad], "quarter")',
  'DATEADD([alta], [piso] / 2, "year")',
  'DATEADD([alta], 99999999999999999999, "day")',
  'DATEADD([alta], -99999999999999999999, "month")',
  'DATEADD([alta], 1.9, "month")',
  'ISEMPTY(DATEADD([alta], [cantidad] * 1000, "day"))',
  'ISEMPTY(DATEADD([alta], -1, "day"))',
  'DATEADD([alta], [cantidad] * -1000, "year")',
  'DATEDIFF([alta], [baja], "day")',
  'DATEDIFF([alta], [baja], "week")',
  'DATEDIFF([alta], [baja], "month")',
  'DATEDIFF([alta], [baja], "quarter")',
  'DATEDIFF([alta], [baja], "year")',
  "DATE(2024, [piso], [cantidad])",
  "DATE([cantidad], 2, 29)",
  "DATE(0, 1, [cantidad])",
  "DATE([precio], 1, 1)",
  "[alta] < [baja]",
  "[alta] >= TODAY()",
  "[alta] = DATE(2024, 2, 29)",
  "HOUR([instante]) * 100 + HOUR([reloj])",
  "HOUR([reloj]) * 100 + DAY([reloj])",
  "DAY([instante]) * 100 + DAY([reloj])",
  'DATEDIFF([instante], [reloj], "day")',
  "[instante] < IFEMPTY([instante], [instante])",
  "IF([activa], [reloj], [reloj])",
  "IF([activa], [instante], [instante])",
  // Una condición sale como condición, venga de una columna o de una cuenta.
  "IFEMPTY([activa], [cantidad] > 3)",
  "IF([cantidad] > 3, [activa], NOT([activa]))",
];

export interface FormulaQuery {
  readonly sql: string;
  readonly params: QueryParam[];
}
/** Algo que no cuadra: la fórmula y lo que pasó. */
export type FormulaMismatch = string;

export interface ComparableFormula {
  readonly formula: FormulaNode;
  readonly text: string;
  readonly type: FormulaType;
  readonly kinds: ReadonlyMap<FormulaNode, FormulaKind>;
}

/** Cuántas fórmulas van en una consulta. */
const TOGETHER = 20;
const TODAY = "2024-02-29";

function settingsOf({ timezone, weekStart }: Place): FormulaSettings {
  return { zone: zoneClock(timezone, { series: true }), weekStart, today: TODAY };
}

/** Lo que dio un lado: el valor, o por qué no hay. */
type Outcome = { readonly value: FormulaValue } | { readonly failed: string };

const reasonOf = (error: unknown): string => {
  if (!isAppError(error)) throw error;
  return String(error.details.reason ?? error.code);
};

/** Todas las partes de una fórmula, ella incluida. */
const partsOf = (node: FormulaNode): readonly FormulaNode[] =>
  node.kind === "call" ? [node, ...node.args.flatMap(partsOf)] : [node];

/** Los decimales de un exacto, sin los ceros del final. */
function decimalsOf({ n, d, scale }: Exact): number {
  let decimals = scale;
  // Por fila no hay divisiones exactas: `d` es siempre una potencia de diez.
  let left = (n * 10n ** BigInt(scale)) / d;
  while (decimals > 0 && left % 10n === 0n) {
    left /= 10n;
    decimals -= 1;
  }
  return decimals;
}

/** Iguales, con lo que cada uno viaja. Un entero y un decimal que valen lo mismo son iguales. */
function same(expected: FormulaValue, found: FormulaValue): boolean {
  if (expected === null || found === null) return expected === found;
  if (typeof expected === "object" && typeof found === "object") {
    return expected.n * found.d === found.n * expected.d;
  }
  // `0` y `-0` son el mismo número.
  return expected === found;
}

export class FormulaComparison {
  /** Lo que la fuente no declara, y por eso no se comparó. */
  readonly notInSource = new Set<string>();
  compared = 0;
  /** Las que la fuente no contestó porque piden más cifras que las que guarda (`exactNumbers`). */
  tooManyDigits = 0;
  private readonly types: ReadonlyMap<string, FormulaType>;

  constructor(
    private readonly dialect: SqlDialect,
    private readonly table: Omit<FixtureTable, "key">,
    private readonly path: readonly string[],
    private readonly run: (query: FormulaQuery) => Promise<readonly Row[]>,
  ) {
    this.types = new Map(table.columns.map(({ name, type }) => [name, type]));
  }

  private check(formula: FormulaNode, text: string): ComparableFormula {
    const checked = checkFormula(formula, {
      column: (name) => {
        const type = this.types.get(name);
        return type === undefined ? null : { type, magnitude: null };
      },
      measure: () => null,
      table: () => false,
      variable: () => null,
    });
    if (!checked.ok) throw new Error(`"${text}" is not valid: ${JSON.stringify(checked.problems)}`);
    return { formula, text, type: checked.type, kinds: checked.kinds };
  }

  /** Las escritas. Una que usa un tipo que la fuente no tiene queda fuera. */
  written(texts: readonly string[]): ComparableFormula[] {
    return texts.flatMap((text) => {
      const parsed = parseFormula(text, { kind: "dataset", isMeasure: () => false });
      if (!parsed.ok) throw new Error(`"${text}" does not read: ${JSON.stringify(parsed.problem)}`);
      const missing = [...text.matchAll(/\[([^\]]+)\]/g)].some(
        ([, name]) => !this.types.has(name ?? ""),
      );
      return missing ? [] : [this.check(parsed.formula, text)];
    });
  }

  random(count: number, seed: number): ComparableFormula[] {
    const random = seededRandom(seed);
    const columns = this.table.columns.filter(({ name }) => name !== "id");
    const kinds: readonly (readonly FormulaType[])[] = [
      ["integer", "decimal", "float"],
      ["text"],
      ["boolean"],
      ["date"],
    ];
    return Array.from({ length: count }, (_, i) => {
      const depth = 2 + (i % 5);
      const formula = randomRowFormula(kinds[i % kinds.length] ?? ["text"], {
        random,
        columns,
        depth,
      });
      return this.check(formula, printFormula(formula));
    });
  }

  /** Compara fila por fila. Devuelve las que no cuadran. */
  async compare(formulas: readonly ComparableFormula[], place: Place): Promise<FormulaMismatch[]> {
    const problems: FormulaMismatch[] = [];
    const ready = formulas.flatMap((one) => {
      const outcomes = this.expected(one, place);
      try {
        const fragment = this.write(one, place);
        return [{ one, outcomes, fragment }];
      } catch (error) {
        const reason = reasonOf(error);
        if (reason === "formula_not_in_source") {
          this.notInSource.add(isAppError(error) ? String(error.details.operation) : reason);
        } else if (!outcomes.some((outcome) => "failed" in outcome && outcome.failed === reason)) {
          problems.push(`${one.text}: the source cannot write it (${reason})`);
        }
        return [];
      }
    });
    // Las que el servidor no puede calcular en alguna fila van solas: la fuente tiene que fallar.
    const failing = ready.filter(({ outcomes }) => outcomes.some((one) => "failed" in one));
    const possible = ready.filter(({ outcomes }) => !outcomes.some((one) => "failed" in one));
    // Las que piden más cifras que las que guarda la fuente, también: puede fallar o dar lo mismo.
    const tight = possible.filter(({ one }) => this.passesLimits(one, place));
    const fine = possible.filter((one) => !tight.includes(one));
    for (const { one, outcomes, fragment } of tight) {
      const rows = await this.run(this.query([fragment])).catch(() => null);
      this.compared += 1;
      if (rows === null) this.tooManyDigits += 1;
      else problems.push(...this.differences([{ one, outcomes }], rows, place));
    }
    for (const { one, fragment } of failing) {
      try {
        await this.run(this.query([fragment]));
        problems.push(`${one.text}: the server fails and the source does not`);
      } catch {
        this.compared += 1;
      }
    }
    for (let at = 0; at < fine.length; at += TOGETHER) {
      const group = fine.slice(at, at + TOGETHER);
      let rows: readonly Row[];
      try {
        rows = await this.run(this.query(group.map(({ fragment }) => fragment)));
      } catch (error) {
        if (group.length === 1) throw error;
        // Una de ellas falla: de a una se sabe cuál.
        for (const { one, fragment } of group) {
          await this.run(this.query([fragment])).catch((cause: unknown) => {
            const why = cause instanceof Error ? cause.message : String(cause);
            problems.push(`${one.text} (${place.timezone}): the source fails: ${why}`);
          });
        }
        continue;
      }
      this.compared += group.length;
      problems.push(...this.differences(group, rows, place));
    }
    return problems;
  }

  /**
   * Solo las de la lista que con `other` se escriben de otra manera, hasta la primera diferencia: lo que
   * hace falta para saber si una plantilla rota se nota.
   */
  async compareChanged(other: FormulaComparison): Promise<FormulaMismatch[]> {
    for (const place of placesToTry()) {
      const changed = this.written(FORMULA_CASES).filter(
        (one) => this.textOf(one, place) !== other.textOf(one, place),
      );
      const problems = await this.compare(changed, place);
      if (problems.length > 0) return problems;
    }
    return [];
  }
  private textOf(one: ComparableFormula, place: Place): string {
    try {
      return JSON.stringify(this.write(one, place));
    } catch (error) {
      return reasonOf(error);
    }
  }

  private differences(
    group: readonly { readonly one: ComparableFormula; readonly outcomes: readonly Outcome[] }[],
    rows: readonly Row[],
    place: Place,
  ): FormulaMismatch[] {
    const byId = new Map(rows.map((row) => [Number(row[0]), row]));
    return group.flatMap(({ one, outcomes }, position) => {
      const wrong = outcomes.findIndex((outcome, i) => {
        const cell = byId.get(i + 1)?.[position + 1];
        return (
          cell === undefined || !("value" in outcome) || !same(outcome.value, found(cell, one.type))
        );
      });
      if (wrong === -1) return [];
      const outcome = outcomes[wrong];
      const wanted = outcome && "value" in outcome ? writeValue(outcome.value, one.type) : null;
      return [
        `${one.text} (${place.timezone}, week ${place.weekStart}) in row ${wrong + 1}: the server gives ` +
          `${JSON.stringify(wanted)} and the source ${JSON.stringify(byId.get(wrong + 1)?.[position + 1])}`,
      ];
    });
  }

  /** ¿Alguna de sus cuentas, en alguna fila, pide más cifras que las que guarda la fuente? */
  private passesLimits(one: ComparableFormula, place: Place): boolean {
    const { exactNumbers } = this.dialect;
    if (exactNumbers === undefined) return false;
    const { whole, decimals } = exactNumbers;
    const largest = 10n ** BigInt(whole);
    const parts = partsOf(one.formula);
    const values = new Map(
      parts.map((formula) => [formula, this.expected({ ...one, formula }, place)]),
    );
    const valueAt = (node: FormulaNode, row: number) => {
      const outcome = values.get(node)?.[row];
      return outcome && "value" in outcome ? outcome.value : null;
    };
    /** Los decimales que ocupa: los de un producto son los de sus dos números. */
    const decimalsAt = (node: FormulaNode, value: Exact, row: number): number => {
      if (node.kind !== "call" || node.fn !== "multiply") return decimalsOf(value);
      return node.args.reduce((sum, arg) => {
        const part = valueAt(arg, row);
        return typeof part === "object" && part !== null ? sum + decimalsOf(part) : sum;
      }, 0);
    };
    return parts.some((node) =>
      this.table.rows.some((_, row) => {
        const value = valueAt(node, row);
        if (typeof value === "number") {
          const size = Math.abs(value);
          return size !== 0 && (size < 1e-29 || size >= Number(largest));
        }
        if (value === null || typeof value !== "object") return false;
        if (value.n >= largest * value.d || -value.n >= largest * value.d) return true;
        return decimalsAt(node, value, row) > decimals;
      }),
    );
  }

  /**
   * La barrera (ADR 0228, punto 10.3): lo que pregunta una persona no se calcula sobre una fila que la
   * política esconde. Se arma a propósito lo que un motor querría dar vuelta: una política que cuesta más
   * que el filtro de la persona, y un filtro que no se puede calcular en las filas escondidas.
   */
  async compareBarrier(): Promise<FormulaMismatch[]> {
    const place = FIRST_PLACE;
    // Un aproximado que no cabe hace fallar la consulta. El número escrito sí tiene que caber.
    const zeros = Math.min(90, (this.dialect.exactNumbers?.whole ?? 91) - 1);
    const huge = `1${"0".repeat(zeros)}`;
    const times = Array(Math.ceil(330 / zeros)).fill(huge);
    const [one] = this.written([`[peso] * ${times.join(" * ")} = 0`]);
    const at = this.table.columns.findIndex(({ name }) => name === "peso");
    const visible = this.table.rows.filter((row) => row[at] === 0).map((row) => row[0] ?? null);
    if (one === undefined || visible.length === 0) return [];
    const { params, write } = this.writer();
    const id = `d.${quoteIdentifier(this.dialect, "id")}`;
    // Cada fila visible, varias veces: así la política cuesta más.
    const policy = Array.from({ length: 10 }, () => visible)
      .flat()
      .map((value) => `${id} = ${write({ type: "integer", value })}`);
    const rows = `SELECT ${this.columns()}\nFROM ${this.source()}\nWHERE ${policy.join(" OR ")}`;
    const inner = this.dialect.formulas?.barrier.replaceAll("{0}", () => rows) ?? rows;
    const value = writeFragment(this.write(one, place), write);
    // Donde una condición no es un valor, la fórmula da el valor.
    const { flag, condition } = this.dialect.formulas ?? {};
    const filter = flag === undefined ? value : (condition ?? "{0}").replaceAll("{0}", () => value);
    try {
      const found = await this.run({
        sql: `SELECT f.c0\nFROM (\n${inner}\n) AS f\nWHERE ${filter}`,
        params,
      });
      if (found.length === visible.length) return [];
      return [`with a row policy the query gives ${found.length} rows, not ${visible.length}`];
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return [`the barrier lets a formula run on a hidden row: ${why}`];
    }
  }

  private expected(one: ComparableFormula, place: Place): Outcome[] {
    const calculate = compileFormula<Row>(one.formula, {
      kinds: one.kinds,
      settings: settingsOf(place),
      division: "float",
      leaf: (node) => {
        if (node.kind !== "column") return null;
        const at = this.table.columns.findIndex(({ name }) => name === node.name);
        const type = this.table.columns[at]?.type ?? "text";
        return (row) => readValue(row[at] ?? null, type);
      },
    });
    return this.table.rows.map((row) => {
      try {
        return { value: calculate(row) };
      } catch (error) {
        return { failed: reasonOf(error) };
      }
    });
  }

  private write(one: ComparableFormula, { timezone, weekStart }: Place) {
    return formulaSql(one.formula, {
      dialect: this.dialect,
      kinds: one.kinds,
      settings: settingsOf({ timezone, weekStart }),
      timezone,
      column: ({ name }) => {
        const at = this.table.columns.findIndex((column) => column.name === name);
        const values = this.table.rows.map((row) => row[at]);
        const sample = values.find((value) => typeof value === "string");
        const isDatetime = this.types.get(name) === "datetime" && typeof sample === "string";
        return {
          sql: `f.c${at}`,
          datetime: isDatetime ? (isInstant(sample) ? "instant" : "clock") : undefined,
        };
      },
    });
  }

  /** Escribe cada valor como parámetro, en el orden en que se le pide. */
  private writer() {
    const params: QueryParam[] = [];
    const write = ({ type, value }: FormulaParameter): string => {
      const position = params.length + 1;
      const param = { name: `p${position}`, type, value } as QueryParam;
      params.push(param);
      return placeholder(this.dialect, position, param, {
        typed: parameterTypeKey(type, value) !== undefined,
      });
    };
    return { params, write };
  }
  /** Las columnas de la tabla como las entregaría el conector: `c0`, `c1`… */
  private columns(): string {
    const read = this.table.columns.map(({ name, type }, at) => {
      const quoted = `d.${quoteIdentifier(this.dialect, name)}`;
      return `${columnValueSql(this.dialect, type, quoted)} AS c${at}`;
    });
    return read.join(", ");
  }
  private source(): string {
    return `${qualifiedName(this.dialect, this.path)} AS d`;
  }

  private query(fragments: readonly SqlFragment[]): FormulaQuery {
    const { params, write } = this.writer();
    const results = fragments.map((one, i) => `${writeFragment(one, write)} AS r${i}`);
    return {
      sql:
        `SELECT f.c0, ${results.join(", ")}\n` +
        `FROM (\nSELECT ${this.columns()}\nFROM ${this.source()}\n) AS f`,
      params,
    };
  }
}

/** Lo que entregó la fuente, con el tipo de la fórmula: un entero llega como decimal. */
function found(cell: CommonValue, type: FormulaType): FormulaValue {
  // Hay fuentes sin un tipo para una condición: la entregan como 1 o 0.
  if (type === "boolean" && typeof cell === "number") return cell !== 0;
  if (type !== "integer") return readValue(cell, type);
  const exact = exactOf(cell);
  if (exact === null && cell !== null) throw new Error("the source did not give an integer");
  return exact;
}

/** La barrera y, con cada zona, la lista escrita y `perPlace` fórmulas al azar. */
export async function compareFormulas(
  comparison: FormulaComparison,
  perPlace: number,
  seed = 1,
): Promise<FormulaMismatch[]> {
  const problems = await comparison.compareBarrier();
  for (const [i, place] of placesToTry().entries()) {
    problems.push(...(await comparison.compare(comparison.written(FORMULA_CASES), place)));
    problems.push(...(await comparison.compare(comparison.random(perPlace, seed + i), place)));
  }
  return problems;
}
