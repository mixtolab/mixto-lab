import { describe, expect, it } from "vitest";
import {
  compareResultSchemas,
  datasetSchemaChangeDocument,
  mergeMeasuredColumns,
  normalizeResultColumns,
  storedColumnName,
} from "./dataset-schema";
import {
  checkDatasetDefinition,
  DATASET_COLUMN_NAME_MAX_LENGTH,
  DATASET_MAX_COLUMNS,
  datasetDefinitionDocument,
  emptyDatasetDefinition,
  plainColumn,
} from "./datasets";

const cols = (...pairs: [string, "text" | "integer" | "decimal" | "date"][]) =>
  pairs.map(([name, type]) => ({ name, type }));

describe("normalizeResultColumns", () => {
  it("deja los nombres como los dio la fuente, con sus espacios y mayúsculas", () => {
    const out = normalizeResultColumns(cols([" Región ", "text"], ["TOTAL", "integer"]));
    expect(out?.columns.map((c) => c.name)).toEqual([" Región ", "TOTAL"]);
    expect(out?.adjusted).toEqual([]);
  });

  it("un nombre vacío o de solo espacios pasa a column_<posición>", () => {
    const out = normalizeResultColumns(cols(["a", "text"], ["", "integer"], ["   ", "text"]));
    expect(out?.columns.map((c) => c.name)).toEqual(["a", "column_2", "column_3"]);
    expect(out?.adjusted).toEqual([
      { position: 1, reason: "empty" },
      { position: 2, reason: "empty" },
    ]);
  });

  it("un nombre de más de 300 caracteres se corta en 300", () => {
    const out = normalizeResultColumns(cols(["x".repeat(450), "text"]));
    expect(out?.columns[0]?.name).toHaveLength(300);
    expect(out?.adjusted).toEqual([{ position: 0, reason: "too_long" }]);
  });

  it("no parte un carácter de dos unidades por la mitad", () => {
    const name = `${"a".repeat(299)}😀${"b".repeat(10)}`;
    const out = normalizeResultColumns(cols([name, "text"]));
    expect(out?.columns[0]?.name).toBe("a".repeat(299));
  });

  it("un nombre de exactamente 300 caracteres no se toca", () => {
    const out = normalizeResultColumns(cols(["y".repeat(300), "text"]));
    expect(out?.columns[0]?.name).toHaveLength(300);
    expect(out?.adjusted).toEqual([]);
  });

  it("lo que sale siempre cabe en el esquema guardado", () => {
    const out = normalizeResultColumns(cols(["", "text"], ["z".repeat(999), "integer"]));
    expect(out).not.toBeNull();
    expect(() =>
      datasetDefinitionDocument.serialize({
        ...emptyDatasetDefinition(),
        columns: out?.columns ?? [],
      }),
    ).not.toThrow();
  });

  it("más columnas que el tope no se guardan", () => {
    const many = Array.from({ length: DATASET_MAX_COLUMNS + 1 }, (_, i) => ({
      name: `c${i}`,
      type: "text" as const,
    }));
    expect(normalizeResultColumns(many)).toBeNull();
    expect(normalizeResultColumns(many.slice(0, DATASET_MAX_COLUMNS))).not.toBeNull();
  });

  it("dos columnas con el mismo nombre se guardan las dos", () => {
    const out = normalizeResultColumns(cols(["a", "text"], ["a", "integer"]));
    expect(out?.columns).toHaveLength(2);
  });
});

describe("mergeMeasuredColumns", () => {
  it("conserva los ajustes de la columna que sigue", () => {
    const before = [
      {
        ...plainColumn("ventas", "decimal"),
        label: "Ventas",
        format: "currency" as const,
        decimals: 2,
      },
    ];
    const after = mergeMeasuredColumns(before, [plainColumn("ventas", "decimal")]);
    expect(after).toEqual(before);
  });

  it("una columna nueva parte sin ajustes", () => {
    const after = mergeMeasuredColumns([], [plainColumn("a", "text")]);
    expect(after).toEqual([plainColumn("a", "text")]);
  });

  it("quita un formato que ya no calza con el tipo y devuelve el rol del tipo", () => {
    const before = [
      { ...plainColumn("ventas", "decimal"), label: "V", format: "currency" as const },
    ];
    const [out] = mergeMeasuredColumns(before, [plainColumn("ventas", "text")]);
    expect(out).toEqual({ ...plainColumn("ventas", "text"), label: "V" });
  });

  it("un rol elegido se conserva mientras el tipo siga siendo del mismo tipo de cosa", () => {
    const before = [{ ...plainColumn("anio", "integer"), role: "dimension" as const }];
    const [out] = mergeMeasuredColumns(before, [plainColumn("anio", "decimal")]);
    expect(out?.role).toBe("dimension");
  });

  it("si el formato se va porque ya no calza, los decimales se van con él", () => {
    const before = [
      { ...plainColumn("ventas", "decimal"), format: "currency" as const, decimals: 2 },
    ];
    const [out] = mergeMeasuredColumns(before, [plainColumn("ventas", "date")]);
    expect(out?.format).toBeNull();
    expect(out?.decimals).toBeNull();
    // What comes out of measuring can always be saved as a version.
    expect(
      checkDatasetDefinition({
        ...emptyDatasetDefinition(),
        columns: out ? [out] : [],
      }),
    ).toEqual([]);
  });

  it("las columnas con el mismo nombre se emparejan por aparición", () => {
    const before = [
      { ...plainColumn("a", "text"), label: "Primera" },
      { ...plainColumn("a", "text"), label: "Segunda" },
    ];
    const out = mergeMeasuredColumns(before, [plainColumn("a", "text"), plainColumn("a", "text")]);
    expect(out.map((c) => c.label)).toEqual(["Primera", "Segunda"]);
  });
});

