/**
 * El registro de tipos de widget de esta instalación (ADR 0166). La lista no está escrita aquí:
 * sale de `packages/widget-*` al armar la app (`@/widgets-generated/server`, el patrón del ADR
 * 0081). Nada en la app nombra un tipo.
 */
import { createWidgetRegistry, type WidgetDefinition, type WidgetRegistry } from "@mixto/widgets";
import { INSTALLED_WIDGETS, type InstalledWidget } from "@/widgets-generated/server";
import { getConfig } from "./config";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object";

/** La definición que exporta el paquete, o por qué no sirve. */
function definitionOf(installed: InstalledWidget): WidgetDefinition | string {
  const exported = installed.exports.widget;
  if (!isRecord(exported) || !isRecord(exported.manifest)) {
    return 'no exporta "widget" con la definición del tipo';
  }
  const definition = exported as unknown as WidgetDefinition;
  if (definition.manifest.type !== installed.type) {
    return `su carpeta es widget-${installed.type} y declara el tipo "${definition.manifest.type}": tienen que ser el mismo`;
  }
  // El navegador carga el componente con lo que exporta `./client`: tiene que ser el mismo `load`
  // del contrato, no otra carga que nadie revisó.
  if (definition.load !== installed.clientLoad) {
    return 'la carga de su definición no es la que exporta "./client"';
  }
  return definition;
}

/**
 * Arma un registro con los paquetes instalados. Con `testWidgets` en falso, los de prueba no se
 * anotan. Un paquete que no sirve no se salta en silencio: se lanza con **todos** los problemas,
 * nombrando cada paquete.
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

/** El registro de la app. Se arma una vez por proceso, con la configuración de la instalación. */
export function getWidgetRegistry(): WidgetRegistry {
  cached ??= buildWidgetRegistry(INSTALLED_WIDGETS, {
    testWidgets: getConfig().ENABLE_TEST_WIDGETS === "1",
  });
  return cached;
}
