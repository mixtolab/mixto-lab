import { applyPageChange, PAGE_NOTE_MAX_LENGTH, serializePage, validatePage } from "@mixto/core";
import { defineTool, openValue, toolError } from "@mixto/tools";
import { z } from "zod";
import {
  changeProblems,
  checkOutput,
  checkReply,
  DRAFT_LIMITS,
  explainInvalidFields,
  pageDeps,
  reasonOf,
  staleError,
} from "../../agent-door/drafting";
import { found, idInput } from "../../agent-door/reading";
import type { AgentToolServices } from "../../agent-door/services";
import { getPageVersion, listPageVersions, savePageVersion } from "../../pages";

/** The inverse goes in the reply only if it fits comfortably: the page can always be read again. */
const INVERSE_MAX_BYTES = 50_000;

export const tool = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "change_page",
    title: { es: "Modificar una página en borrador", en: "Change a draft page" },
    description: `Applies a list of small operations to the last version of a page and saves the result as a new, unpublished version. All the operations enter or none does. Name widgets by id and datasets or variables by name, never by position. 'base' is the version number you read with get_page: if somebody saved after that, nothing is saved and you get stale_page, so read the page again and resend. The operations are described in the 'operations' field.`,
    effect: "write_draft",
    permissions: ["page.edit"],
    limits: DRAFT_LIMITS,
    list: null,
  },
  input: z.strictObject({
    page: idInput("a page", "list_pages"),
    base: z.int().min(1).describe("The version number you read with get_page, which you build on."),
    operations: openValue(
      'A list of operations, each an object with \'op\' and its fields. page.set/page.unset (path[, value]): title, description, icon, settings. dataset|model|variable .add/.set/.remove (name[, value]). widget.add (widget, before: the id of the widget that comes after, or null for the end), widget.remove (id), widget.reorder (id, before), widget.set/widget.unset (id, path[, value]) with a JSON Pointer from the widget. Example: [{"op":"page.set","path":"/title","value":"Sales"}].',
    ),
    note: z
      .string()
      .max(PAGE_NOTE_MAX_LENGTH)
      .describe("A note for the people who review the draft.")
      .optional(),
  }),
  output: z.strictObject({
    version: z.strictObject({
      id: z.string(),
      number: z.int().describe("Send it as 'base' in your next change."),
    }),
    inverse: openValue(
      "The operations that undo this change on the saved page, or null when they are too long to show.",
    ),
    check: checkOutput,
  }),
  async run({ page, base, operations, note }, { actor, services, signal }) {
    const deps = pageDeps(services);
    const target = { workspaceId: actor.workspaceId, pageId: page };
    const missing = {
      reason: "unknown_page",
      message: "There is no page with that id",
      hint: "Call list_pages and use one of its ids.",
    };
    const [last] = await found(listPageVersions(deps, actor, target), missing);
    if (!last) throw toolError("not_found", missing.message, missing);
    if (last.number !== base) throw staleError(last.number);
    const read = await getPageVersion(deps, actor, { ...target, versionId: last.id });
    const current = validatePage(read.document);
    if (!current.ok) {
      throw toolError("conflict", "The saved version of this page does not pass today's rules", {
        reason: "page_not_valid",
        hint: "Send a whole new document with create_page, or ask a person to open the page in the app.",
        problems: current.problems,
      });
    }
    const applied = applyPageChange(current.page, { operations });
    if (!applied.ok) {
      throw toolError("validation_failed", "The change was not applied and nothing was saved", {
        reason: "invalid_change",
        hint: "Fix each problem: 'path' says where (an operation's path starts with /operations/<n>). The page is as get_page showed it.",
        problems: changeProblems(applied.problems),
      });
    }
    try {
      const saved = await savePageVersion(deps, actor, {
        ...target,
        document: serializePage(applied.page),
        note,
        baseNumber: base,
        signal,
      });
      const inverse = JSON.stringify(applied.inverse);
      return {
        output: {
          version: { id: saved.version.id, number: saved.version.number },
          inverse: inverse.length <= INVERSE_MAX_BYTES ? applied.inverse : null,
          check: checkReply(saved.check),
        },
        sources: [{ kind: "page" as const, id: page }],
      };
    } catch (error) {
      // Someone saved between the read and the lock: nothing is overwritten.
      if (reasonOf(error) === "stale_page") throw staleError(null);
      throw explainInvalidFields(error);
    }
  },
});
