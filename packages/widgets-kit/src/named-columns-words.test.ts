import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { namesIn, spanIn } from "./named-columns";
import { writers } from "./numbers";

/** The names of the columns of a chart are words of the screen, with any format (ADR 0372). */
const environment = { locale: "es-CL", words: "en", timeZone: "UTC", weekStart: 1 } as const;
const write = writers({ environment, reasonText: (reason) => `(${reason})` });
const plain = (text: string | null) => text?.replace(/\s/gu, " ");
const main = { restRow: null } as unknown as WidgetResult;
const axis = (values: readonly string[]) => ({
  column: { name: "day", type: "date", role: "dimension" } as const,
  values,
});

describe("the names of the columns, in English with the format of Chile", () => {
  it("months", () => {
    const months = axis(["2026-10-01", "2026-11-01", "2026-12-01"]);
    expect(namesIn(main, months, "Others", write, environment)).toEqual([
      "October 2026",
      "November 2026",
      "December 2026",
    ]);
    expect(plain(spanIn(months, { from: 0, to: 2 }, write, environment))).toBe("Oct – Dec 2026");
    const year = axis(
      Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}-01`),
    );
    expect(spanIn(year, { from: 0, to: 11 }, write, environment)).toBe("2026");
    expect(spanIn(year, { from: 1, to: 1 }, write, environment)).toBe("Feb 2026");
  });

  it("days", () => {
    const days = axis(["2026-12-26", "2026-12-27"]);
    expect(namesIn(main, days, "Others", write, environment)).toEqual(["Dec 26", "Dec 27"]);
    expect(plain(spanIn(days, { from: 0, to: 1 }, write, environment))).toBe("Dec 26 – 27");
  });
});
