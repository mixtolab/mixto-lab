import { describe, expect, it } from "vitest";
import type { SavedSettingsDto } from "./saved-api";
import { savedFormOf, savedFromForm } from "./saved-form";

const LIMITS = { maxRows: 1000, maxBytes: 10 * 1024 * 1024 };
const SETTINGS: SavedSettingsDto = {
  enabled: true,
  maxRows: 500,
  maxBytes: 1.5 * 1024 * 1024,
  expectedSeconds: 21_600,
  fallback: "unavailable",
};

describe("el formulario de un dataset guardado", () => {
  it("lo guardado va y vuelve igual, con la duración en su unidad más grande", () => {
    const form = savedFormOf(SETTINGS);
    expect(form).toMatchObject({
      maxRows: "500",
      maxSize: "1.5",
      expectedAmount: "6",
      expectedUnit: "hours",
    });
    expect(savedFromForm(form, LIMITS)).toEqual({ settings: SETTINGS });
  });

  it("vacío es el tope de la instalación, y sin frescura declarada", () => {
    const none = { ...SETTINGS, maxRows: null, maxBytes: null, expectedSeconds: null };
    const form = savedFormOf(none);
    expect(form).toMatchObject({ maxRows: "", maxSize: "", expectedAmount: "" });
    expect(savedFromForm(form, LIMITS)).toEqual({ settings: none });
  });

  it("la frescura no tiene tope: diez años valen", () => {
    const form = {
      ...savedFormOf(SETTINGS),
      expectedAmount: "87600",
      expectedUnit: "hours" as const,
    };
    expect(savedFromForm(form, LIMITS)).toEqual({
      settings: { ...SETTINGS, expectedSeconds: 315_360_000 },
    });
  });

  it("dice cada campo que no vale, sin cambiarlo por otro", () => {
    const form = savedFormOf(SETTINGS);
    for (const [part, field] of [
      [{ maxRows: "1001" }, "maxRows"],
      [{ maxRows: "0" }, "maxRows"],
      [{ maxRows: "2.5" }, "maxRows"],
      [{ maxSize: "11" }, "maxSize"],
      [{ maxSize: "-1" }, "maxSize"],
      [{ expectedAmount: "1.5" }, "expectedAmount"],
      [{ expectedAmount: "0" }, "expectedAmount"],
      [{ expectedAmount: "1e300" }, "expectedAmount"],
      [{ expectedAmount: "seis" }, "expectedAmount"],
    ] as const) {
      expect(savedFromForm({ ...form, ...part }, LIMITS), JSON.stringify(part)).toEqual({
        invalid: [field],
      });
    }
  });
});
