import {
  DATASET_PARAMETER_TYPES,
  type DatasetParameter,
  datasetParameterSchema,
} from "@mixto/core";
import { describe, expect, it } from "vitest";
import {
  buildRunParams,
  changeParameterType,
  definitionProblems,
  freeParameterName,
  listToText,
  newParameter,
  optionsToText,
  parseCountText,
  parseListText,
  parseNumberText,
  parseOptionsText,
  referencedParameters,
  undeclaredParameters,
} from "./parameter-form";

describe("parámetros que nombra la consulta", () => {
  it("los saca en orden y sin repetir", () => {
    const sql = "select * from v where f >= {{desde}} and f < {{ hasta }} and g = {{desde}}";
    expect(referencedParameters(sql)).toEqual(["desde", "hasta"]);
  });

  it("cuenta los extremos de un rango como el parámetro del rango", () => {
    expect(referencedParameters("f between {{periodo.from}} and {{ periodo.to }}")).toEqual([
      "periodo",
    ]);
  });

  it("no cuenta las variables del contexto ni lo que está en un texto o un comentario", () => {
    const sql = "select {{user}}, '{{en_texto}}' -- {{en_comentario}}\n, {{real}} /* {{otro}} */";
    expect(referencedParameters(sql)).toEqual(["real"]);
  });

  it("ignora los nombres que no son válidos", () => {
    expect(referencedParameters("{{Mayuscula}} {{1abc}} {{con-guion}}")).toEqual([]);
  });

  it("dice cuáles faltan por declarar", () => {
    expect(undeclaredParameters("{{a}} {{b}}", [{ name: "a" }])).toEqual(["b"]);
    expect(undeclaredParameters("{{a}}", [{ name: "a" }])).toEqual([]);
  });

  it("busca un nombre libre", () => {
    expect(freeParameterName([])).toBe("param");
    expect(freeParameterName([{ name: "param" }])).toBe("param_2");
    expect(freeParameterName([{ name: "param" }, { name: "param_2" }])).toBe("param_3");
  });
});

describe("parámetros nuevos", () => {
  it("cada tipo nace válido para el esquema", () => {
    for (const type of DATASET_PARAMETER_TYPES) {
      const parameter = newParameter(type, "valor");
      expect(datasetParameterSchema.safeParse(parameter).success, type).toBe(true);
      expect(parameter.type).toBe(type);
    }
  });

  it("al cambiar de tipo se conserva el nombre, la etiqueta y lo obligatorio", () => {
    const base: DatasetParameter = {
      ...newParameter("text", "tienda"),
      label: "Tienda",
      required: true,
    };
    const next = changeParameterType(base, "number");
    expect(next).toMatchObject({ type: "number", name: "tienda", label: "Tienda", required: true });
    expect(changeParameterType(base, "text")).toBe(base);
  });
});

describe("del texto de un campo al valor", () => {
  it("números", () => {
    expect(parseNumberText("12.5")).toBe(12.5);
    expect(parseNumberText(" -3 ")).toBe(-3);
    expect(parseNumberText("")).toBeNull();
    expect(parseNumberText("abc")).toBeNull();
    expect(parseNumberText("Infinity")).toBeNull();
  });

  it("cantidades enteras", () => {
    expect(parseCountText("7")).toBe(7);
    expect(parseCountText("7.5")).toBeNull();
    expect(parseCountText("-1")).toBeNull();
  });

  it("opciones, una por línea, con etiqueta opcional y sin repetir", () => {
    const options = parseOptionsText("norte | Zona norte\nsur\n\nnorte\n  centro  |  ");
    expect(options).toEqual([
      { value: "norte", label: "Zona norte" },
      { value: "sur", label: null },
      { value: "centro", label: null },
    ]);
    expect(parseOptionsText(optionsToText(options))).toEqual(options);
  });

  it("listas", () => {
    expect(parseListText("a, b ,, c", "text")).toEqual(["a", "b", "c"]);
    expect(parseListText("1, 2.5, x", "number")).toEqual([1, 2.5]);
    expect(listToText([1, "a"])).toBe("1, a");
  });
});

