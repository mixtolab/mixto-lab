import { defineTool } from "@mixto/tools";
import { z } from "zod";
import { LIST_LIMITS, matcher } from "../../agent-door/reading";
import type { AgentToolServices } from "../../agent-door/services";

const text = z.strictObject({ es: z.string(), en: z.string() });

export const tool = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "list_widget_types",
    title: { es: "Ver los widgets", en: "List widget types" },
    description:
      "Lists the widget types installed here: what each one is for and whether it needs data. Call get_widget_type for the slots, options and an example of one before adding it to a page.",
    effect: "read_structure",
    permissions: ["page.edit"],
    limits: LIST_LIMITS,
    list: {
      field: "types",
      holds: "items",
      more: "Pass part of the type, the name, the category or the description in search.",
    },
  },
  input: z.strictObject({
    search: z
      .string()
      .min(1)
      .max(100)
      .describe("Only types whose type, name, category or description contains this text.")
      .optional(),
  }),
  output: z.strictObject({
    types: z.array(
      z.strictObject({
        type: z.string(),
        version: z.int(),
        name: text,
        description: text,
        category: z.string(),
        /** `none`: it carries no data. `optional`: it may go without them. */
        data: z.enum(["none", "optional", "required"]),
      }),
    ),
  }),
  async run({ search }, { services, maxItems }) {
    const all = services.widgets.list();
    const matches = matcher(search);
    const wanted = all.filter((m) =>
      matches([m.type, m.category, m.name.es, m.name.en, m.description.es, m.description.en]),
    );
    return {
      output: {
        types: wanted.slice(0, maxItems ?? wanted.length).map((manifest) => {
          const data = services.widgets.require(manifest.type).versions[manifest.version]?.data;
          return {
            type: manifest.type,
            version: manifest.version,
            name: manifest.name,
            description: manifest.description,
            category: manifest.category,
            data: !data
              ? ("none" as const)
              : data.required
                ? ("required" as const)
                : ("optional" as const),
          };
        }),
      },
      total: wanted.length,
    };
  },
});
