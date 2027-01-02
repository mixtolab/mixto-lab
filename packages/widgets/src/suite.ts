/**
 * The contract suite of a widget type (ADR 0157). Every type, from the catalog or from a third
 * party, passes it in its own test. It answers with problems in the format of the page document:
 * `{ path, reason, params }`, with the path inside the definition or the harness.
 *
 * What it looks at, in order:
 * 1. The definition (`checkWidgetDefinition`) and that its name is of its space, taken from the
 *    name (`x-` is from outside). If it fails, it does not go on: the rest assumes it valid.
 * 2. That each version is the same as its frozen copy: options, slots, additional shapes, events
 *    and areas. Changing a published version fails: another has to be added with its conversion.
 * 3. That each version has at least one example, and that each example validates inside a page,
 *    against the registry, in its version and without converting: the conversion is step 4.
 * 4. That the conversion of each example of version N gives exactly its pair of N+1 (same name),
 *    and that it does not take areas from a container: its children would be left without a place.
 * 5. That the component loads, within `loadTimeoutMs`.
 */
import { jsonPointer, PAGE_BREAKPOINTS, pageDocument } from "@mixto/core";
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
  /** The frozen copy of a version's options schema is missing. `params.expected` brings it. */
  "missing_frozen",
  /** A frozen copy of a version that does not exist. */
  "unknown_frozen",
  /** The version is not its frozen copy (`freezeVersion`): a published version changed. */
  "frozen_mismatch",
  /** A version without examples. */
  "missing_example",
  /** An example of version N without its pair in N+1. */
  "missing_upgraded_example",
  /** The conversion of an example does not give its pair. */
  "upgrade_mismatch",
  /** The conversion threw an error with an example. `params.example`. */
  "upgrade_failed",
  /** The conversion takes an area from a container. `params.area`. */
  "area_removed",
  /** The component did not load. `params.detail`: `rejected`, `timeout` or `empty`. */
  "load_failed",
] as const;
export type WidgetSuiteReason = (typeof WIDGET_SUITE_REASONS)[number];

/** A widget example in a version: its parts and the page variables it names. */
export interface WidgetExample {
  readonly parts: WidgetParts;
  readonly variables?: Readonly<Record<string, unknown>>;
}

export interface WidgetHarness {
  /** The frozen copy of each version: `schemas/<type>.v<N>.json` of the widget package. */
  readonly frozen: Readonly<Record<number, unknown>>;
  /** Examples by version and name. */
  readonly examples: Readonly<Record<number, Readonly<Record<string, WidgetExample>>>>;
  /** Deadline of the component load. By default, 5 s; the suite cuts it. */
  readonly loadTimeoutMs?: number;
}

/** The dataset the suite gives an example with data. Invented. */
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

/**
 * Two equal JSON values, without looking at key order. Without `node:`: the package goes to the browser.
 */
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

/** A page of a single widget around the example, with the recommended size. */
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
    // Today's: a type may use what pages take now. What was saved before is valid in it as it is.
    schemaVersion: pageDocument.currentVersion,
    title: "Ejemplo",
    datasets: parts.data ? { [parts.data.dataset]: { id: EXAMPLE_DATASET_ID } } : {},
    models: {},
    measures: {},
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
 * The path of a problem of the example page, taken to the example. What is in the parts or in the
 * variables has its place in the harness; the rest was built by the suite (identity, layout), and
 * goes to the whole example, without inventing a path the harness does not have.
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
    // `load` threw before returning a promise.
    return [problem(["load"], "load_failed", { detail: "rejected" })];
  } finally {
    clearTimeout(timer);
  }
}

/** Runs the suite over a type. Without problems, the type meets the contract. */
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

  // 2. Frozen copies.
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

  // 3. Examples that validate in their version. They are validated with the registry's copy, like a
  //    page.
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

  // 4. Conversions: each example gives its pair, and takes no areas from a container.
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

  // 5. The component loads.
  out.push(...(await loadProblems(definition, harness.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS)));
  return out;
}
