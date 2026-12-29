/**
 * The list of malicious inputs (task 8 of F1). Whoever sends the values (a page, the agent) cannot
 * change the query: neither get out of the quotes, nor comment out the rest, nor set a server
 * value, nor take another parameter's value. And a query text that can be read two ways, on a
 * source that writes values into the text, is rejected.
 *
 * The tests run against the two fake sources: one that receives the values apart and another that
 * receives them written in the text with its escaping function. The data is made up.
 */
import type { AnyConnector, QueryParam, SqlDialect } from "@mixto/connectors";
import {
  createMemoryInlineConnector,
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  MEMORY_INLINE_MANIFEST,
  memoryInlineLiteral,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
} from "@mixto/connectors/testing";
import { type DatasetParameter, isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { type LiteralWriter, prepareQuery } from "./compile";
import type { QueryContext } from "./context";
import { dialectProfile, lex, parseTemplate, profilesFor } from "./template";
import { declare } from "./testing/declarations";
import { INLINE, NAMED, NUMBERED, POSITIONAL } from "./testing/dialects";

const CONTEXT: QueryContext = {
  user: { email: "ana@ejemplo.test", groups: ["ventas"] },
  workspace: { timezone: "UTC", weekStart: 1 },
  now: new Date("2031-06-04T12:00:00Z"),
};

/** A source without parameters that quotes names with double quotes. */
const INLINE_DOUBLE: SqlDialect = {
  name: "en-linea-doble",
  identifierQuote: "double_quote",
  identifierEscape: "doubled",
  stringEscape: "doubled",
  statementSeparator: "semicolon",
  parameters: { style: "inline" },
  rowLimit: "limit",
};

/** Texts that try to get out of the quotes, comment out the rest or pass as something else. */
const HOSTILE_TEXTS = [
  "' or '1'='1",
  "'; drop table clientes; --",
  "\\'; select 1; --",
  "\\",
  "\\\\'",
  "O'Brien; --",
  "' --",
  "'/*",
  "*/ or 1=1 /*",
  '" or ""="',
  "` or 1=1 #",
  "] or 1=1 --",
  "$$ or 1=1 $$",
  "$tag$ x",
  "{{region}}",
  "{{user.email}}",
  "]] or 1=1 [[",
  "[[ {{x}} ]]",
  "$1",
  "?",
  "@p1",
  ":p1",
  "%' or 1=1 --",
  "' || (select 1) || '",
  "\r\n-- x",
  "\n' or 1=1 --",
  "a b c\u0085d",
  "‮' or 1=1 --",
  "＇ or ＇1＇=＇1",
  "ʼ or 1=1",
  "🧪'🧪",
  "x".repeat(10_000),
];

/** Values that must not reach any source. */
const BROKEN_TEXTS = ["a\u0000' or 1=1", "\ud800'", "'\udfff"];

const NUMBERS_THAT_ARE_NOT = [
  "1 or 1=1",
  "1; drop table clientes",
  "1--",
  "--1",
  "1e999999",
  "0x1F",
  "1_000",
  "１",
  " 1",
  "1)",
  "Infinity",
  "NaN",
  [],
  {},
  true,
];

const DECLARATIONS: readonly DatasetParameter[] = [
  declare.text("nombre"),
  declare.text("region"),
  declare.number("minimo"),
  declare.date("dia"),
  declare.list("ids"),
];

function rejectionOf(run: () => unknown): string | null {
  try {
    run();
  } catch (error) {
    if (isAppError(error) && typeof error.details.reason === "string") return error.details.reason;
    throw error;
  }
  return null;
}

function templateCodes(text: string, dialect: SqlDialect): string[] {
  try {
    parseTemplate(text, dialect);
  } catch (error) {
    if (isAppError(error) && error.details.reason === "invalid_template") {
      return (error.details.problems as { problem: string }[]).map((p) => p.problem);
    }
    throw error;
  }
  return [];
}

// ── Against the fake sources ───────────────────────────────────────────────────────────

const CONFIG = { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD };
const LIMITS = { maxRows: 100, maxBatchRows: 100, timeoutMs: 10_000 };

async function rowsFrom(
  connector: AnyConnector,
  sql: string,
  params: readonly QueryParam[],
): Promise<unknown[][]> {
  const context = createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } });
  const session = await connector.open(CONFIG, context);
  try {
    if (!session.execute) throw new Error("the memory source runs queries");
    const cursor = await session.execute(
      { sql, params, limits: LIMITS },
      { signal: new AbortController().signal },
    );
    const rows: unknown[][] = [];
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      rows.push(...batch.map((row) => [...row]));
    }
    await cursor.close();
    return rows;
  } finally {
    await session.close();
  }
}

