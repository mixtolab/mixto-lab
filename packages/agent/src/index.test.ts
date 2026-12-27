import { describe, expect, it } from "vitest";
import { PACKAGE_NAME } from "./index";

describe("agent", () => {
  it("carga el paquete", () => {
    expect(PACKAGE_NAME).toBe("@mixto/agent");
  });
});
