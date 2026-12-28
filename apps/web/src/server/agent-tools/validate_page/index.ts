import { defineTool, openValue } from "@mixto/tools";
import { z } from "zod";
import {
  checkOutput,
  checkReply,
  DRAFT_LIMITS,
  pageDeps,
  problemOutput,
} from "../../agent-door/drafting";
import { found, idInput } from "../../agent-door/reading";
import type { AgentToolServices } from "../../agent-door/services";
import { validatePageDraft } from "../../pages";

export const tool = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "validate_page",
    title: { es: "Revisar un documento de página", en: "Check a page document" },
    description:
      "Checks a page document without saving anything: whether it is well formed, and what would stop a person from publishing it (datasets that do not exist, widget types that are not installed). Use it before create_page. Pass 'page' when the document is a new version of an existing page.",
    effect: "read_structure",
    permissions: ["page.edit"],
    limits: DRAFT_LIMITS,
    list: null,
  },
  input: z.strictObject({
    document: openValue("The whole page document. See get_page_schema."),
    page: idInput("the page this document would be a version of", "list_pages").optional(),
  }),
  output: z.strictObject({
    valid: z.boolean().describe("False when the document cannot be saved. See 'formProblems'."),
    formProblems: z
      .array(problemOutput)
      .describe("Why the document cannot be saved at all. Empty when it is valid."),
    check: checkOutput,
  }),
  async run({ document, page }, { actor, services, signal }) {
    const missing = {
      reason: "unknown_page",
      message: "There is no page with that id",
      hint: "Call list_pages and use one of its ids.",
    };
    const result = await found(
      validatePageDraft(pageDeps(services), actor, {
        workspaceId: actor.workspaceId,
        ...(page === undefined ? {} : { pageId: page }),
        document,
        signal,
      }),
      missing,
    );
    const { valid, publishable, problems, warnings } = result;
    const take = (list: readonly { path: string; reason: string; params: unknown }[]) =>
      list.map(({ path, reason, params }) => ({ path, reason, params }));
    if (!valid) {
      return {
        output: {
          valid: false,
          formProblems: take(problems),
          check: { publishable: false, problems: [], warnings: [] },
        },
      };
    }
    return {
      output: {
        valid: true,
        formProblems: [],
        check: checkReply({ publishable, problems, warnings }),
      },
    };
  },
});
