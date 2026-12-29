/**
 * What the resources screen (ADR 0091) says of each thing that goes wrong: each problem the routes
 * can answer is translated to a key of `resources.errors`, and that key exists in both languages.
 * The reasons are those `server/resource-load.ts` returns.
 */
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import type { LoadEvent } from "./file-api";
import { resourceLoadProblemOf, resourceProblemOf } from "./resource-api";

const failure = (code: string, details: Record<string, unknown> = {}) => ({
  error: { code, message: "x", details },
});

type Tree = { [key: string]: string | Tree };

/** What a language says in `resources.errors`, by its dotted key (`source.unavailable`). */
function errorKeys(tree: Tree): string[] {
  const section = (tree.resources as Tree).errors as Tree;
  const out: string[] = [];
  const walk = (node: Tree, prefix: string) => {
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === "string") out.push(`${prefix}${key}`);
      else walk(value, `${prefix}${key}.`);
    }
  };
  walk(section, "");
  return out;
}

describe("los problemas de la pantalla de recursos", () => {
  it("traduce cada motivo de las rutas de recursos", () => {
    const cases: [unknown, string][] = [
      [failure("validation_failed", { reason: "not_refreshable" }), "not_refreshable"],
      [failure("validation_failed", { reason: "not_a_resource_source" }), "not_a_resource_source"],
      [
        failure("validation_failed", { reason: "unreadable_resource_load" }),
        "unreadable_resource_load",
      ],
      // What was noted with a version of the connector that is no longer understood.
      [failure("validation_failed", { reason: "newer_version" }), "unreadable_resource_load"],
      // The connector conversion that fails comes out as `internal` (`readStored`), with its
      // reason.
      [failure("internal", { reason: "upgrade_failed" }), "unreadable_resource_load"],
      // Options that do not match the connector fields.
      [
        failure("validation_failed", {
          reason: "invalid_fields",
          problems: [{ field: "path", problem: "required" }],
        }),
        "invalid_options",
      ],
      // The table name is another thing.
      [
        failure("validation_failed", {
          reason: "invalid_fields",
          problems: [{ field: "table", problem: "invalid_name" }],
        }),
        "invalid_table_name",
      ],
      [
        failure("validation_failed", {
          reason: "invalid_fields",
          problems: [{ field: "table", problem: "reserved_name" }],
        }),
        "reserved_table_name",
      ],
      [failure("conflict", { reason: "loading" }), "loading"],
      [failure("conflict", { reason: "table_taken" }), "table_taken"],
      [failure("conflict", { reason: "changed" }), "changed"],
      [failure("conflict", { reason: "table_exists", tableId: "tabla-1" }), "table_exists"],
      [
        failure("validation_failed", { kind: "resource-load", reason: "schema_mismatch" }),
        "invalid_options",
      ],
      [failure("forbidden", { reason: "data_access_restricted" }), "data_access_restricted"],
      [failure("forbidden"), "forbidden"],
      [failure("not_found"), "notFound"],
      [failure("unauthenticated"), "unauthenticated"],
      [failure("internal"), "unexpected"],
      [null, "unexpected"],
      [failure("source_error", { errorClass: "authentication" }), "source.authentication"],
      [failure("source_error", { errorClass: "permission" }), "source.permission"],
      [failure("source_error", { errorClass: "unavailable" }), "source.unavailable"],
      [failure("source_error", { errorClass: "limit_exceeded" }), "source.limit_exceeded"],
      [failure("source_error", { errorClass: "configuration" }), "source.configuration"],
      [failure("source_error", { errorClass: "timeout" }), "source.timeout"],
      [failure("source_error", { errorClass: "syntax" }), "source.other"],
    ];
    for (const [body, key] of cases) {
      expect(resourceProblemOf(body).key, JSON.stringify(body)).toBe(key);
    }
  });

  it("el error que termina una carga trae el detalle de la fuente, si lo hay", () => {
    const event: Extract<LoadEvent, { type: "error" }> = {
      type: "error",
      error: { code: "source_error", message: "m" },
      source: {
        errorClass: "unavailable",
        message: "m",
        sourceMessage: "HTTP 500 on GET /pedidos",
      },
    };
    expect(resourceLoadProblemOf(event)).toEqual({
      key: "source.unavailable",
      values: {},
      detail: "HTTP 500 on GET /pedidos",
    });
    expect(
      resourceLoadProblemOf({
        type: "error",
        error: { code: "conflict", message: "m", details: { reason: "loading" } },
        source: null,
      }).key,
    ).toBe("loading");
    // The name clash discovered on taking the name arrives by the last line, with the table already
    // there: the screen offers to replace it just as if it arrived before starting.
    expect(
      resourceLoadProblemOf({
        type: "error",
        error: {
          code: "conflict",
          message: "m",
          details: { reason: "table_exists", tableId: "tabla-1" },
        },
        source: null,
      }),
    ).toEqual({ key: "table_exists", values: {}, tableId: "tabla-1" });
    expect(
      resourceProblemOf(failure("conflict", { reason: "table_exists", tableId: "t" })),
    ).toEqual({ key: "table_exists", values: {}, tableId: "t" });
  });

  it("la vista previa que no lee el recurso dice dónde, con lo que mandó el conector", () => {
    const body = {
      ...failure("source_error", { errorClass: "configuration" }),
      source: { errorClass: "configuration", message: "m", sourceMessage: "line 2, column 9" },
    };
    expect(resourceProblemOf(body)).toEqual({
      key: "source.configuration",
      values: {},
      detail: "line 2, column 9",
    });
  });

  it("cada clave que puede salir existe en los dos idiomas", () => {
    const produced = new Set<string>([
      "not_refreshable",
      "not_a_resource_source",
      "unreadable_resource_load",
      "invalid_options",
      "invalid_table_name",
      "reserved_table_name",
      "invalid_columns",
      "loading",
      "changed",
      "table_exists",
      "table_taken",
      "data_access_restricted",
      "forbidden",
      "notFound",
      "unauthenticated",
      "unexpected",
      "network",
      ...[
        "configuration",
        "authentication",
        "permission",
        "limit_exceeded",
        "timeout",
        "unavailable",
        "other",
      ].map((name) => `source.${name}`),
    ]);
    for (const tree of [es as Tree, en as Tree]) {
      const known = new Set(errorKeys(tree));
      for (const key of produced) expect(known.has(key), key).toBe(true);
      expect(known.has("detail")).toBe(true);
    }
  });
});
