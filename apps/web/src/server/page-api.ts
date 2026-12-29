/**
 * What the page routes need besides the service: their dependencies and the turning of dates into
 * text. The routes stay in a few lines, like the dataset ones.
 */
import { getDb } from "./db";
import type { PageDeps, PageVersionSummary } from "./pages";
import { type ShapeRunner, shapeRunner } from "./shape-runner";
import { getWidgetRegistry } from "./widgets";

export function getPageDeps(): PageDeps {
  return { db: getDb(), widgets: getWidgetRegistry(), reviewer: shapeRunner() };
}

/**
 * The dependencies with a database, some widget types and, if there is one, a thread group the
 * caller already has (the agents' door, the tests). Without a group, that of the process, and only
 * when a check needs it: a page without data in its widgets does not start it.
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