/** The clients of the example source that are named exactly so. */
const customersNamed = (name: string) =>
  name === "O'Brien; --" ? [["O'Brien; --", "sur", 1]] : [];

describe("un valor nunca cambia la consulta", () => {
  const sqlSource = createMemorySqlConnector([createSampleSource()]);
  const inlineSource = createMemoryInlineConnector([createSampleSource()]);
  const nativeText = 'select * from "tienda"."clientes" [[ where "nombre" = {{nombre}} ]]';
  const inlineText = "select * from `tienda`.`clientes` [[ where `nombre` = {{nombre}} ]]";

  it.each(HOSTILE_TEXTS.map((value) => [value]))(
    "con parámetros aparte, el texto queda igual y el valor viaja solo: %j",
    async (value) => {
      const query = prepareQuery({
        text: nativeText,
        declarations: DECLARATIONS,
        input: { nombre: value },
        context: CONTEXT,
        dialect: sqlSource.manifest.dialect,
      });
      expect(query.sql).toBe('select * from "tienda"."clientes"  where "nombre" = $1 ');
      expect(query.params).toEqual([{ name: "p1", type: "text", value }]);
      expect(await rowsFrom(sqlSource, query.sql, query.params)).toEqual(customersNamed(value));
    },
  );

  it.each(HOSTILE_TEXTS.map((value) => [value]))(
    "escrito en el texto, la fuente lo lee como un solo valor: %j",
    async (value) => {
      const query = prepareQuery({
        text: inlineText,
        declarations: DECLARATIONS,
        input: { nombre: value },
        context: CONTEXT,
        dialect: MEMORY_INLINE_MANIFEST.dialect,
        literal: memoryInlineLiteral,
      });
      expect(query.params).toEqual([]);
      expect(await rowsFrom(inlineSource, query.sql, query.params)).toEqual(customersNamed(value));
    },
  );

  it.each(BROKEN_TEXTS.map((value) => [value]))(
    "un texto con carácter nulo o Unicode roto no llega a la fuente: %j",
    (value) => {
      for (const [dialect, literal] of [
        [NUMBERED, undefined],
        [INLINE, memoryInlineLiteral],
      ] as const) {
        expect(
          rejectionOf(() =>
            prepareQuery({
              text: "select {{nombre}}",
              declarations: DECLARATIONS,
              input: { nombre: value },
              context: CONTEXT,
              dialect,
              literal,
            }),
          ),
        ).toBe("invalid_parameters");
      }
    },
  );

  it.each(NUMBERS_THAT_ARE_NOT.map((value) => [value]))(
    "algo que no es un número no pasa por número: %j",
    (value) => {
      expect(
        rejectionOf(() =>
          prepareQuery({
            text: "select {{minimo}}",
            declarations: DECLARATIONS,
            input: { minimo: value },
            context: CONTEXT,
            dialect: INLINE,
            literal: memoryInlineLiteral,
          }),
        ),
      ).toBe("invalid_parameters");
    },
  );

  it("una fecha con algo más no pasa por fecha", () => {
    for (const value of [
      "2031-06-01' or '1'='1",
      "2031-06-01 --",
      "2031-06-01\n",
      { kind: "fixed", value: "2031-06-01' --" },
      { kind: "relative", preset: "today; drop" },
    ]) {
      const run = () =>
        prepareQuery({
          text: "select {{dia}}",
          declarations: DECLARATIONS,
          input: { dia: value },
          context: CONTEXT,
          dialect: INLINE,
          literal: memoryInlineLiteral,
        });
      expect(rejectionOf(run)).toBe("invalid_parameters");
    }
  });

  it("los elementos de una lista viajan cada uno aparte", () => {
    const query = prepareQuery({
      text: "select * from t where nombre in ({{ids}})",
      declarations: DECLARATIONS,
      input: { ids: ["a', 'b", "c) or (1=1", "--"] },
      context: CONTEXT,
      dialect: POSITIONAL,
    });
    expect(query.sql).toBe("select * from t where nombre in (?, ?, ?)");
    expect(query.params.map((param) => param.value)).toEqual(["a', 'b", "c) or (1=1", "--"]);
  });

  it("una lista enorme o con otra cosa que textos no pasa", () => {
    const run = (ids: unknown) => () =>
      prepareQuery({
        text: "select {{ids}}",
        declarations: DECLARATIONS,
        input: { ids },
        context: CONTEXT,
        dialect: NUMBERED,
      });
    expect(rejectionOf(run(Array(100_000).fill("a")))).toBe("invalid_parameters");
    expect(rejectionOf(run([["a"]]))).toBe("invalid_parameters");
    expect(rejectionOf(run([{ toString: () => "a" }]))).toBe("invalid_parameters");
    expect(rejectionOf(run([null]))).toBe("invalid_parameters");
  });
});

