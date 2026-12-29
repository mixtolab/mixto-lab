import { describe, expect, it } from "vitest";
import { z } from "zod";
import { type DocumentErrorReason, defineDocument, documentErrorReason } from "./documents";
import { isAppError, toPublicError } from "./errors";

// A made-up document with three versions: 2 splits "label" into "title" and "subtitle", and 3 adds
// "tags".
const v1 = z.object({ label: z.string() }).strict();
const v2 = z.object({ title: z.string(), subtitle: z.string() }).strict();
const v3 = z
  .object({ title: z.string(), subtitle: z.string(), tags: z.array(z.string()) })
  .strict();
const splitLabel = (prev: unknown) => {
  const { label } = v1.parse(prev);
  const [title = "", subtitle = ""] = label.split(" | ");
  return { title, subtitle };
};
const card = defineDocument({
  kind: "card",
  versions: { 1: v1, 2: v2 },
  current: v2,
  upgrades: { 1: splitLabel },
});
const tagged = defineDocument({
  kind: "card",
  versions: { 1: v1, 2: v2, 3: v3 },
  current: v3,
  upgrades: { 1: splitLabel, 2: (prev) => ({ ...v2.parse(prev), tags: [] }) },
});

/** Runs something that must fail and returns its error. */
const failure = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected it to throw");
};
const outcome = (
  fn: () => unknown,
): { code: string | null; reason: DocumentErrorReason | null } => {
  const error = failure(fn);
  return { code: isAppError(error) ? error.code : null, reason: documentErrorReason(error) };
};
const rejectedFor = (reason: DocumentErrorReason) => ({ code: "validation_failed", reason });

describe("documentos con versión: leer", () => {
  it("abre un documento de la versión anterior ya convertido", () => {
    expect(card.parse({ schemaVersion: 1, label: "Ventas | por mes" })).toEqual({
      value: { title: "Ventas", subtitle: "por mes" },
      upgradedFrom: 1,
    });
  });

  it("abre un documento de la versión actual sin convertir", () => {
    expect(card.parse({ schemaVersion: 2, title: "a", subtitle: "b" })).toEqual({
      value: { title: "a", subtitle: "b" },
      upgradedFrom: null,
    });
  });

  it("convierte paso a paso, sin saltarse versiones", () => {
    expect(tagged.parse({ schemaVersion: 1, label: "Ventas | por mes" })).toEqual({
      value: { title: "Ventas", subtitle: "por mes", tags: [] },
      upgradedFrom: 1,
    });
    expect(tagged.parse({ schemaVersion: 2, title: "a", subtitle: "b" })).toEqual({
      value: { title: "a", subtitle: "b", tags: [] },
      upgradedFrom: 2,
    });
  });

  it("no toca el documento que recibe", () => {
    const stored = { schemaVersion: 1, label: "Ventas | por mes" };
    const copy = structuredClone(stored);
    tagged.parse(stored);
    expect(stored).toEqual(copy);
  });

  it("rechaza lo que no es un objeto", () => {
    for (const raw of ["texto", 7, null, undefined, [{ schemaVersion: 2 }]]) {
      expect(outcome(() => card.parse(raw))).toEqual(rejectedFor("not_an_object"));
    }
  });

  it("rechaza un documento sin versión o con una versión que no es un entero desde 1", () => {
    for (const schemaVersion of [undefined, null, "2", 0, -1, 1.5, Number.NaN, 2 ** 60, true]) {
      expect(outcome(() => card.parse({ schemaVersion, title: "a", subtitle: "b" }))).toEqual(
        rejectedFor("missing_version"),
      );
    }
  });

  it("rechaza un documento de una versión más nueva y dice que es por eso", () => {
    const error = failure(() => card.parse({ schemaVersion: 3, title: "a", subtitle: "b" }));
    expect(documentErrorReason(error)).toBe("newer_version");
    // Even if it matches the current version, it is not guessed: another version of the app wrote
    // it.
    expect(toPublicError(error)).toMatchObject({
      code: "validation_failed",
      details: { kind: "card", reason: "newer_version", schemaVersion: 3, currentVersion: 2 },
    });
  });

  it("rechaza un documento que no calza con la versión que declara", () => {
    // It declares 1 but brings the shape of 2; and the other way round.
    expect(outcome(() => card.parse({ schemaVersion: 1, title: "a", subtitle: "b" }))).toEqual(
      rejectedFor("schema_mismatch"),
    );
    expect(outcome(() => card.parse({ schemaVersion: 2, label: "a" }))).toEqual(
      rejectedFor("schema_mismatch"),
    );
    // An unknown key is not silently discarded.
    expect(
      outcome(() => card.parse({ schemaVersion: 2, title: "a", subtitle: "b", x: 1 })),
    ).toEqual(rejectedFor("schema_mismatch"));
  });

  it("si la conversión falla, el error es de la app y no del documento", () => {
    const boom = new Error("boom");
    const throws = defineDocument({
      kind: "card",
      versions: { 1: v1, 2: v2 },
      current: v2,
      upgrades: {
        1: () => {
          throw boom;
        },
      },
    });
    const wrong = defineDocument({
      kind: "card",
      versions: { 1: v1, 2: v2 },
      current: v2,
      upgrades: { 1: () => ({ title: "sin subtítulo" }) },
    });
    for (const doc of [throws, wrong]) {
      const error = failure(() => doc.parse({ schemaVersion: 1, label: "a" }));
      expect(isAppError(error) && error.code).toBe("internal");
      expect(documentErrorReason(error)).toBe("upgrade_failed");
      expect(toPublicError(error)).toEqual({ code: "internal", message: "Internal error" });
    }
    expect(failure(() => throws.parse({ schemaVersion: 1, label: "a" }))).toHaveProperty(
      "cause",
      boom,
    );
  });
});

