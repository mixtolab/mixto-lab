import { RESERVED_PARAMETER_NAMES } from "@mixto/core";
import { describe, expect, it } from "vitest";
import {
  CONTEXT_VARIABLES,
  type CompletionSources,
  completionsAt,
  MAX_COMPLETIONS,
  SQL_KEYWORDS,
  textContextAt,
} from "./sql-autocomplete";

const sources: CompletionSources = {
  parameters: [
    { name: "desde", type: "date" },
    { name: "hasta", type: "date" },
    { name: "region", type: "choice" },
    { name: "periodo", type: "date_range" },
  ],
  columns: [
    { name: "total_dia", type: "decimal" },
    { name: "tienda", type: "text" },
  ],
};

/** The text with `|` where the cursor is. */
function at(marked: string, s: CompletionSources = sources) {
  const cursor = marked.indexOf("|");
  const text = marked.replace("|", "");
  return { text, cursor, result: completionsAt(text, cursor, s) };
}
const labels = (marked: string, s?: CompletionSources) =>
  at(marked, s).result?.options.map((o) => o.label) ?? [];

describe("textContextAt", () => {
  it("distingue código, texto entre comillas y comentarios", () => {
    expect(textContextAt("select 1", 8)).toBe("code");
    expect(textContextAt("select 'ab", 10)).toBe("string");
    expect(textContextAt("select 'ab' ", 12)).toBe("code");
    expect(textContextAt("select 1 -- nota", 16)).toBe("comment");
    expect(textContextAt("select 1 -- nota\nfrom", 21)).toBe("code");
    expect(textContextAt("select /* a\nb */ 1", 12)).toBe("comment");
    expect(textContextAt("select /* a */ 1", 16)).toBe("code");
  });

  it("una comilla doble seguida de otra no cierra el texto", () => {
    expect(textContextAt("select 'it''s", 13)).toBe("string");
    expect(textContextAt('select "a""b" ', 14)).toBe("code");
  });
});

describe("dentro de {{ }}", () => {
  it("ofrece los parámetros declarados y las variables del contexto", () => {
    const { result, cursor } = at("select {{|");
    expect(result?.options.map((o) => o.label)).toEqual([
      "desde",
      "hasta",
      "periodo.from",
      "periodo.to",
      "region",
      "now",
      "user.email",
      "user.groups",
      "workspace.timezone",
    ]);
    expect(result?.from).toBe(cursor);
  });

  it("filtra por lo escrito y completa el cierre", () => {
    const { result, text, cursor } = at("where fecha >= {{de|");
    expect(result?.options).toEqual([
      { label: "desde", kind: "parameter", insert: "desde}}", detail: "date" },
    ]);
    expect(text.slice(result?.from, cursor)).toBe("de");
  });

  it("no repite el cierre si ya está escrito", () => {
    const { result } = at("where fecha >= {{de|}}");
    expect(result?.options[0]?.insert).toBe("desde");
  });

  it("acepta espacios después de las llaves", () => {
    expect(labels("{{  ha|")).toEqual(["hasta"]);
  });

  it("un rango de fechas se ofrece por sus dos extremos", () => {
    expect(labels("{{per|")).toEqual(["periodo.from", "periodo.to"]);
    const { result, text, cursor } = at("{{periodo.f|");
    expect(result?.options).toEqual([
      { label: "from", kind: "parameter", insert: "from}}", detail: "date_range" },
    ]);
    expect(text.slice(result?.from, cursor)).toBe("f");
    expect(labels("{{periodo.|")).toEqual(["from", "to"]);
  });

  it("solo los rangos tienen extremos", () => {
    expect(at("{{desde.|").result).toBeNull();
    expect(at("{{nada.|").result).toBeNull();
  });

  it("no ofrece nada si ningún nombre calza", () => {
    expect(at("{{zzz|").result).toBeNull();
  });

  it("ofrece las variables del contexto completas: una raíz sola no existe para el motor", () => {
    const options = at("{{us|").result?.options ?? [];
    expect(options).toEqual([
      { label: "user.email", kind: "variable", insert: "user.email}}" },
      { label: "user.groups", kind: "variable", insert: "user.groups}}" },
    ]);
    expect(labels("{{wo|")).toEqual(["workspace.timezone"]);
    expect(labels("{{no|")).toEqual(["now"]);
    for (const option of at("{{|").result?.options ?? []) {
      expect(["user}}", "workspace}}"]).not.toContain(option.insert);
    }
  });

  it("después del punto ofrece las partes de la variable del contexto", () => {
    const { result, text, cursor } = at("{{user.g|");
    expect(result?.options).toEqual([{ label: "groups", kind: "variable", insert: "groups}}" }]);
    expect(text.slice(result?.from, cursor)).toBe("g");
    expect(labels("{{user.|")).toEqual(["email", "groups"]);
    expect(labels("{{ workspace.|")).toEqual(["timezone"]);
    expect(at("{{now.|").result).toBeNull();
  });

  it("cada variable del contexto empieza por un nombre reservado", () => {
    for (const variable of CONTEXT_VARIABLES) {
      expect(RESERVED_PARAMETER_NAMES).toContain(variable.split(".")[0]);
    }
  });
});

describe("en el resto del código", () => {
  it("ofrece columnas conocidas y palabras de SQL", () => {
    expect(labels("select to|")).toEqual(["total_dia"]);
    expect(labels("select * fr|")).toEqual(["FROM"]);
  });

  it("las columnas van antes que las palabras", () => {
    const s: CompletionSources = {
      parameters: [],
      columns: [{ name: "sumatoria", type: "integer" }],
    };
    expect(labels("select su|", s)).toEqual(["sumatoria", "SUM"]);
  });

  it("escribe las palabras como las escribe la persona", () => {
    expect(at("select * fr|").result?.options[0]?.insert).toBe("from");
    expect(at("SELECT * FR|").result?.options[0]?.insert).toBe("FROM");
  });

  it("no ofrece lo que ya está escrito completo", () => {
    expect(labels("select tienda|")).toEqual([]);
    expect(labels("select from|")).toEqual([]);
  });

  it("no ofrece nada sin palabra, dentro de un texto ni de un comentario", () => {
    expect(at("select |").result).toBeNull();
    expect(at("select 'fr|").result).toBeNull();
    expect(at("select 1 -- fr|").result).toBeNull();
    expect(at("select /* fr|").result).toBeNull();
  });

  it("reemplaza solo la palabra bajo el cursor", () => {
    const { result, text, cursor } = at("select tie|nda");
    // The cursor is halfway through a word: what is before the cursor is completed.
    expect(text.slice(result?.from, cursor)).toBe("tie");
    expect(result?.options[0]?.label).toBe("tienda");
  });

  it("limita la cantidad de opciones", () => {
    const many: CompletionSources = {
      parameters: [],
      columns: Array.from({ length: 100 }, (_, i) => ({
        name: `s_${String(i).padStart(3, "0")}`,
        type: "text",
      })),
    };
    expect(at("s|", many).result?.options).toHaveLength(MAX_COMPLETIONS);
  });

  it("la lista de palabras no repite ninguna", () => {
    expect(new Set(SQL_KEYWORDS).size).toBe(SQL_KEYWORDS.length);
  });
});
