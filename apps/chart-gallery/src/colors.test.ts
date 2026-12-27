import { describe, expect, it } from "vitest";
import { toHex } from "./colors";

describe("toHex", () => {
  it("deja los hexadecimales en seis u ocho cifras en minúsculas", () => {
    expect(toHex("#ABC")).toBe("#aabbcc");
    expect(toHex("#2563EB")).toBe("#2563eb");
    expect(toHex("#2563eb80")).toBe("#2563eb80");
  });

  it("convierte oklch() a sRGB", () => {
    expect(toHex("oklch(1 0 0)")).toBe("#ffffff");
    expect(toHex("oklch(0 0 0)")).toBe("#000000");
    expect(toHex("oklch(0.628 0.2577 29.23)")).toBe("#ff0000");
    expect(toHex("oklch(45.2% 0.3132 264.05)")).toBe("#0000ff");
    expect(toHex("oklch(1 0 0 / 50%)")).toBe("#ffffff80");
  });
});
