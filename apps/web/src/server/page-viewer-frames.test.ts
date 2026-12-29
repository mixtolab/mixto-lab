/** Which cells draw a card: it comes from what a type declares, never from its name (ADR 0296). */
import type { PreparedWidget } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { frameOf } from "./page-viewer";

const prepared = (values: object) => ({ status: "ready", ...values }) as unknown as PreparedWidget;

describe("the frame of a cell", () => {
  it("leaves a container without a card", () => {
    expect(frameOf(prepared({ category: "structure", areas: ["body"] }))).toBe("plain");
  });

  it("keeps controls bare and everything else in a card", () => {
    expect(frameOf(prepared({ category: "controls" }))).toBe("bare");
    expect(frameOf(prepared({ category: "indicators" }))).toBe("card");
  });

  it("cards a container that cannot be drawn, so its error can be read", () => {
    expect(
      frameOf(prepared({ status: "unavailable", category: "structure", areas: ["body"] })),
    ).toBe("card");
  });
});
