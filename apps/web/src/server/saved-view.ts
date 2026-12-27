/** Lo que se sabe de un dataset guardado, como sale por la ruta: con las fechas en texto. */
import type { SavedDatasetDto } from "@/lib/saved-api";
import type { SavedDatasetView } from "./saved-datasets";

export function savedDatasetView(view: SavedDatasetView): SavedDatasetDto {
  const { copy, refreshing, failure } = view;
  return {
    settings: { ...view.settings },
    ceilings: { ...view.ceilings },
    workspaceBytesUsed: view.workspaceBytesUsed,
    mayChange: view.mayChange,
    published: view.published,
    blockers: {
      parameters: [...view.blockers.parameters],
      variables: [...view.blockers.variables],
    },
    copy: copy === null ? null : { ...copy, readAt: copy.readAt.toISOString() },
    refreshing: refreshing === null ? null : { startedAt: refreshing.startedAt.toISOString() },
    failure: failure === null ? null : { ...failure, failedAt: failure.failedAt.toISOString() },
  };
}
