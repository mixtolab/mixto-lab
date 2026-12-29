import { defineTool } from "@mixto/tools";
import { z } from "zod";
import { LIST_ITEMS, LIST_LIMITS, matcher, searchInput } from "../../agent-door/reading";
import type { AgentToolServices } from "../../agent-door/services";
import { findPages } from "../../pages";

export const tool = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "list_pages",
    title: { es: "Ver las páginas", en: "List pages" },
    description:
      "Lists the pages of the workspace, with their ids. People who cannot edit pages only get the published ones. Call get_page for the document of one.",
    effect: "read_structure",
    permissions: ["page.view"],
    limits: LIST_LIMITS,
    list: {
      field: "pages",
      holds: "items",
      more: "Pass a longer part of the name or the folder in search.",
    },
  },
  input: z.strictObject({ search: searchInput }),
  output: z.strictObject({
    pages: z.array(
      z.strictObject({
        id: z.string(),
        name: z.string(),
        slug: z.string(),
        folder: z.string().nullable(),
        /** Null: nobody has published it. */
        publishedVersion: z.int().nullable(),
        /** The last saved one. Null for whoever does not edit pages. */
        latestVersion: z.int().nullable(),
      }),
    ),
  }),
  async run({ search }, { actor, services, maxItems }) {
    const { pages, total } = await findPages({ db: services.db }, actor, actor.workspaceId, {
      matches: matcher(search),
      limit: maxItems ?? LIST_ITEMS,
    });
    return {
      output: {
        pages: pages.map((p) => ({
          id: p.id,
          name: p.name,
          slug: p.slug,
          folder: p.folder,
          publishedVersion: p.published?.number ?? null,
          latestVersion: p.latestNumber,
        })),
      },
      total,
    };
  },
});
