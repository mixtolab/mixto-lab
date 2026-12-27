import { defineTool } from "@mixto/tools";
import { z } from "zod";
import { LIST_LIMITS, matcher, searchInput } from "../../agent-door/reading";
import type { AgentToolServices } from "../../agent-door/services";
import { listConnectionChoices } from "../../datasets";

export const tool = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "list_connections",
    title: { es: "Ver las conexiones", en: "List connections" },
    description:
      "Lists the data sources this workspace is connected to, with their kind. It never returns addresses, users or passwords. Use list_datasets to see the data that pages can show.",
    effect: "read_structure",
    permissions: ["query.edit"],
    limits: LIST_LIMITS,
    list: {
      field: "connections",
      holds: "items",
      more: "Pass a longer part of the name in search.",
    },
  },
  input: z.strictObject({ search: searchInput }),
  output: z.strictObject({
    connections: z.array(
      z.strictObject({
        id: z.string(),
        name: z.string(),
        /** El id del conector, que dice qué tipo de fuente es. */
        kind: z.string(),
        /** Falso: su conector no está instalado y sus datasets no se pueden ejecutar. */
        available: z.boolean(),
      }),
    ),
  }),
  async run({ search }, { actor, services, maxItems }) {
    const all = await listConnectionChoices(
      { db: services.db, registry: services.connectors },
      actor,
      actor.workspaceId,
    );
    const matches = matcher(search);
    const wanted = all.filter((c) => matches([c.name]));
    return {
      output: {
        connections: wanted.slice(0, maxItems ?? wanted.length).map((c) => ({
          id: c.id,
          name: c.name,
          kind: c.connectorId,
          available: c.installed,
        })),
      },
      total: wanted.length,
    };
  },
});
