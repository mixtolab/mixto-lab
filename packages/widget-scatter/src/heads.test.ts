import { describe, expect, it } from "vitest";
import { headOf } from "./heads";

const widthOf = (text: string) => text.length * 6;
const of = (title: string) => headOf(title, 4, widthOf);

describe("the name of a measure over its figures", () => {
  it("goes in a line when it is short", () => {
    expect(of("Visits")).toEqual({ across: 36, width: null });
  });

  it("goes in two in the narrowest column where it is read whole", () => {
    expect(of("Health spending")).toEqual({ across: 80, width: "w-20" });
    // «Gasto en salud / por persona»: in the one before, the second line would be cut.
    expect(of("Gasto en salud por persona").width).toBe("w-24");
  });

  it("takes the widest one when a word alone does not fit in the others", () => {
    expect(of("Responsabilidades pendientes").width).toBe("w-28");
    expect(of("Otorrinolaringologicamente hablando").width).toBe("w-32");
  });
});
