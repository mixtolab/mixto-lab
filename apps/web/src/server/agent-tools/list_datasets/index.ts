import { defineTool } from "@mixto/tools";
import { z } from "zod";
import { LIST_ITEMS, LIST_LIMITS, matcher, searchInput } from "../../agent-door/reading";
import type { AgentToolServices } from "../../agent-door/services";
import { findDatasets } from "../../datasets";

export const tool = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "list_datasets",
    title: { es: "Ver los datasets", en: "List datasets" },
    description:
      "Lists the datasets of the workspace, with their ids. A page can only show a published dataset. Call get_dataset for the columns and parameters of one.",
    effect: "read_structure",
    permissions: ["query.edit"],
    limits: LIST_LIMITS,
    list: {
      field: "datasets",
      holds: "items",
      more: "Pass a longer part of the name, the description or the folder in search.",
    },
  },
  input: z.strictObject({ search: searchInput }),
  output: z.strictObject({
    datasets: z.array(
      z.strictObject({
        id: z.string(),
        name: z.string(),
        description: z.string().nullable(),
        folder: z.string().nullable(),
        /** `null` en los dos: el dataset lee de otros datasets guardados. */
        connectionId: z.string().nullable(),
        connectionName: z.string().nullable(),
        published: z.boolean(),
      }),
    ),
  }),
  async run({ search }, { actor, services, maxItems }) {
    // No se usa la búsqueda de la lista de la app: mira también el texto de la consulta, y con ella
    // un agente podría ir adivinando los valores que esa consulta nombra.
    const { datasets, total } = await findDatasets(
      { db: services.db, registry: services.connectors },
      actor,
      actor.workspaceId,
      { matches: matcher(search), limit: maxItems ?? LIST_ITEMS },
    );
    return {
      output: {
        datasets: datasets.map((d) => ({
          id: d.id,
          name: d.name,
          description: d.description,
          folder: d.folder,
          connectionId: d.connectionId,
          connectionName: d.connectionName,
          published: d.published !== null,
        })),
      },
      total,
    };
  },
});
