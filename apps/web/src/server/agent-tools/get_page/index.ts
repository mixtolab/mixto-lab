import { can } from "@mixto/core";
import { defineTool, openValue, TOOL_MAX_REPLY_BYTES, toolError } from "@mixto/tools";
import { z } from "zod";
import { found, idInput, READ_LIMITS } from "../../agent-door/reading";
import type { AgentToolServices } from "../../agent-door/services";
import { getPage, getPageVersion, listPageVersions } from "../../pages";

const VERSIONS = ["published", "latest"] as const;

export const tool = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "get_page",
    title: { es: "Ver una página", en: "Read a page" },
    description:
      "Returns the document of a page: its datasets, variables and widgets. 'latest' is the last saved version, which only people who edit pages can read, and is the default for them; 'published' is what viewers see.",
    effect: "read_structure",
    permissions: ["page.view"],
    limits: { ...READ_LIMITS, maxReplyBytes: TOOL_MAX_REPLY_BYTES },
    list: null,
  },
  input: z.strictObject({
    page: idInput("a page", "list_pages"),
    version: z
      .enum(VERSIONS)
      .describe("Which version to read. Without it, the latest one the person can read.")
      .optional(),
  }),
  output: z.strictObject({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    folder: z.string().nullable(),
    version: z.strictObject({
      id: z.string(),
      number: z.int(),
      /** It is the one whoever opens the page sees. */
      published: z.boolean(),
    }),
    document: openValue("The page document. See get_page_schema."),
  }),
  async run({ page, version }, { actor, services }) {
    const deps = { db: services.db };
    const target = { workspaceId: actor.workspaceId, pageId: page };
    const missing = {
      reason: "unknown_page",
      message: "There is no page with that id",
      hint: "Call list_pages and use one of its ids.",
    };
    const summary = await found(getPage(deps, actor, target), missing);
    const editor = can(actor, "page.edit", { type: "page", workspaceId: actor.workspaceId });
    const wanted = version ?? (editor ? "latest" : "published");
    const output = {
      id: summary.id,
      name: summary.name,
      slug: summary.slug,
      folder: summary.folder,
    };
    const sources = [{ kind: "page" as const, id: summary.id }];
    if (wanted === "published") {
      const { published, document } = summary;
      if (published === null || document === null) {
        throw toolError("not_found", "Nobody has published this page yet", {
          reason: "no_published_version",
          hint: "Ask for the version 'latest'.",
        });
      }
      const at = { id: published.versionId, number: published.number, published: true };
      return { output: { ...output, version: at, document }, sources };
    }
    // The service asks for the versions with `page.edit`: whoever only looks receives its
    // rejection.
    const [last] = await listPageVersions(deps, actor, target);
    if (!last) throw toolError("not_found", missing.message, missing);
    const read = await getPageVersion(deps, actor, { ...target, versionId: last.id });
    const at = { id: read.id, number: read.number, published: read.published };
    return { output: { ...output, version: at, document: read.document }, sources };
  },
});