describe("compareResultSchemas", () => {
  const base = cols(["region", "text"], ["ventas", "decimal"], ["fecha", "date"]);

  it("sin cambios, nada", () => {
    expect(compareResultSchemas(base, base)).toEqual([]);
  });

  it("una columna quitada se nombra", () => {
    expect(compareResultSchemas(base, cols(["region", "text"], ["fecha", "date"]))).toEqual([
      { kind: "removed", column: "ventas", type: "decimal" },
    ]);
  });

  it("una columna renombrada sale como quitada y agregada", () => {
    expect(
      compareResultSchemas(
        base,
        cols(["region", "text"], ["ventas_netas", "decimal"], ["fecha", "date"]),
      ),
    ).toEqual([
      { kind: "removed", column: "ventas", type: "decimal" },
      { kind: "added", column: "ventas_netas", type: "decimal" },
    ]);
  });

  it("un tipo distinto se nombra con el antes y el después", () => {
    expect(
      compareResultSchemas(base, cols(["region", "text"], ["ventas", "text"], ["fecha", "date"])),
    ).toEqual([{ kind: "retyped", column: "ventas", from: "decimal", to: "text" }]);
  });

  it("el orden distinto se nombra", () => {
    const changes = compareResultSchemas(
      base,
      cols(["ventas", "decimal"], ["region", "text"], ["fecha", "date"]),
    );
    // Two columns that swap places: naming one is enough to say what moved.
    expect(changes).toHaveLength(1);
    expect(changes[0]?.kind).toBe("moved");
  });

  it("mover una columna al principio nombra solo esa, aunque haya muchas", () => {
    const many = Array.from({ length: 800 }, (_, i) => ({ name: `c${i}`, type: "text" as const }));
    const last = many[many.length - 1] ?? { name: "", type: "text" as const };
    const moved = [last, ...many.slice(0, -1)];
    expect(compareResultSchemas(many, moved)).toEqual([
      { kind: "moved", column: "c799", from: 799, to: 0 },
    ]);
  });

  it("columnas en orden inverso: se mueven todas menos una", () => {
    const four = cols(["a", "text"], ["b", "text"], ["c", "text"], ["d", "text"]);
    const changes = compareResultSchemas(four, [...four].reverse());
    expect(changes.filter((c) => c.kind === "moved")).toHaveLength(3);
  });

  it("agregar una columna al final no mueve a las demás", () => {
    expect(compareResultSchemas(base, [...base, ...cols(["extra", "text"])])).toEqual([
      { kind: "added", column: "extra", type: "text" },
    ]);
  });

  it("los ajustes de quien edita no cuentan", () => {
    const adjusted = base.map((c) => ({ ...plainColumn(c.name, c.type), label: "Otro" }));
    expect(compareResultSchemas(adjusted, base)).toEqual([]);
  });

  it("las columnas con el mismo nombre no se confunden", () => {
    const twice = cols(["a", "text"], ["a", "integer"]);
    expect(compareResultSchemas(twice, twice)).toEqual([]);
    expect(compareResultSchemas(twice, cols(["a", "text"]))).toEqual([
      { kind: "removed", column: "a", type: "integer" },
    ]);
  });

  it("lo que se guarda como aviso pasa el esquema del documento", () => {
    const changes = compareResultSchemas(base, cols(["region", "text"]));
    const doc = datasetSchemaChangeDocument.serialize({
      versionNumber: 2,
      detectedAt: "2026-11-18T10:00:00.000Z",
      changes,
    });
    expect(datasetSchemaChangeDocument.parse(doc).value.changes).toEqual(changes);
  });
});

describe("el nombre con que un dataset guarda una columna (ADR 0349)", () => {
  it("es el de `normalizeResultColumns`, y aplicarlo otra vez no lo cambia", () => {
    const long = "l".repeat(DATASET_COLUMN_NAME_MAX_LENGTH);
    const names = ["id", " con espacios ", "", "   ", long, `${long}x`, `${long.slice(1)}😀`];
    const stored = names.map(storedColumnName);
    expect(stored).toEqual([
      "id",
      " con espacios ",
      "column_3",
      "column_4",
      long,
      long,
      long.slice(1),
    ]);
    expect(stored.map(storedColumnName)).toEqual(stored);
    const measured = names.map((name) => ({ name, type: "text" as const }));
    expect(normalizeResultColumns(measured)?.columns.map((column) => column.name)).toEqual(stored);
  });
});
