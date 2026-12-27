import { describe, expect, it } from "vitest";
import { columnLabel, PART_NAME } from "./name";

describe("el nombre de una parte", () => {
  it("se parte en renglones y nunca se corta", () => {
    const classes = PART_NAME.split(" ");
    expect(classes).toEqual(expect.arrayContaining(["min-w-0", "break-words"]));
    const cut = classes.filter((c) =>
      /^(truncate|line-clamp|text-ellipsis|text-clip|overflow-hidden|whitespace-nowrap|text-nowrap)/.test(
        c,
      ),
    );
    expect(cut).toEqual([]);
  });
});

describe("cómo se llama una columna para quien mira", () => {
  const technical = { name: "ventas_netas", type: "decimal", role: "measure" } as const;

  it("con rótulo, el rótulo", () => {
    expect(columnLabel({ ...technical, label: "Ventas" }, "Valor")).toBe("Ventas");
  });

  it("sin rótulo, lo que se pide en su lugar y nunca el nombre técnico", () => {
    expect(columnLabel(technical, "Valor")).toBe("Valor");
    expect(columnLabel(technical, null)).toBeNull();
    expect(columnLabel(undefined, "Valor")).toBe("Valor");
  });
});
