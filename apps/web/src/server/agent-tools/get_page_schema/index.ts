import { pageDocument } from "@mixto/core";
import { defineTool, openValue } from "@mixto/tools";
import { z } from "zod";
import { emptyPageDocument } from "../../../lib/page-editor/document";
import { READ_LIMITS } from "../../agent-door/reading";
import type { AgentToolServices } from "../../agent-door/services";
import { pageJsonSchema } from "../../page-editor";

export const tool = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "get_page_schema",
    title: { es: "Ver el formato de una página", en: "Read the page format" },
    description:
      "Returns the JSON Schema of the page document and an empty example. Read it before writing or changing a page. get_widget_type shows how each widget goes into the document.",
    effect: "read_structure",
    permissions: ["page.edit"],
    limits: READ_LIMITS,
    list: null,
  },
  input: z.strictObject({}),
  output: z.strictObject({
    schemaVersion: z.int(),
    schema: openValue("The JSON Schema of the page document."),
    example: openValue("A page without widgets."),
  }),
  async run() {
    return {
      output: {
        schemaVersion: pageDocument.currentVersion,
        schema: pageJsonSchema(),
        example: emptyPageDocument("Example page"),
      },
    };
  },
});
