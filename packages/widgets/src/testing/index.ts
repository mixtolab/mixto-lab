/**
 * What the widget contract tests use: the fake types, their examples and their frozen copies
 * (`schemas/<type>.v<N>.json`, next to this file). It reads files: it is not exported from the
 * package index.
 *
 * A real widget package does the same with its own files: its frozen copies in `schemas/` and its
 * test, which calls `checkWidgetContract` with them and with its examples.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { freezeVersion, type WholesDeclaration, type WidgetDefinition } from "../manifest";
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

/** One example per version of each fake type. That of `bar` 1 has its counterpart in 2. */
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

/** The frozen copies of a type, read from `dir` (by default, `schemas/`). */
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
 * Writes in `dir` the frozen copies that are missing, and says which it wrote. It never overwrites
 * one: changing a published version is adding another.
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
 * The suite harness for a fake type. With `UPDATE_SCHEMAS=1` in the environment, it first writes
 * the missing copies (`writeMissingFrozen`): that is how that of a new version is written, running
 * `UPDATE_SCHEMAS=1 pnpm --filter @mixto/widgets exec vitest run src/suite.test.ts`.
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

/**
 * A registry with the nine fake types, all with names from the catalog. `wholes`: what the rows of a
 * type are parts of (ADR 0403), by its name; they are put in its current version.
 */
export function mockRegistry(
  wholes: Readonly<Record<string, WholesDeclaration>> = {},
): WidgetRegistry {
  const registry = createWidgetRegistry();
  for (const definition of MOCK_WIDGETS) {
    const { type, version } = definition.manifest;
    const current = definition.versions[version];
    const own =
      Object.hasOwn(wholes, type) && current?.data
        ? { ...current.data, wholes: wholes[type] }
        : null;
    registry.register(
      current && own
        ? {
            ...definition,
            versions: { ...definition.versions, [version]: { ...current, data: own } },
          }
        : definition,
      "catalog",
    );
  }
  return registry;
}

export type { WidgetExample };
