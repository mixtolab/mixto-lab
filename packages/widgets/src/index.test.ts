import { describe, expect, it } from "vitest";
import { PACKAGE_NAME } from "./index";

describe("widgets", () => {
  it("carga el paquete", () => {
    expect(PACKAGE_NAME).toBe("@mixto/widgets");
  });
});
