/**
 * Lo que usan las pruebas del contrato de widget: los tipos de mentira, sus ejemplos y sus
 * copias congeladas (`schemas/<tipo>.v<N>.json`, junto a este archivo). Lee archivos: no se
 * exporta desde el índice del paquete.
 *
 * Un paquete de widget real hace lo mismo con sus propios archivos: sus copias congeladas en
 * `schemas/` y su prueba, que llama a `checkWidgetContract` con ellas y con sus ejemplos.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { freezeVersion, type WidgetDefinition } from "../manifest";
import { createWidgetRegistry, type WidgetRegistry } from "../registry";
import type { WidgetExample, WidgetHarness } from "../suite";
import { MOCK_WIDGETS } from "./mocks";

export * from "./mocks";

const SCHEMAS = fileURLToPath(new URL("./schemas/", import.meta.url));

const data = (slots: Record<string, string[]>, groupBy: string[], measures: string[]) => ({
  dataset: "ventas",
  params: {},
  shape: {
    ...(groupBy.length > 0 ? { groupBy } : {}),
    measures: measures.map((name) => ({ name, agg: "sum" as const, field: name })),
  },
  slots,
});

const series = data({ axis: ["fecha"], values: ["venta"] }, ["fecha"], ["venta"]);

/** Un ejemplo por versión de cada tipo de mentira. El de `bar` 1 tiene su par en la 2. */
export const MOCK_EXAMPLES: Readonly<Record<string, WidgetHarness["examples"]>> = {
  "kpi-card": {
    1: {
      basic: {
        parts: { options: { format: "currency" }, data: data({ value: ["venta"] }, [], ["venta"]) },
      },
    },
  },
  table: {
    1: {
      basic: {
        parts: {
          options: {
            totals: true,
            columns: [{ field: { kind: "field", field: "venta" }, width: "wide" }],
          },
          data: data({ rows: ["tienda"], values: ["venta"] }, ["tienda"], ["venta"]),
        },
      },
    },
  },
  line: { 1: { basic: { parts: { options: {}, data: series } } } },
  bar: {
    1: { basic: { parts: { options: { orientation: "horizontal" }, data: series } } },
    2: { basic: { parts: { options: { orientation: "horizontal" }, data: series } } },
  },
  select: {
    1: {
      basic: {
        parts: {
          options: { search: true },
          interactions: [{ on: "change", action: "set_variable", variable: "region" }],
        },
        variables: { region: { type: "choice", default: null } },
      },
    },
  },
  "date-range-picker": {
    1: {
      basic: {
        parts: {
          options: { shortcuts: ["this_month"] },
          interactions: [{ on: "change", action: "set_variable", variable: "periodo" }],
        },
        variables: {
          periodo: {
            type: "date_range",
            default: { kind: "relative", preset: "this_month", days: null, previous: false },
          },
        },
      },
    },
  },
  tabs: { 1: { basic: { parts: { options: { tabs: [{ id: "resumen", label: "Resumen" }] } } } } },
  text: { 1: { basic: { parts: { options: { text: "Notas del período." } } } } },
  "chart-spec": {
    1: {
      basic: {
        parts: {
          options: {
            spec: { layers: [{ mark: { type: "line" }, encoding: { y: { field: "venta" } } }] },
          },
          data: data({ x: ["fecha"], y: ["venta"] }, ["fecha"], ["venta"]),
        },
      },
    },
  },
};

const frozenPath = (dir: string, type: string, version: number) =>
  join(dir, `${type}.v${version}.json`);

/** Las copias congeladas de un tipo, leídas de `dir` (por defecto, `schemas/`). */
export function readFrozen(
  definition: WidgetDefinition,
  dir: string = SCHEMAS,
): Record<number, unknown> {
  const out: Record<number, unknown> = {};
  for (let v = 1; v <= definition.manifest.version; v += 1) {
    const path = frozenPath(dir, definition.manifest.type, v);
    if (existsSync(path)) out[v] = JSON.parse(readFileSync(path, "utf8"));
  }
  return out;
}

/**
 * Escribe en `dir` las copias congeladas que faltan, y dice cuáles escribió. Nunca sobrescribe
 * una: cambiar una versión publicada es sumar otra.
 */
export function writeMissingFrozen(definition: WidgetDefinition, dir: string = SCHEMAS): string[] {
  const written: string[] = [];
  for (let v = 1; v <= definition.manifest.version; v += 1) {
    const path = frozenPath(dir, definition.manifest.type, v);
    const decl = definition.versions[v];
    if (!existsSync(path) && decl) {
      writeFileSync(path, `${JSON.stringify(freezeVersion(decl), null, 2)}\n`);
      written.push(path);
    }
  }
  return written;
}

/**
 * El arnés de la suite para un tipo de mentira. Con `UPDATE_SCHEMAS=1` en el ambiente, primero
 * escribe las copias que faltan (`writeMissingFrozen`): así se escribe la de una versión nueva,
 * corriendo `UPDATE_SCHEMAS=1 pnpm --filter @mixto/widgets exec vitest run src/suite.test.ts`.
 */
export function mockHarness(
  definition: WidgetDefinition,
  { env = process.env, dir = SCHEMAS }: { env?: NodeJS.ProcessEnv; dir?: string } = {},
): WidgetHarness {
  if (env.UPDATE_SCHEMAS === "1") writeMissingFrozen(definition, dir);
  return {
    frozen: readFrozen(definition, dir),
    examples: MOCK_EXAMPLES[definition.manifest.type] ?? {},
  };
}

/** Un registro con los nueve tipos de mentira, todos con nombres del catálogo. */
export function mockRegistry(): WidgetRegistry {
  const registry = createWidgetRegistry();
  for (const definition of MOCK_WIDGETS) registry.register(definition, "catalog");
  return registry;
}

export type { WidgetExample };
