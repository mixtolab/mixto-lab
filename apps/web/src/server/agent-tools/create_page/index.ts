import {
  PAGE_FOLDER_MAX_LENGTH,
  PAGE_NOTE_MAX_LENGTH,
  PAGE_SLUG_MAX_LENGTH,
  PAGE_SLUG_PATTERN,
  PAGE_TITLE_NAME_MAX_LENGTH,
} from "@mixto/core";
import { defineTool, openValue, toolError } from "@mixto/tools";
import { z } from "zod";
import { slugFromName } from "../../../lib/page-editor/document";
import {
  checkOutput,
  checkReply,
  DRAFT_LIMITS,
  explainInvalidPage,
  pageDeps,
  reasonOf,
} from "../../agent-door/drafting";
import type { AgentToolServices } from "../../agent-door/services";
import { createPage, freePageSlug } from "../../pages";

/**
 * How many times a free address is looked up again when another page takes it first.
 */
const SLUG_TRIES = 20;

export const tool = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "create_page",
    title: { es: "Crear una página en borrador", en: "Create a draft page" },
    description:
      "Creates a page with the document you send as its first version. It is never published: a person reviews it and publishes it from the app. The document can have problems that stop publishing (see 'check'); fix them with change_page. Check the document first with validate_page.",
    effect: "write_draft",
    permissions: ["page.edit"],
    limits: DRAFT_LIMITS,
    list: null,
  },
  input: z.strictObject({
    name: z
      .string()
      .min(1)
      .max(PAGE_TITLE_NAME_MAX_LENGTH)
      .describe("The name people see in the page list."),
    document: openValue("The whole page document. See get_page_schema."),
    slug: z
      .string()
      .max(PAGE_SLUG_MAX_LENGTH)
      .regex(PAGE_SLUG_PATTERN)
      .describe(
        "The address of the page: lowercase letters and digits separated by single hyphens. Without it, it comes from the name, with a number if another page has it.",
      )
      .optional(),
    folder: z
      .string()
      .max(PAGE_FOLDER_MAX_LENGTH)
      .describe("The folder of the page list. Without it, none.")
      .optional(),
    note: z
      .string()
      .max(PAGE_NOTE_MAX_LENGTH)
      .describe("A note for the people who review the draft.")
      .optional(),
  }),
  output: z.strictObject({
    page: z.strictObject({
      id: z.string().describe("Use it with get_page and change_page."),
      name: z.string(),
      slug: z.string(),
      folder: z.string().nullable(),
    }),
    version: z.strictObject({
      id: z.string(),
      number: z.int().describe("Send it as 'base' to change_page."),
    }),
    check: checkOutput,
  }),
  async run({ name, document, slug, folder, note }, { actor, services, signal }) {
    const deps = pageDeps(services);
    const base = slugFromName(name) || "page";
    let wanted = slug ?? base;
    for (let attempt = 1; attempt <= SLUG_TRIES; attempt += 1) {
      try {
        const saved = await createPage(deps, actor, {
          workspaceId: actor.workspaceId,
          name,
          slug: wanted,
          folder,
          document,
          note,
          signal,
        });
        const { page, version, check } = saved;
        return {
          output: {
            page: { id: page.id, name: page.name, slug: page.slug, folder: page.folder },
            version: { id: version.id, number: version.number },
            check: checkReply(check),
          },
          sources: [{ kind: "page" as const, id: page.id }],
        };
      } catch (error) {
        if (reasonOf(error) !== "slug_taken") throw explainInvalidPage(error);
        if (slug !== undefined) {
          throw toolError("conflict", "Another page already uses that address", {
            reason: "slug_taken",
            hint: "Choose another slug, or leave it out so one is made from the name.",
          });
        }
        wanted = await freePageSlug(services.db, actor.workspaceId, base);
      }
    }
    throw toolError("conflict", "Other pages keep taking the address made from that name", {
      reason: "slug_taken",
      hint: "Call the tool again, or send a slug of your own.",
    });
  },
});
