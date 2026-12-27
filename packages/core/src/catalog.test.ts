import { describe, expect, it } from "vitest";
import {
  CATALOG_MAX_PATH_DEPTH,
  CATALOG_NAME_MAX_LENGTH,
  type CatalogSnapshot,
  catalogSnapshotDocument,
} from "./catalog";
import { DATASET_COLUMN_TYPES } from "./datasets";
import { documentErrorReason } from "./documents";

const valid: CatalogSnapshot = {
  resources: [
    {
      path: ["tienda", "pedidos"],
      kind: "table",
      description: null,
      rowCount: 10,
      columnCount: 1,
      columns: [{ name: "id", type: "integer", sourceType: "int4", nullable: false }],
    },
  ],
  truncated: false,
};

function rejection(raw: unknown) {
  try {
    catalogSnapshotDocument.parse(raw);
  } catch (error) {
    return documentErrorReason(error);
  }
  return null;
}

describe("foto del catálogo", () => {
  it("guardar y leer deja el documento igual, con su versión", () => {
    const stored = catalogSnapshotDocument.serialize(valid);
    expect(stored.schemaVersion).toBe(1);
    const read = catalogSnapshotDocument.parse(stored);
    expect(read.value).toEqual(valid);
    expect(read.upgradedFrom).toBeNull();
  });

  it("una versión más nueva que la app se rechaza sin adivinar", () => {
    expect(rejection({ schemaVersion: 2, resources: [], truncated: false })).toBe("newer_version");
  });

  it("sin versión, o con claves de más, se rechaza", () => {
    expect(rejection({ resources: [], truncated: false })).toBe("missing_version");
    expect(rejection({ schemaVersion: 1, resources: [], truncated: false, extra: 1 })).toBe(
      "schema_mismatch",
    );
  });

  it("una ruta vacía, demasiado honda o con un nombre demasiado largo no calza", () => {
    const withPath = (path: string[]) =>
      rejection({
        schemaVersion: 1,
        truncated: false,
        resources: [{ ...valid.resources[0], path }],
      });
    expect(withPath([])).toBe("schema_mismatch");
    expect(withPath(Array.from({ length: CATALOG_MAX_PATH_DEPTH + 1 }, () => "a"))).toBe(
      "schema_mismatch",
    );
    expect(withPath(["x".repeat(CATALOG_NAME_MAX_LENGTH + 1)])).toBe("schema_mismatch");
    expect(withPath(["a"])).toBeNull();
  });

  it("los tipos de columna son los comunes del contrato de los conectores", () => {
    const withType = (type: string) =>
      rejection({
        schemaVersion: 1,
        truncated: false,
        resources: [
          {
            ...valid.resources[0],
            columns: [{ name: "c", type, sourceType: null, nullable: null }],
          },
        ],
      });
    for (const type of DATASET_COLUMN_TYPES) expect(withType(type)).toBeNull();
    expect(withType("uuid")).toBe("schema_mismatch");
  });
});