describe("documentos con versión: guardar", () => {
  it("guarda siempre con la versión actual", () => {
    expect(card.serialize({ title: "a", subtitle: "b" })).toEqual({
      schemaVersion: 2,
      title: "a",
      subtitle: "b",
    });
  });

  it("lo guardado se vuelve a abrir igual", () => {
    const value = { title: "a", subtitle: "b", tags: ["x"] };
    expect(tagged.parse(tagged.serialize(value))).toEqual({ value, upgradedFrom: null });
  });

  it("rechaza un valor que no calza con la versión actual", () => {
    expect(outcome(() => card.serialize({ title: "a" } as never))).toEqual(
      rejectedFor("schema_mismatch"),
    );
  });

  it("la clave de la versión es reservada: el contenido no puede pisarla", () => {
    const anyKeys = z.record(z.string(), z.unknown());
    const open = defineDocument({
      kind: "open",
      versions: { 1: anyKeys },
      current: anyKeys,
      upgrades: {},
    });
    expect(open.serialize({ a: 1 })).toEqual({ schemaVersion: 1, a: 1 });
    expect(outcome(() => open.serialize({ a: 1, schemaVersion: 99 }))).toEqual(
      rejectedFor("reserved_key"),
    );
  });
});

describe("documentos con versión: declarar", () => {
  it("no se puede definir una versión nueva sin su conversión", () => {
    expect(() =>
      defineDocument({ kind: "x", versions: { 1: v1, 2: v2 }, current: v2, upgrades: {} }),
    ).toThrow(/missing upgrade from version 1 to 2/);
  });

  it("las versiones van de 1 a N sin saltos y la actual es la última", () => {
    const upgrades = { 1: (p: unknown) => p };
    expect(() =>
      defineDocument({ kind: "x", versions: { 1: v1, 3: v2 }, current: v2, upgrades }),
    ).toThrow(/without gaps/);
    expect(() =>
      defineDocument({ kind: "x", versions: { 0: v1, 1: v2 }, current: v2, upgrades }),
    ).toThrow(/without gaps/);
    expect(() =>
      defineDocument({ kind: "x", versions: { 1: v1, 2: v2 }, current: v1, upgrades }),
    ).toThrow(/highest version/);
    expect(() => defineDocument({ kind: "x", versions: {}, current: v1, upgrades: {} })).toThrow(
      /highest version/,
    );
  });

  it("no acepta una conversión que no lleva a ninguna versión", () => {
    expect(() =>
      defineDocument({
        kind: "x",
        versions: { 1: v1, 2: v2 },
        current: v2,
        upgrades: { 1: splitLabel, 2: (p) => p },
      }),
    ).toThrow(/upgrade from version 2 has no version 3/);
  });

  it("el nombre del tipo sirve para nombrar archivos", () => {
    for (const kind of ["", "Card", "card.v2", "../card", "card tema"]) {
      expect(() =>
        defineDocument({ kind, versions: { 1: v1 }, current: v1, upgrades: {} }),
      ).toThrow(/kind must be/);
    }
  });

  it("una definición no se puede cambiar después de creada", () => {
    expect(Object.isFrozen(card)).toBe(true);
    expect(Object.isFrozen(card.versions)).toBe(true);
    expect(Object.isFrozen(card.upgrades)).toBe(true);
  });
});
