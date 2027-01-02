import { describe, expect, it } from "vitest";
import { periodText } from "./period";

const said = (from: string, to: string, locale = "es") => periodText({ from, to }, { locale });

describe("a period in a few words", () => {
  it("is its number if it is a whole year, and its months if they are whole", () => {
    expect(said("2025-01-01", "2025-12-31")).toEqual({
      text: "2025",
      bare: "2025",
      whole: true,
    });
    expect(said("2024-01-01", "2025-12-31")).toMatchObject({ text: "2024–2025", whole: true });
    expect(said("2025-12-01", "2025-12-31")).toEqual({
      text: "dic 2025",
      bare: "dic",
      whole: true,
    });
    expect(said("2025-01-01", "2025-03-31").text).toMatch(/^ene\s–\smar 2025$/u);
    expect(said("2025-11-01", "2026-02-28").text).toBe("nov 2025 – feb 2026");
    expect(said("2025-12-01", "2025-12-31", "en").text).toBe("Dec 2025");
  });

  it("leaves out the dot some languages cut a month with", () => {
    expect(said("2025-12-01", "2025-12-31", "es-CL").text).toBe("dic 2025");
    expect(said("2025-11-01", "2026-02-28", "es-CL").text).toBe("nov 2025 – feb 2026");
  });

  it("knows how long February is", () => {
    expect(said("2024-02-01", "2024-02-29").whole).toBe(true);
    expect(said("2024-02-01", "2024-02-28").whole).toBe(false);
    expect(said("2025-02-01", "2025-02-28").whole).toBe(true);
  });

  it("goes from day to day, with its year, when it is a part of a month", () => {
    const part = said("2025-09-01", "2025-09-28");
    expect(part.whole).toBe(false);
    expect(part.text).toMatch(/1\D+28\D+sept\D+2025/u);
    expect(said("2025-09-14", "2025-09-14").text).toMatch(/14\D+sept\D+2025/u);
  });

  it("does not break with a date it cannot read", () => {
    expect(said("x", "y")).toMatchObject({ text: expect.any(String), whole: false });
  });
});
