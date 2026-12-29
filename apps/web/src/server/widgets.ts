/**
 * The registry of widget types of this installation (ADR 0166). The list is not written here: it
 * comes from `packages/widget-*` on building the app (`@/widgets-generated/server`, the pattern of
 * ADR 0081). Nothing in the app names a type.
 */
import { createWidgetRegistry, type WidgetDefinition, type WidgetRegistry } from "@mixto/widgets";
import { INSTALLED_WIDGETS, type InstalledWidget } from "@/widgets-generated/server";
import { getConfig } from "./config";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object";

/** The definition the package exports, or why it does not serve. */
function definitionOf(installed: InstalledWidget): WidgetDefinition | string {
  const exported = installed.exports.widget;
  if (!isRecord(exported) || !isRecord(exported.manifest)) {
    return 'no exporta "widget" con la definición del tipo';
  }
  const definition = exported as unknown as WidgetDefinition;
  if (definition.manifest.type !== installed.type) {
    return `su carpeta es widget-${installed.type} y declara el tipo "${definition.manifest.type}": tienen que ser el mismo`;
  }
  // The browser loads the component with what `./client` exports: it has to be the same `load` as
  // that of the contract, not another load nobody reviewed.
  if (definition.load !== installed.clientLoad) {
    return 'la carga de su definición no es la que exporta "./client"';
  }
  return definition;
}

/**
 * Builds a registry with the installed packages. With `testWidgets` false, the test ones are not
 * registered. A package that does not serve is not skipped in silence: it throws with **all** the
 * problems, naming each package.
 */
export function buildWidgetRegistry(
  installed: readonly InstalledWidget[],
  { testWidgets }: { testWidgets: boolean },
): WidgetRegistry {
  const registry = createWidgetRegistry();
  const problems: string[] = [];
  for (const widget of installed) {
    if (widget.testOnly && !testWidgets) continue;
    const definition = definitionOf(widget);
    if (typeof definition === "string") {
      problems.push(`${widget.package}: ${definition}`);
      continue;
    }
    try {
      registry.register(definition, widget.origin);
    } catch (error) {
      const details = error instanceof Error ? error.message : String(error);
      const found = isRecord(error) && isRecord(error.details) ? error.details.problems : undefined;
      problems.push(`${widget.package}: ${details}${found ? ` ${JSON.stringify(found)}` : ""}`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`Widgets que no se pueden registrar:\n${problems.join("\n")}`);
  }
  return registry;
}

let cached: WidgetRegistry | undefined;

/** The app registry. It is built once per process, with the installation configuration. */
export function getWidgetRegistry(): WidgetRegistry {
  cached ??= buildWidgetRegistry(INSTALLED_WIDGETS, {
    testWidgets: getConfig().ENABLE_TEST_WIDGETS === "1",
  });
  return cached;
}
