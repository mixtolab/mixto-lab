/**
 * La suite de contrato de un tipo de widget (ADR 0157). Todo tipo, del catálogo o de un tercero,
 * la pasa en su propia prueba. Responde con problemas en el formato del documento de página:
 * `{ path, reason, params }`, con la ruta dentro de la definición o del arnés.
 *
 * Qué mira, en orden:
 * 1. La definición (`checkWidgetDefinition`) y que su nombre sea de su espacio, sacado del nombre
 *    (`x-` es de afuera). Si falla, no sigue: lo demás la supone válida.
 * 2. Que cada versión sea igual a su copia congelada: opciones, ranuras, formas adicionales,
 *    eventos y áreas. Cambiar una versión publicada falla: hay que sumar otra con su conversión.
 * 3. Que cada versión tenga al menos un ejemplo, y que cada ejemplo valide dentro de una página,
 *    contra el registro, en su versión y sin convertir: la conversión es el paso 4.
 * 4. Que la conversión de cada ejemplo de la versión N dé exactamente su par de la N+1 (mismo
 *    nombre), y que no le quite áreas a un contenedor: sus hijos quedarían sin lugar.
 * 5. Que el componente cargue, dentro de `loadTimeoutMs`.
 */
import { jsonPointer, PAGE_BREAKPOINTS } from "@mixto/core";
import {
  areasOf,
  checkWidgetDefinition,
  type DefinitionProblem,
  freezeVersion,
  typeNameProblems,
  type WidgetDefinition,
  type WidgetParts,
  widgetTypeOrigin,
} from "./manifest";
import { validatePageWidgetsInVersion } from "./page";
import { createWidgetRegistry } from "./registry";

export const WIDGET_SUITE_REASONS = [
  /** Falta la copia congelada del esquema de opciones de una versión. `params.expected` la trae. */
  "missing_frozen",
  /** Una copia congelada de una versión que no existe. */
  "unknown_frozen",
  /** La versión no es su copia congelada (`freezeVersion`): cambió una versión publicada. */
  "frozen_mismatch",
  /** Una versión sin ejemplos. */
  "missing_example",
  /** Un ejemplo de la versión N sin su par en la N+1. */
  "missing_upgraded_example",
  /** La conversión de un ejemplo no da su par. */
  "upgrade_mismatch",
  /** La conversión lanzó un error con un ejemplo. `params.example`. */
  "upgrade_failed",
  /** La conversión le quita un área a un contenedor. `params.area`. */
  "area_removed",
  /** El componente no cargó. `params.detail`: `rejected`, `timeout` o `empty`. */
  "load_failed",
] as const;
export type WidgetSuiteReason = (typeof WIDGET_SUITE_REASONS)[number];

/** Un ejemplo de widget en una versión: sus partes y las variables de página que nombra. */
export interface WidgetExample {
  readonly parts: WidgetParts;
  readonly variables?: Readonly<Record<string, unknown>>;
}

export interface WidgetHarness {
  /** La copia congelada de cada versión: `schemas/<tipo>.v<N>.json` del paquete del widget. */
  readonly frozen: Readonly<Record<number, unknown>>;
  /** Ejemplos por versión y nombre. */
  readonly examples: Readonly<Record<number, Readonly<Record<string, WidgetExample>>>>;
  /** Plazo de la carga del componente. Por defecto, 5 s; lo corta la suite. */
  readonly loadTimeoutMs?: number;
}

/** El dataset que la suite le da a un ejemplo con datos. Inventado. */
const EXAMPLE_DATASET_ID = "0195f3a0-0000-7000-8000-000000000001";
const DEFAULT_LOAD_TIMEOUT_MS = 5000;

const problem = (
  path: readonly PropertyKey[],
  reason: WidgetSuiteReason,
  params: DefinitionProblem["params"] = {},
): DefinitionProblem => ({ path: jsonPointer(path), reason, params });

const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value) ?? "null");

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Dos valores JSON iguales, sin mirar el orden de las claves. Sin `node:`: el paquete va al navegador. */
function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((x, i) => sameJson(x, b[i]))
    );
  }
  if (isRecord(a) && isRecord(b)) {
    const ka = Object.keys(a);
    return (
      ka.length === Object.keys(b).length &&
      ka.every((k) => Object.hasOwn(b, k) && sameJson(a[k], b[k]))
    );
  }
  return a === b;
}

/** Una página de un solo widget alrededor del ejemplo, con el tamaño recomendado. */
function examplePage(definition: WidgetDefinition, version: number, example: WidgetExample) {
  const decl = definition.versions[version];
  const layout = Object.fromEntries(
    PAGE_BREAKPOINTS.map((bp) => {
      const size = decl?.size[bp].recommended ?? { w: 12, h: 1 };
      return [bp, { x: 0, y: 0, w: size.w, h: size.h }];
    }),
  );
  const { parts } = example;
  return {
    schemaVersion: 1,
    title: "Ejemplo",
    datasets: parts.data ? { [parts.data.dataset]: { id: EXAMPLE_DATASET_ID } } : {},
    variables: example.variables ?? {},
    widgets: [
      {
        id: "ejemplo",
        type: definition.manifest.type,
        typeVersion: version,
        layout,
        ...parts,
      },
    ],
  };
}

