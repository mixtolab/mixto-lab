import { describe, expect, it } from "vitest";
import { cellView, MAX_CELL_CHARS } from "./grid-cells";

describe("celdas de resultados", () => {
  it("nulo y ausente se marcan como nulos", () => {
    expect(cellView(null, "text")).toMatchObject({ isNull: true, text: "" });
    expect(cellView(undefined, "integer")).toMatchObject({ isNull: true });
  });

  it("los números van a la derecha, el resto a la izquierda", () => {
    expect(cellView(12, "integer").align).toBe("end");
    expect(cellView("12.50", "decimal")).toMatchObject({ align: "end", text: "12.50" });
    expect(cellView(1.5, "float").align).toBe("end");
    expect(cellView("2026-01-31", "date").align).toBe("start");
  });

  it("no cambia el valor: fechas y decimales salen como llegaron", () => {
    expect(cellView("2026-01-31T10:00:00Z", "datetime").text).toBe("2026-01-31T10:00:00Z");
    expect(cellView(true, "boolean").text).toBe("true");
    expect(cellView(12345678901234567890n, "integer").text).toBe("12345678901234567890");
  });

  it("los objetos salen como json", () => {
    expect(cellView({ a: 1 }, "json").text).toBe('{"a":1}');
    expect(cellView([1, 2], "json").text).toBe("[1,2]");
  });

  it("corta lo largo", () => {
    const text = cellView("x".repeat(MAX_CELL_CHARS + 50), "text").text;
    expect(text).toHaveLength(MAX_CELL_CHARS + 1);
    expect(text.endsWith("…")).toBe(true);
  });

  it("no se cae con lo que no es json", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(cellView(circular, "json").isNull).toBe(true);
  });
});
