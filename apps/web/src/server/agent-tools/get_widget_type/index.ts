import { DATASET_COLUMN_TYPES } from "@mixto/core";
import { closestNames, defineTool, openValue, toolError } from "@mixto/tools";
import type { WidgetRegistry } from "@mixto/widgets";
import { z } from "zod";
import { emptyPageDocument } from "../../../lib/page-editor/document";
import { addWidget, initialPicks, missingSlots } from "../../../lib/page-editor/insert-widget";
import type { EditorDataset, EditorWidgetType } from "../../../lib/page-editor/model";
import { READ_LIMITS } from "../../agent-door/reading";
import type { AgentToolServices } from "../../agent-door/services";
import { editorWidgetTypes } from "../../page-editor";

const text = z.strictObject({ es: z.string(), en: z.string() });

/**
 * A dataset that does not exist, with one column of each type: its name says it has to be changed.
 */
const PLACEHOLDER: EditorDataset = {
  id: "00000000-0000-0000-0000-000000000000",
  name: "your_dataset",
  columns: DATASET_COLUMN_TYPES.map((type) => ({
    name: `your_${type}_column`,
    type,
    label: null,
  })),
  parameters: [],
};

/**
 * A page with a widget of this type, built as the editor gallery builds it. Null if the type cannot
 * be filled only with what it declares.
 */
function example(widgets: WidgetRegistry, name: string) {
  const type: EditorWidgetType | undefined = editorWidgetTypes(widgets).find(
    (t) => t.type === name,
  );
  if (!type) return null;
  const choice = {
    title: type.name.en,
    typeName: type.name.en,
    dataset: type.data === null ? null : PLACEHOLDER,
    fields: type.data === null ? {} : initialPicks(type, PLACEHOLDER),
  };
  return missingSlots(type, choice).length > 0
    ? null
    : addWidget(emptyPageDocument("Example page"), type, choice);
}

export const tool = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "get_widget_type",
    title: { es: "Ver un widget", en: "Read a widget type" },
    description:
      "Returns what one widget type declares: data slots, the JSON Schema of its options, recommended sizes, events, and an example page that uses it. In the example, replace the placeholder dataset id and column names with real ones.",
    effect: "read_structure",
    permissions: ["page.edit"],
    limits: { ...READ_LIMITS, maxReplyBytes: 600_000 },
    list: null,
  },
  input: z.strictObject({
    type: z.string().min(1).max(100).describe("A widget type, as returned by list_widget_types."),
  }),
  output: z.strictObject({
    type: z.string(),
    version: z.int(),
    name: text,
    description: text,
    category: z.string(),
    data: openValue("The data slots the widget takes, or null if it takes no data."),
    sizes: openValue("Minimum and recommended size on the grid, per screen size."),
    events: openValue("The events the widget emits, for interactions."),
    areas: openValue("The areas where child widgets go, or null if it is not a container."),
    options: openValue("The JSON Schema of the widget options."),
    optionLabels: openValue("What each option is called."),
    valueLabels: openValue("What each value of a closed list is called."),
    example: openValue("A page with one widget of this type, or null."),
  }),
  async run({ type }, { services }) {
    const manifest = services.widgets.list().find((m) => m.type === type);
    const declared = manifest && services.widgets.require(type).versions[manifest.version];
    if (!manifest || !declared) {
      throw toolError("not_found", "There is no widget type with that name", {
        reason: "unknown_widget_type",
        hint: "Call list_widget_types and use one of its types.",
        suggestions: closestNames(
          type,
          services.widgets.list().map((m) => m.type),
        ),
      });
    }
    return {
      output: {
        type: manifest.type,
        version: manifest.version,
        name: manifest.name,
        description: manifest.description,
        category: manifest.category,
        data: declared.data,
        sizes: declared.size,
        events: declared.events,
        areas: declared.areas,
        options: z.toJSONSchema(declared.options, { target: "draft-2020-12", io: "input" }),
        optionLabels: declared.optionLabels,
        valueLabels: declared.valueLabels,
        example: example(services.widgets, manifest.type),
      },
    };
  },
});