/**
 * La ruta de un problema de la página de ejemplo, llevada al ejemplo. Lo que está en las partes o
 * en las variables tiene su lugar en el arnés; lo demás lo armó la suite (identidad, disposición),
 * y va al ejemplo entero, sin inventar una ruta que el arnés no tiene.
 */
function examplePath(path: string, at: string): string {
  const parts = /^\/widgets\/0(\/(?:options|data|interactions)(?:\/.*)?)$/.exec(path);
  if (parts) return `${at}/parts${parts[1]}`;
  if (path === "/variables" || path.startsWith("/variables/")) return `${at}${path}`;
  return at;
}

async function loadProblems(
  definition: WidgetDefinition,
  timeoutMs: number,
): Promise<DefinitionProblem[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    const result = await Promise.race([
      definition.load().then(
        (component) => (component === undefined || component === null ? "empty" : "ok"),
        () => "rejected" as const,
      ),
      timeout,
    ]);
    return result === "ok" ? [] : [problem(["load"], "load_failed", { detail: result })];
  } catch {
    // `load` lanzó antes de devolver una promesa.
    return [problem(["load"], "load_failed", { detail: "rejected" })];
  } finally {
    clearTimeout(timer);
  }
}

/** Corre la suite sobre un tipo. Sin problemas, el tipo cumple el contrato. */
export async function checkWidgetContract(
  definition: WidgetDefinition,
  harness: WidgetHarness,
): Promise<DefinitionProblem[]> {
  const { type } = definition.manifest;
  const fromDefinition = checkWidgetDefinition(definition);
  if (fromDefinition.length === 0) {
    fromDefinition.push(...typeNameProblems(type, widgetTypeOrigin(type)));
  }
  if (fromDefinition.length > 0) return fromDefinition;
  const out: DefinitionProblem[] = [];
  const current = definition.manifest.version;
  const versions = Array.from({ length: current }, (_, i) => i + 1);

  // 2. Copias congeladas.
  for (const v of versions) {
    const decl = definition.versions[v];
    if (!decl) continue;
    const expected = freezeVersion(decl);
    if (!Object.hasOwn(harness.frozen, v)) {
      out.push(problem(["frozen", v], "missing_frozen", { expected: JSON.stringify(expected) }));
    } else if (!sameJson(asJson(harness.frozen[v]), expected)) {
      out.push(problem(["versions", v], "frozen_mismatch"));
    }
  }
  for (const key of Object.keys(harness.frozen)) {
    if (!versions.includes(Number(key))) out.push(problem(["frozen", key], "unknown_frozen"));
  }

  // 3. Ejemplos que validan en su versión. Se validan con la copia del registro, como una página.
  const registry = createWidgetRegistry();
  registry.register(definition, widgetTypeOrigin(type));
  const registered = registry.require(type);
  for (const v of versions) {
    const examples = harness.examples[v] ?? {};
    if (Object.keys(examples).length === 0) out.push(problem(["examples", v], "missing_example"));
    for (const [name, example] of Object.entries(examples)) {
      const at = jsonPointer(["examples", v, name]);
      const result = validatePageWidgetsInVersion(examplePage(definition, v, example), registry);
      if (!result.ok) {
        for (const p of result.problems) out.push({ ...p, path: examplePath(p.path, at) });
      }
    }
  }

  // 4. Conversiones: cada ejemplo da su par, y no le quita áreas a un contenedor.
  for (const v of versions.slice(0, -1)) {
    const upgrade = registered.upgrades[v];
    const from = registered.versions[v];
    const to = registered.versions[v + 1];
    if (!upgrade || !from || !to) continue;
    for (const [name, example] of Object.entries(harness.examples[v] ?? {})) {
      const pair = harness.examples[v + 1]?.[name];
      if (!pair) {
        out.push(problem(["examples", v + 1, name], "missing_upgraded_example"));
        continue;
      }
      let converted: WidgetParts;
      try {
        converted = upgrade(structuredClone(example.parts));
      } catch {
        out.push(problem(["upgrades", v], "upgrade_failed", { example: name }));
        continue;
      }
      if (!sameJson(asJson(converted), asJson(pair.parts))) {
        out.push(problem(["examples", v + 1, name, "parts"], "upgrade_mismatch"));
        continue;
      }
      const before = registry.parseOptions(type, v, example.parts.options);
      const after = registry.parseOptions(type, v + 1, pair.parts.options);
      if (!before?.success || !after?.success) continue;
      const kept = new Set(areasOf(to, after.data) ?? []);
      for (const area of areasOf(from, before.data) ?? []) {
        if (!kept.has(area)) {
          out.push(
            problem(["examples", v + 1, name, "parts", "options"], "area_removed", { area }),
          );
        }
      }
    }
  }

  // 5. El componente carga.
  out.push(...(await loadProblems(definition, harness.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS)));
  return out;
}