describe("quien pregunta no pone lo que pone el servidor", () => {
  const run =
    (input: unknown, text = "select {{user.email}}") =>
    () =>
      prepareQuery({
        text,
        declarations: DECLARATIONS,
        input,
        context: CONTEXT,
        dialect: NUMBERED,
      });

  it("no puede mandar una variable de contexto como valor", () => {
    for (const input of [
      { "user.email": "otra@ejemplo.test" },
      { user: { email: "otra@ejemplo.test" } },
      { "user.groups": ["direccion"] },
      { now: "2000-01-01T00:00:00Z" },
    ]) {
      expect(rejectionOf(run(input))).toBe("invalid_parameters");
    }
    expect(run({})().params).toEqual([{ name: "p1", type: "text", value: "ana@ejemplo.test" }]);
  });

  it("no puede declarar un parámetro que tape una variable de contexto", () => {
    const declarations = [declare.text("user")];
    expect(
      rejectionOf(() =>
        prepareQuery({
          text: "select {{user}}",
          declarations,
          input: { user: "otra@ejemplo.test" },
          context: CONTEXT,
          dialect: NUMBERED,
        }),
      ),
    ).toBe("invalid_template");
  });

  it("los nombres raros de un objeto no son parámetros", () => {
    for (const input of [
      JSON.parse('{"__proto__": {"nombre": "x"}}'),
      { constructor: "x" },
      { toString: "x" },
      { hasOwnProperty: "x" },
    ]) {
      expect(rejectionOf(run(input, "select {{nombre}}"))).toBe("invalid_parameters");
    }
    expect(rejectionOf(run(Object.create({ nombre: "x" }), "select {{nombre}}"))).toBe(
      "invalid_parameters",
    );
  });

  it("un parámetro declarado con un nombre de objeto funciona como cualquier otro", () => {
    const query = prepareQuery({
      text: "select {{constructor}}",
      declarations: [declare.text("constructor")],
      input: { constructor: "x" },
      context: CONTEXT,
      dialect: NUMBERED,
    });
    expect(query.params).toEqual([{ name: "p1", type: "text", value: "x" }]);
  });
});

// ── The query text ─────────────────────────────────────────────────────────────────────

/**
 * Texts a source without parameters could read differently from the analyzer. Each brings an
 * `{{a}}` that, read another way, is left between quotes or in a comment: if accepted, the value
 * would be inside a source text and could get out.
 */
const AMBIGUOUS: readonly (readonly [string, string, SqlDialect])[] = [
  ["barra invertida como escape", "select 'a\\'' , {{a}}", INLINE],
  ["barra invertida sin escape", "select 'a\\' , {{a}} -- '", INLINE_DOUBLE],
  ["escape solo con E delante", "select e'\\'' , {{a}}", INLINE_DOUBLE],
  ["dos guiones sin espacio", "select 1 --'\n' , {{a}}", INLINE],
  ["un \\r suelto", "select 1 -- x\r'\n' , {{a}}", INLINE],
  ["comentario que se ejecuta", "select 1 /*! ' */ , {{a}} /*! ' */", INLINE],
  ["comillas a elección", "select q'[ ' , {{a}} ]'", INLINE],
  ["texto entre $$", "select $$ , {{a}} $$", INLINE],
  ["comentarios anidados", "select /* /* */ , {{a}} */", INLINE],
  ["# como comentario", "select 1 # '\n, {{a}} '", INLINE],
  ["# sin comentario", "select 1 # '\n' , {{a}}", INLINE_DOUBLE],
  ["corchetes como comillas", "select [ , {{a}} ]", INLINE],
  ["comillas invertidas", "select ` , {{a}} `", INLINE_DOUBLE],
  ["bloque leído de otra forma", "select 'a\\'' [[ , {{a}} ]]", INLINE],
  ["// como comentario", "select 1 // sin {{a}}\n", INLINE],
  ["// como comentario, con comillas dobles", "select 1 // sin {{a}}\n", INLINE_DOUBLE],
  ["texto entre $ con una etiqueta fuera de ASCII", "select $año$ , {{a}} $año$", INLINE],
  ["un valor después de un texto con escapes", "select E'a'\n{{a}}", INLINE_DOUBLE],
  ["un valor después de un texto, con un comentario al medio", "select 'a' -- x\n{{a}}", INLINE],
  ["un texto después de un valor", "select {{a}}\n'b'", INLINE],
  [
    "un valor después de un texto cuando el bloque no entra",
    "select 'a' [[ , {{b}} ]] {{a}}",
    INLINE,
  ],
];

