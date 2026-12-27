/**
 * Lo que necesitan las rutas de páginas además del servicio: sus dependencias y el paso de las
 * fechas a texto. Las rutas quedan en unas pocas líneas, como las de datasets.
 */
import { getDb } from "./db";
import type { PageDeps, PageVersionSummary } from "./pages";
import { shapeRunner } from "./shape-runner";
import { getWidgetRegistry } from "./widgets";

export function getPageDeps(): PageDeps {
  return { db: getDb(), widgets: getWidgetRegistry(), reviewer: shapeRunner() };
}

export function pageVersionDtoOf<T extends PageVersionSummary>(
  version: T,
): Omit<T, "createdAt"> & { createdAt: string } {
  return { ...version, createdAt: version.createdAt.toISOString() };
}
