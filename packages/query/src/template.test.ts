/**
 * The query analyzer: what it finds, what it leaves as text and what it rejects, with line and
 * column.
 */
import type { SqlDialect } from "@mixto/connectors";
import { isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import {
  dialectProfile,
  type ParsedTemplate,
  parseTemplate,
  positionFinder,
  positionOf,
  profilesFor,
  TEMPLATE_MAX_LENGTH,
  TEMPLATE_MAX_REFERENCES,
  type TemplateProblem,
} from "./template";
import {
  INLINE,
  NAME_BACKSLASH,
  NAMED,
  NUMBERED,
  POSITIONAL,
  TEXT_BACKSLASH,
} from "./testing/dialects";

function problemsOf(text: string, dialect: SqlDialect): readonly TemplateProblem[] {
  try {
    parseTemplate(text, dialect);
  } catch (error) {
    if (isAppError(error) && error.details.reason === "invalid_template") {
      return error.details.problems as TemplateProblem[];
    }
    throw error;
  }
  return [];
}

const codes = (text: string, dialect = NUMBERED) => problemsOf(text, dialect).map((p) => p.problem);

const references = (parsed: ParsedTemplate) =>
  parsed.parts.flatMap((part) =>
    part.kind === "reference"
      ? [part.reference]
      : part.kind === "block"
        ? part.parts.flatMap((inner) => (inner.kind === "reference" ? [inner.reference] : []))
        : [],
  );

describe("lo que encuentra", () => {
  it("parámetros, partes de un rango y variables de contexto", () => {
    const parsed = parseTemplate(
      "select * from t where a = {{ region }} and d between {{p.from}} and {{p.to}} and u = {{user.email}} and a = {{region}}",
      NUMBERED,
    );
    expect(parsed.parameters).toEqual(["region", "p"]);
    expect(parsed.contextVariables).toEqual(["user.email"]);
    expect(references(parsed)).toEqual([
      { kind: "parameter", name: "region", part: null },
      { kind: "parameter", name: "p", part: "from" },
      { kind: "parameter", name: "p", part: "to" },
      { kind: "context", variable: "user.email" },
      { kind: "parameter", name: "region", part: null },
    ]);
  });

  it("bloques opcionales con sus parámetros", () => {
    const parsed = parseTemplate(
      "select 1 [[ and a = {{a}} and b = {{b}} ]] [[ and u = {{user.groups}} and c = {{c}} ]]",
      NUMBERED,
    );
    const blocks = parsed.parts.filter((part) => part.kind === "block");
    expect(blocks.map((block) => block.parameters)).toEqual([["a", "b"], ["c"]]);
    expect(blocks[0]?.position).toEqual({ line: 1, column: 10 });
  });

  it("deja como texto lo que está entre comillas o en un comentario", () => {
    const text = [
      "select '[[ no ]]', \"]]\", $$ [[ $$, $tag$ ]] $tag$ -- {{nada}} [[",
      "/* {{tampoco}} ]] */ from t where a = {{a}}",
    ].join("\n");
    const parsed = parseTemplate(text, NUMBERED);
    expect(parsed.parameters).toEqual(["a"]);
    expect(parsed.parts.filter((part) => part.kind === "block")).toEqual([]);
  });

  it("lee las comillas de cada dialecto", () => {
    // The repeated quote does not close the name: what follows is still quoted.
    expect(codes("select `a``{{b}}` from t", POSITIONAL)).toEqual(["parameter_in_quotes"]);
    expect(codes("select [x{{b}}] from t", NAMED)).toEqual(["parameter_in_quotes"]);
    expect(codes("select [a]]{{b}}] from t", NAMED)).toEqual(["parameter_in_quotes"]);
    expect(parseTemplate("select [a]]], {{b}}", NAMED).parameters).toEqual(["b"]);
    expect(parseTemplate("select 'a\\'' , {{b}} -- x", POSITIONAL).parameters).toEqual(["b"]);
    expect(codes("select 'a\\'' , {{b}} -- x", NUMBERED)).toEqual(["parameter_in_quotes"]);
    expect(parseTemplate("select 1 # {{b}}\n", POSITIONAL).parameters).toEqual([]);
  });
});

describe("lo que rechaza, con su lugar", () => {
  it("parámetros entre comillas", () => {
    expect(problemsOf("select *\nfrom t where a = '{{a}}'", NUMBERED)).toEqual([
      { problem: "parameter_in_quotes", line: 2, column: 19 },
    ]);
    expect(codes('select "{{a}}"')).toEqual(["parameter_in_quotes"]);
    expect(codes("select $$ {{a}} $$")).toEqual(["parameter_in_quotes"]);
  });

  it("marcas mal escritas", () => {
    expect(codes("select {{A}}")).toEqual(["invalid_placeholder"]);
    expect(codes("select {{a b}}")).toEqual(["invalid_placeholder"]);
    expect(codes("select {{}}")).toEqual(["invalid_placeholder"]);
    expect(codes("select {{a.b.c}}")).toEqual(["invalid_placeholder"]);
    expect(codes("select {{_a}}")).toEqual(["invalid_placeholder"]);
    expect(codes("select {{a}")).toEqual(["invalid_placeholder"]);
    expect(codes("select {{a.b}}")).toEqual(["invalid_reference"]);
    expect(codes("select {{user.password}}")).toEqual(["unknown_context_variable"]);
    expect(codes("select {{user}}")).toEqual(["unknown_context_variable"]);
    expect(codes("select {{now.from}}")).toEqual(["unknown_context_variable"]);
  });

  it("bloques mal armados", () => {
    expect(codes("select 1 [[ a [[ {{b}} ]] ]]")).toEqual(["nested_block", "unmatched_block_end"]);
    expect(codes("select 1 [[ and {{a}}")).toEqual(["unclosed_block"]);
    expect(codes("select 1 ]]")).toEqual(["unmatched_block_end"]);
    expect(codes("select 1 [[ and x = 1 ]]")).toEqual(["empty_block"]);
    expect(codes("select 1 [[ and x = {{user.email}} ]]")).toEqual(["empty_block"]);
  });

  it("marcas de la fuente escritas a mano", () => {
    expect(codes("select $1")).toEqual(["placeholder_in_text"]);
    expect(codes("select a$1, '$1', $$ $1 $$")).toEqual([]);
    expect(codes("select ?", POSITIONAL)).toEqual(["placeholder_in_text"]);
    expect(codes("select '?', `?`", POSITIONAL)).toEqual([]);
    expect(codes("select @p1", NAMED)).toEqual(["placeholder_in_text"]);
    expect(codes("select @pa, @x1, [@p1]", NAMED)).toEqual([]);
    // There are sources that do not distinguish upper case in the name of a placeholder.
    expect(codes("select @P1", NAMED)).toEqual(["placeholder_in_text"]);
  });

  it("un texto entre $ con una etiqueta fuera de ASCII", () => {
    expect(codes("select $año$ {{a}} $año$")).toEqual(["parameter_in_quotes"]);
    expect(parseTemplate("select $año$ [[ $año$, {{a}}", NUMBERED).parameters).toEqual(["a"]);
  });

  it("texto roto y topes", () => {
    expect(codes("select 1\u0000")).toEqual(["invalid_text"]);
    expect(codes("select '\udc00'")).toEqual(["invalid_text"]);
    expect(codes("x".repeat(TEMPLATE_MAX_LENGTH + 1))).toEqual(["too_long"]);
    expect(codes("{{a}}".repeat(TEMPLATE_MAX_REFERENCES + 1))).toEqual(["too_many_references"]);
  });

  it("un texto con miles de problemas se rechaza sin releerlo por cada uno", () => {
    const started = performance.now();
    expect(codes("?".repeat(TEMPLATE_MAX_LENGTH), POSITIONAL)).toHaveLength(20);
    expect(codes("{{".repeat(TEMPLATE_MAX_LENGTH / 2))).toHaveLength(20);
    expect(codes("]]\n".repeat(TEMPLATE_MAX_LENGTH / 3))).toHaveLength(20);
    expect(codes(`'${"{{a}}".repeat(19_000)}'`)).toHaveLength(20);
    expect(codes("{{a}}".repeat(20_000))).toEqual(["too_many_references"]);
    // Before the review, each took several seconds.
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("línea y columna con cada fin de línea", () => {
    const text = "ab\ncd\r\nef\rgh\n\n";
    // The simple count: a new line after each `\n`, and after each `\r` without `\n` behind.
    const counted = (at: number) => {
      let line = 1;
      let start = 0;
      for (let index = 0; index < at && index < text.length; index += 1) {
        if (text[index] === "\n" || (text[index] === "\r" && text[index + 1] !== "\n")) {
          line += 1;
          start = index + 1;
        }
      }
      return { line, column: at - start + 1 };
    };
    const at = positionFinder(text);
    for (let index = 0; index <= text.length + 3; index += 1) {
      expect(at(index)).toEqual(counted(index));
    }
    expect(positionOf(text, 8)).toEqual({ line: 3, column: 2 });
    expect(positionOf(text, 10)).toEqual({ line: 4, column: 1 });
    expect(positionOf("", 0)).toEqual({ line: 1, column: 1 });
  });

  it("junta todos los problemas, en orden, sin repetir el texto", () => {
    try {
      parseTemplate("select '{{a}}'\n{{B}} [[", NUMBERED);
      expect.unreachable();
    } catch (error) {
      expect(isAppError(error) && error.message).toBe(
        "The query text cannot be used: parameter_in_quotes at 1:9, invalid_placeholder at 2:1, unclosed_block at 2:7",
      );
    }
  });
});

describe("lecturas posibles", () => {
  it("prueba solo las variantes que el texto puede cambiar", () => {
    expect(profilesFor("select 1", dialectProfile(INLINE))).toHaveLength(1);
    expect(profilesFor("select '\\'' -- x", dialectProfile(INLINE))).toHaveLength(8);
    expect(profilesFor("select 1 // x", dialectProfile(INLINE))).toHaveLength(2);
  });

  it("una fuente con parámetros propios no necesita que las lecturas coincidan", () => {
    expect(codes("select E'\\'' , {{a}} -- '", NUMBERED)).toEqual([]);
  });
});

describe("un texto con escapes que sigue en la línea siguiente", () => {
  it("el trozo que sigue se lee con los escapes del primero", () => {
    // Behind `E'x'`, the piece of the next line carries escapes: `\'` does not close it, and the
    // parameter is left inside the text. Read as a lone text, it was left outside.
    expect(codes("select E'x'\n'\\' , {{a}} , ' from t", NUMBERED)).toEqual([
      "parameter_in_quotes",
    ]);
    expect(codes("select E'x' -- nota\n'\\' , {{a}} , ' from t", NUMBERED)).toEqual([
      "parameter_in_quotes",
    ]);
    // And the other way round: the piece closes where the source closes it, and the parameter is
    // left outside.
    const text = "select E'x'\n'\\'' , {{a}} from t";
    expect(parseTemplate(text, NUMBERED).parameters).toEqual(["a"]);
  });

  it("sin un salto de línea entre los dos, no es el mismo texto", () => {
    expect(parseTemplate("select E'x' '\\' , {{a}} from t", NUMBERED).parameters).toEqual(["a"]);
  });

  it("es una variante más, y se prueba solo si el texto la puede cambiar", () => {
    const base = dialectProfile(INLINE);
    // Slash, prefix and continuation: eight readings.
    expect(profilesFor("select E'a\\'\n'b'", base)).toHaveLength(8);
    // Without a line break, without a slash or without a prefix, there is nothing to follow.
    expect(profilesFor("select E'a\\' 'b'", base)).toHaveLength(4);
    expect(profilesFor("select E'a'\n'b'", base)).toHaveLength(1);
    expect(profilesFor("select 'a\\'\n'b'", base)).toHaveLength(4);
  });
});

describe("el escape de los textos lo declara el dialecto, aparte del de los nombres", () => {
  it("una consulta con una comilla escapada con barra invertida se lee bien", () => {
    // The case ADR 0030 left noted: names with the repeated quote, texts with a slash.
    const text = "select * from t where cliente = 'O\\'Brien' and region = {{region}}";
    expect(codes(text, TEXT_BACKSLASH)).toEqual([]);
    expect(parseTemplate(text, TEXT_BACKSLASH).parameters).toEqual(["region"]);
    // Where the slash is just another character, the text ends earlier and the parameter is left
    // inside.
    expect(codes(text, NUMBERED)).toEqual(["parameter_in_quotes"]);
  });

  it("donde los textos repiten la comilla, una barra antes de la comilla no la escapa", () => {
    const text = "select * from t where ruta = 'c:\\' and region = {{region}}";
    expect(codes(text, NAME_BACKSLASH)).toEqual([]);
    expect(codes(text, NUMBERED)).toEqual([]);
    // Where the slash escapes, the quote did not close: what follows is part of the text.
    expect(codes(text, TEXT_BACKSLASH)).toEqual(["parameter_in_quotes"]);
  });

  it("los nombres citados siguen leyéndose con su propio escape", () => {
    // Name with the repeated quote: the slash does not escape its closing.
    expect(codes('select "a\\" , {{a}} from t', TEXT_BACKSLASH)).toEqual([]);
    // Name with a backslash: the escaped quote does not close it.
    expect(codes("select `a\\` , {{a}} ` from t", NAME_BACKSLASH)).toEqual(["parameter_in_quotes"]);
    // A text between double quotes, in a dialect that does not quote with them, is a text.
    expect(codes('select "a\\" , {{a}} from t', NAME_BACKSLASH)).toEqual([]);
  });

  it("la lectura del dialecto está siempre entre las que se comparan", () => {
    const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);
    for (const dialect of [NUMBERED, POSITIONAL, NAMED, INLINE, TEXT_BACKSLASH, NAME_BACKSLASH]) {
      const base = dialectProfile(dialect);
      for (const text of ["select 1", "select '\\'' -- x", 'select "a\\" /* x */ $$']) {
        const profiles = profilesFor(text, base);
        expect(
          profiles.some((profile) => same(profile, base)),
          `${dialect.name}: ${text}`,
        ).toBe(true);
      }
    }
  });

  it("con escapes distintos se suma su lectura exacta, sin doblar las demás", () => {
    const text = "select '\\'' -- x";
    // Three variants this text can change: eight readings, as before.
    expect(profilesFor(text, dialectProfile(NUMBERED))).toHaveLength(8);
    expect(profilesFor(text, dialectProfile(NAME_BACKSLASH))).toHaveLength(8);
    // Slash in texts and not in names: to the four in which the slash escapes in texts is added
    // that of the dialect, in which it does not escape in names.
    const profiles = profilesFor(text, dialectProfile(TEXT_BACKSLASH));
    expect(profiles).toHaveLength(12);
    const pairs = new Set(
      profiles.map((p) => `${p.backslashEscapes}/${p.identifierBackslashEscapes}`),
    );
    expect([...pairs].sort()).toEqual(["false/false", "true/false", "true/true"]);
    // Without a slash in the text there is nothing to read differently.
    expect(profilesFor("select 1 -- x", dialectProfile(TEXT_BACKSLASH))).toHaveLength(2);
  });
});