describe("una consulta que se puede leer de dos formas", () => {
  it.each(AMBIGUOUS.map(([name, text, dialect]) => [name, text, dialect] as const))(
    "se rechaza en una fuente sin parámetros: %s",
    (_name, text, dialect) => {
      expect(templateCodes(text, dialect)).toEqual(["ambiguous_quoting"]);
    },
  );

  it.each(AMBIGUOUS.map(([name, text]) => [name, text] as const))(
    "con parámetros aparte no hace falta: %s",
    (_name, text) => {
      // The value never goes in the text: at most, the placeholder is left where the source does
      // not expect it and the query fails. That is why reading the dialect is enough here.
      expect(templateCodes(text, NUMBERED)).not.toContain("ambiguous_quoting");
    },
  );

  it("un texto común de una fuente sin parámetros se acepta", () => {
    expect(
      templateCodes(
        "select `a`, 'it''s', \"x\" -- nota\nfrom `t` where a = {{a}} /* fin */",
        INLINE,
      ),
    ).toEqual([]);
  });

  // It is processor work on purpose (the most accepted for review): alone it takes 0.3 to 0.4 s,
  // and in the automatic check, with all packages at once on few cores, it reached 5.2 and 8.1 s
  // (the whole file, 37 s against 2.4 s here). The product cap is the 10 million reads per
  // character, and it is tested without a clock, right at the edge. The time measure below only
  // looks for work that runs away (of minutes), not to measure the machine: it is generous, and the
  // test deadline, more so.
  it("revisar todas las lecturas tiene un tope de trabajo", { timeout: 60_000 }, () => {
    // A text that wakes all the variants: each one can be read two ways.
    const triggers = ["'\\'", "#", "//", "--", "\r", "/*!", "$", "'''", "q'[", "`", "["].join(" ");
    expect(templateCodes(`select ${triggers} ${"x".repeat(20_000)}`, INLINE)).toEqual([
      "too_complex",
    ]);
    // The exact edge: 4096 readings by 2442 characters barely passes 10 million and is rejected
    // without reading anything. If someone raises the cap, even a little, this fails.
    expect(templateCodes(`select 1 ${"x".repeat(2_398)} -- ${triggers}`, INLINE)).toEqual([
      "too_complex",
    ]);
    // The most accepted for review, without placeholders so that no reading cuts earlier.
    const started = performance.now();
    expect(templateCodes(`select 1 ${"x".repeat(2_300)} -- ${triggers}`, INLINE)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(30_000);
  });
});

describe("lo que pone o quita el motor no se pega al texto vecino", () => {
  /** Marked values to find them in the final text, in each possible reading. */
  const marker: LiteralWriter = () => "{{v}}";

  function valuesStayOutside(text: string, dialect: SqlDialect, input: unknown): void {
    const query = prepareQuery({
      text,
      declarations: DECLARATIONS,
      input,
      context: CONTEXT,
      dialect,
      literal: marker,
    });
    const expected = query.sql.split("{{v}}").length - 1;
    for (const profile of profilesFor(query.sql, dialectProfile(dialect))) {
      const read = lex(query.sql, dialect, profile);
      expect(read.problems).toEqual([]);
      expect(read.marks.filter((mark) => mark.kind === "reference")).toHaveLength(expected);
    }
  }

  const cases: readonly (readonly [string, string])[] = [
    ["dos guiones al quitar un bloque", "select 1 -[[ {{nombre}} ]]- 2\n, {{region}}"],
    ["dos guiones al poner un bloque", "select x -[[- {{nombre}} ]]\n, 'linea' , {{region}}"],
    ["barra y asterisco", "select 1 /[[ {{nombre}} ]]* 2 , {{region}}"],
    ["$ y $", "select $[[ {{nombre}} ]]$ , {{region}}"],
    ["E delante de un valor", "select E{{nombre}} , {{region}}"],
    ["N delante de un valor", "select N{{nombre}} , {{region}}"],
    ["menos delante de un número negativo", "select 1 -{{minimo}} , {{region}}"],
  ];
  const quoteNextToValue = "select 'a'{{nombre}}'b' , {{region}}";

  it.each(cases.map(([name, text]) => [name, text] as const))("%s", (_name, text) => {
    for (const input of [
      { nombre: "x", minimo: -5, region: "y" },
      { nombre: null, minimo: null, region: "y" },
    ]) {
      valuesStayOutside(text, INLINE, input);
      valuesStayOutside(text, INLINE_DOUBLE, input);
    }
  });

  it("con parámetros aparte, cada marca queda fuera de comillas y comentarios", () => {
    for (const dialect of [NUMBERED, POSITIONAL, NAMED]) {
      for (const text of [...cases.map(([, text]) => text), quoteNextToValue]) {
        for (const input of [{ nombre: "x", minimo: -5 }, {}]) {
          const query = prepareQuery({
            text,
            declarations: DECLARATIONS,
            input,
            context: CONTEXT,
            dialect,
          });
          const read = lex(query.sql, dialect, dialectProfile(dialect));
          const placeholders = read.problems.filter((p) => p.problem === "placeholder_in_text");
          expect(placeholders).toHaveLength(query.params.length);
        }
      }
    }
  });

  it("un valor escrito en el texto no va junto a un texto entre comillas", () => {
    // There are sources that read two adjacent texts as one, and the second with the rules of the
    // first: if the first has escapes, the value's backslash would close its quotes.
    for (const text of [
      quoteNextToValue,
      "select 'a' {{nombre}}",
      "select E'a'\n\n  {{nombre}}",
      "select 'a' /* nota */ {{nombre}}",
      "select {{nombre}} 'a'",
      'select "a" {{nombre}}',
      "select 'a' [[ {{nombre}} ]]",
      "select 'a' [[ , {{region}} ]] {{nombre}}",
      "select {{nombre}} [[ , {{region}} ]] 'a'",
    ]) {
      expect(templateCodes(text, INLINE)).toEqual(["ambiguous_quoting"]);
      expect(templateCodes(text, INLINE_DOUBLE)).toEqual(["ambiguous_quoting"]);
    }
    // With something in between, or with a quoted name, there is nothing that can be read together.
    for (const text of [
      "select 'a' || {{nombre}}",
      "select 'a', {{nombre}}, 'b'",
      "select * from t where a = 'a' [[ and b = {{nombre}} ]] and c = 'c'",
      "select * from `t` [[ where b = {{nombre}} ]]",
    ]) {
      expect(templateCodes(text, INLINE)).toEqual([]);
    }
  });

  it("dos guiones pegados a una marca no quedan como comentario", () => {
    // On a source that reads `--` as a comment only if followed by a space, the space the engine
    // puts would comment out the rest of the line.
    for (const text of [
      "select 1 --{{minimo}}\n, {{region}}",
      "select 1 --[[ {{minimo}} ]]\n, {{region}}",
      "select 1 [[ {{minimo}} --]]\n, {{region}}",
    ]) {
      expect(templateCodes(text, POSITIONAL)).toEqual(["ambiguous_quoting"]);
      expect(templateCodes(text, INLINE)).toEqual(["ambiguous_quoting"]);
    }
    // Where two dashes always open a comment, the placeholder is left inside and is not used.
    expect(parseTemplate("select 1 --{{minimo}}\n, {{region}}", NUMBERED).parameters).toEqual([
      "region",
    ]);
  });

  it("dos guiones nunca quedan juntos", () => {
    const query = prepareQuery({
      text: "select 1 -[[- {{nombre}} ]] -{{minimo}}",
      declarations: DECLARATIONS,
      input: { nombre: "x", minimo: -5 },
      context: CONTEXT,
      dialect: INLINE,
      literal: memoryInlineLiteral,
    });
    expect(query.sql).toBe("select 1 - - 'x'  - -5");
  });
});

// ── Randomly built texts ───────────────────────────────────────────────────────────────

/**
 * Pieces that change how a text is read, joined at random with a fixed seed. What the analyzer
 * accepts is built with and without each value, and the result is read again with each possible
 * reading: each value has to be outside quotes and comments in all of them, and never next to a
 * quoted text.
 */
const PIECES = [
  "'",
  "''",
  '"',
  "`",
  "\\",
  "-",
  "--",
  "#",
  "//",
  "/*",
  "*/",
  "/*!",
  "$$",
  "$t$",
  "[[",
  "]]",
  "[",
  "]",
  "{{nombre}}",
  "{{region}}",
  "{{minimo}}",
  "{{user.email}}",
  " ",
  "\n",
  "\r",
  "x",
  "E'",
  "q'[",
  "]'",
  "'''",
  ",",
  "(",
  ")",
  "1",
];

describe("textos armados al azar", () => {
  const marker: LiteralWriter = () => "{{zz}}";
  const inputs = [
    { nombre: "x", region: "y", minimo: -5 },
    { nombre: null, region: "y", minimo: null },
    { nombre: "x", region: null, minimo: -5 },
  ];
  const inlineBracket: SqlDialect = { ...INLINE_DOUBLE, identifierQuote: "bracket" };

  function randomTexts(count: number): string[] {
    let seed = 20311;
    const next = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    return Array.from({ length: count }, () =>
      Array.from(
        { length: 2 + Math.floor(next() * 9) },
        () => PIECES[Math.floor(next() * PIECES.length)] ?? "",
      ).join(""),
    );
  }

  function prepared(text: string, dialect: SqlDialect, input: unknown): string | null {
    try {
      return prepareQuery({
        text,
        declarations: DECLARATIONS,
        input,
        context: CONTEXT,
        dialect,
        literal: dialect.parameters.style === "inline" ? marker : undefined,
      }).sql;
    } catch (error) {
      if (isAppError(error) && error.details.reason === "invalid_template") return null;
      throw error;
    }
  }

  it("en una fuente sin parámetros, ningún valor queda donde alguna lectura lo esconde", () => {
    let accepted = 0;
    for (const text of randomTexts(12_000)) {
      for (const dialect of [INLINE, INLINE_DOUBLE, inlineBracket]) {
        for (const input of inputs) {
          const sql = prepared(text, dialect, input);
          if (sql === null) break;
          accepted += 1;
          const written: number[] = [];
          for (let at = sql.indexOf("{{zz}}"); at !== -1; at = sql.indexOf("{{zz}}", at + 1)) {
            written.push(at);
          }
          for (const profile of profilesFor(sql, dialectProfile(dialect))) {
            const read = lex(sql, dialect, profile);
            const found = new Set(
              read.marks.filter((mark) => mark.kind === "reference").map((mark) => mark.start),
            );
            const hidden = written.filter((at) => !found.has(at));
            if (hidden.length > 0 || read.glued.length > 0) {
              expect.fail(
                `${JSON.stringify(text)} deja un valor escondido: ${JSON.stringify(sql)}`,
              );
            }
          }
        }
      }
    }
    // The test is worth something if a good part of the texts passes the analyzer.
    expect(accepted).toBeGreaterThan(5_000);
  }, 60_000);

  it("con parámetros aparte, la fuente ve una marca por cada valor", () => {
    let accepted = 0;
    for (const text of randomTexts(12_000)) {
      for (const dialect of [NUMBERED, POSITIONAL, NAMED]) {
        for (const input of inputs) {
          const sql = prepared(text, dialect, input);
          if (sql === null) break;
          accepted += 1;
          const query = prepareQuery({
            text,
            declarations: DECLARATIONS,
            input,
            context: CONTEXT,
            dialect,
          });
          const read = lex(query.sql, dialect, dialectProfile(dialect));
          const seen = read.problems.filter((p) => p.problem === "placeholder_in_text");
          if (seen.length !== query.params.length) {
            expect.fail(`${JSON.stringify(text)} pierde una marca: ${JSON.stringify(query.sql)}`);
          }
        }
      }
    }
    expect(accepted).toBeGreaterThan(5_000);
  }, 60_000);
});