describe("valores con que se corre", () => {
  const parameters: DatasetParameter[] = [
    {
      name: "tienda",
      label: null,
      required: true,
      type: "text",
      default: null,
      validation: { minLength: null, maxLength: null },
    },
    newParameter("number", "minimo"),
    newParameter("boolean", "activos"),
    newParameter("date_range", "periodo"),
    newParameter("list", "zonas"),
    newParameter("choice", "region"),
    {
      name: "corte",
      label: null,
      required: true,
      type: "date",
      default: { kind: "relative", preset: "today" },
      validation: { min: null, max: null },
    },
  ];

  it("arma solo lo que tiene valor y de su tipo", () => {
    const run = buildRunParams(parameters, {
      tienda: "Centro",
      minimo: "10.5",
      activos: "true",
      periodo: { from: "2026-01-01", to: "2026-01-31" },
      zonas: "norte, sur",
      region: "",
    });
    expect(run.params).toEqual({
      tienda: "Centro",
      minimo: 10.5,
      activos: true,
      // The shape the query engine reads (ADR 0030): a fixed range says it is one.
      periodo: { kind: "fixed", from: "2026-01-01", to: "2026-01-31" },
      zonas: ["norte", "sur"],
    });
    expect(run.missing).toEqual([]);
    expect(run.invalid).toEqual([]);
  });

  it("dice qué obligatorio falta, salvo si tiene valor por defecto", () => {
    const run = buildRunParams(parameters, {});
    expect(run.missing).toEqual(["tienda"]);
  });

  it("separa lo que no se puede leer", () => {
    const run = buildRunParams(parameters, { tienda: "x", minimo: "mucho" });
    expect(run.invalid).toEqual(["minimo"]);
    expect(run.params).toEqual({ tienda: "x" });
  });

  it("un rango a medias o al revés no se manda ni se calla: se dice", () => {
    const half = buildRunParams(parameters, {
      tienda: "x",
      periodo: { from: "2026-01-01", to: "" },
    });
    expect(half.params).not.toHaveProperty("periodo");
    expect(half.invalid).toEqual(["periodo"]);
    const backwards = buildRunParams(parameters, {
      tienda: "x",
      periodo: { from: "2026-02-01", to: "2026-01-01" },
    });
    expect(backwards.invalid).toEqual(["periodo"]);
    const empty = buildRunParams(parameters, { tienda: "x", periodo: { from: "", to: "" } });
    expect(empty.invalid).toEqual([]);
    expect(empty.params).toEqual({ tienda: "x" });
  });

  it("una lista de números con algo que no es número no pierde elementos en silencio", () => {
    const numbers: DatasetParameter[] = [
      {
        name: "ids",
        label: null,
        required: true,
        type: "list",
        itemType: "number",
        default: null,
        validation: { maxItems: null },
      },
    ];
    expect(buildRunParams(numbers, { ids: "1, 2,5 , 3" }).params).toEqual({ ids: [1, 2, 5, 3] });
    const bad = buildRunParams(numbers, { ids: "1, dos, 3" });
    expect(bad.params).toEqual({});
    expect(bad.invalid).toEqual(["ids"]);
    expect(bad.missing).toEqual([]);
  });
});

describe("problemas de la definición", () => {
  const text = (name: string): DatasetParameter => newParameter("text", name);
  /** A dataset of a connection: it does not read others or summarize. */
  const alone = { references: [], summaryOf: null };

  it("sin problemas no dice nada", () => {
    expect(definitionProblems({ parameters: [text("tienda")], columns: [], ...alone })).toEqual([]);
  });

  it("lo que revisa el servicio sale con su lugar y su clave", () => {
    expect(
      definitionProblems({ parameters: [text("a"), text("a")], columns: [], ...alone }),
    ).toEqual([{ path: "parameters[1].name", problem: "duplicate_name" }]);
  });

  it("lo que rechaza el esquema también dice en qué parámetro", () => {
    const fixedWithoutDate: DatasetParameter = {
      name: "corte",
      label: null,
      required: false,
      type: "date",
      default: { kind: "fixed", value: "" },
      validation: { min: null, max: null },
    };
    const noOptions = { ...newParameter("choice", "region"), options: [] };
    const problems = definitionProblems({
      parameters: [text("Tienda"), fixedWithoutDate, noOptions],
      columns: [],
      ...alone,
    });
    expect(problems).toEqual([
      { path: "parameters[0].name", problem: "invalid_name" },
      { path: "parameters[1].default.value", problem: "invalid_value" },
      { path: "parameters[2].options", problem: "invalid_value" },
    ]);
  });
});
