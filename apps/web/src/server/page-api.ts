/**
 * Lo que necesitan las rutas de páginas además del servicio: sus dependencias y el paso de las
 * fechas a texto. Las rutas quedan en unas pocas líneas, como las de datasets.
 */
import { getDb } from "./db";
import type { PageDeps, PageVersionSummary } from "./pages";
import { type ShapeRunner, shapeRunner } from "./shape-runner";
import { getWidgetRegistry } from "./widgets";

export function getPageDeps(): PageDeps {
  return { db: getDb(), widgets: getWidgetRegistry(), reviewer: shapeRunner() };
}

/**
 * Las dependencias con una base, unos tipos de widget y, si hay, un grupo de hilos que ya tiene
 * quien llama (la puerta de los agentes, las pruebas). Sin grupo, el del proceso, y solo cuando una
 * revisión lo necesita: una página sin datos en sus widgets no lo arranca.
 */
export function pageDepsFor(
  input: Pick<PageDeps, "db" | "widgets"> & { runner?: ShapeRunner | undefined },
): PageDeps {
  const { db, widgets, runner } = input;
  return {
    db,
    widgets,
    reviewer: { review: (...args) => (runner ?? shapeRunner()).review(...args) },
  };
}

export function pageVersionDtoOf<T extends PageVersionSummary>(
  version: T,
): Omit<T, "createdAt"> & { createdAt: string } {
  return { ...version, createdAt: version.createdAt.toISOString() };
}
