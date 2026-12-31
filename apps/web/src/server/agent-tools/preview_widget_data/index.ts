import { PAGE_FIELD_ROLES, type PageVariableValues, variableValuesFrom } from "@mixto/core";
import { workspace } from "@mixto/db";
import { calendarDateIn, type ShapedResult } from "@mixto/query";
import { closestNames, defineTool, openValue, TOOL_MAX_ROWS, toolError } from "@mixto/tools";
import { validatePageWidgets } from "@mixto/widgets";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { isSummary, runAgentShapes } from "../../agent-data";
import {
  cellOf,
  cellOutput,
  explained,
  maskedOutput,
  ROW_LIMITS,
  readingData,
  savedCopyOf,
  savedCopyOutput,
  typeOutput,
} from "../../agent-door/data";
import type { AgentToolServices } from "../../agent-door/services";
import { variableTypesOf } from "../../formula-context";
import { fieldChoices, groupWidgets, resolveVariables } from "../../page-data";
import { variablesMisfit } from "../../page-viewer";

/** The main shape of the widget; the others are asked for by their name in `data.extra`. */
const MAIN = "main";

const NOTICE_CODES = ["comparison_required", "empty_operands", "empty_variable"] as const;

/** What the engine says of the formulas, once each and without the counts over the data. */
function noticesOf(notices: NonNullable<ShapedResult["notices"]>) {
  const said = notices.map((notice) => ({
    code: notice.code,
    field: notice.field,
    variable: notice.code === "empty_variable" ? notice.variable : null,
  }));
  return [...new Map(said.map((one) => [JSON.stringify(one), one])).values()];
}

export const tool = defineTool<AgentToolServices>()({
  manifest: {
    contract: 1,
    name: "preview_widget_data",
    title: { es: "Probar los datos de un widget", en: "Preview a widget's data" },
    description: `Returns the data one widget of a page document would receive, up to ${TOOL_MAX_ROWS} rows, without saving anything. Send a whole page document, even one with a single widget: get_widget_type returns an example to start from. Use it to check a binding, and to get totals, groups, rankings and filtered rows. The filters, groupBy, measures, sort and limit of the widget are computed over every row of the dataset. Comparisons are not included.`,
    effect: "read_data",
    permissions: ["query.edit", "page.edit"],
    limits: { ...ROW_LIMITS, maxInputBytes: 1_200_000 },
    list: {
      field: "rows",
      holds: "rows",
      more: "Group more, filter, or set a sort and a limit in the widget's shape.",
    },
  },
  input: z.strictObject({
    page: openValue("A page document. get_page_schema describes it."),
    widget: z.string().min(1).max(200).describe("The id of the widget inside that document."),
    result: z
      .string()
      .min(1)
      .max(100)
      .describe(`Which of its results: "${MAIN}" (the default), or a name from its data.extra.`)
      .optional(),
    variables: openValue(
      "A JSON object with the value of each page variable, by name. Leave one out to use its default.",
    ).optional(),
  }),
  output: z.strictObject({
    columns: z.array(
      z.strictObject({
        name: z.string(),
        type: typeOutput,
        role: z.enum(PAGE_FIELD_ROLES).nullable(),
        masked: maskedOutput,
      }),
    ),
    rows: z.array(z.array(cellOutput)),
    slots: z
      .array(z.strictObject({ slot: z.string(), fields: z.array(z.string()) }))
      .describe("Which columns fill each slot of the widget."),
    restRow: z
      .int()
      .nullable()
      .describe("The position of the row that joins everything outside the limit, or null."),
    restWithheld: z
      .boolean()
      .describe("True: that row is left out, because it would include the groups left out."),
    withheldGroups: z
      .int()
      .describe("Groups left out because they come from fewer rows than this connection allows."),
    withheldValues: z
      .int()
      .describe(
        "Figures sent as null because they come from fewer values than this connection allows.",
      ),
    notices: z
      .array(
        z.strictObject({
          code: z.enum(NOTICE_CODES),
          field: z.string().describe("The formula it is about."),
          variable: z.string().nullable().describe("With empty_variable, the page variable."),
        }),
      )
      .describe(
        "Why a formula may come out empty. comparison_required: it looks at the period compared with, and no comparison is included here. empty_variable: it uses a variable with nothing chosen. empty_operands: some value it needs is empty.",
      ),
    savedCopy: savedCopyOutput,
  }),
  async run(input, { actor, services, signal, maxItems }) {
    const checked = validatePageWidgets(input.page, services.widgets);
    if (!checked.ok) {
      throw toolError("validation_failed", "The page document is not valid", {
        reason: "invalid_page",
        hint: "Fix each problem at its path. get_page_schema and get_widget_type describe what is accepted.",
        problems: checked.problems,
      });
    }
    const { page } = checked;
    const widget = page.widgets.find(({ id }) => id === input.widget);
    if (!widget) {
      throw toolError("not_found", "The page has no widget with that id", {
        reason: "unknown_widget",
        hint: "Use the id of a widget of the document you sent.",
        suggestions: closestNames(
          input.widget,
          page.widgets.map(({ id }) => id),
        ),
      });
    }
    if (widget.data === undefined) {
      throw toolError("validation_failed", "That widget is not bound to a dataset", {
        reason: "widget_without_dataset",
        hint: "Choose a widget with data. Widgets bound to a data model cannot be previewed yet.",
      });
    }
    const misfit = variablesMisfit(page, input.variables);
    if (misfit !== null) {
      const { reason, name } = misfit.details;
      throw toolError("validation_failed", "The variables do not fit the page", {
        reason: typeof reason === "string" ? reason : "invalid_variables",
        hint: "Send only variables that the page declares, each with a value of its type.",
        ...(typeof name === "string" ? { suggestions: [name] } : {}),
      });
    }
    const [space] = await services.db
      .select({ timezone: workspace.timezone, weekStart: workspace.weekStart })
      .from(workspace)
      .where(eq(workspace.id, actor.workspaceId));
    if (space === undefined) throw new Error("The workspace does not exist");
    const given: PageVariableValues = variableValuesFrom(page, input.variables ?? {});
    const today = calendarDateIn(space.timezone, services.query.now?.() ?? new Date());
    const values = resolveVariables(page.variables, given, {
      today,
      weekStart: space.weekStart,
    });
    const [group] = groupWidgets([widget], page.datasets, values.param);
    const ask = group?.asks[0];
    const wanted = input.result ?? MAIN;
    const key = wanted === MAIN ? ask?.main : ask?.extra.get(wanted);
    const shape = key === undefined ? undefined : group?.shapes.get(key);
    if (group === undefined || ask === undefined || key === undefined || shape === undefined) {
      throw toolError("not_found", "That widget has no result with that name", {
        reason: "unknown_result",
        hint: `Use "${MAIN}" or a name from the widget's data.extra.`,
        suggestions: closestNames(wanted, [MAIN, ...(ask?.extra.keys() ?? [])]),
      });
    }
    const { results, run } = await readingData(
      runAgentShapes(services.query, actor, actor.workspaceId, {
        datasetId: group.datasetId,
        params: group.params,
        answer: isSummary(shape) ? "aggregates" : "rows",
        results: new Map([[key, shape]]),
        variables: values.shape,
        variableTypes: variableTypesOf(page.variables),
        today,
        fields: fieldChoices(page.variables, values.shape),
        signal,
        runner: services.runner,
      }),
    );
    const outcome = results.get(key);
    if (outcome === undefined) throw new Error("The shape did not come back");
    if (!outcome.ok) throw explained(outcome.error);
    const { result, withheld, withheldValues, restWithheld } = outcome;
    return {
      output: {
        columns: result.columns.map((column) => ({
          name: column.name,
          type: column.type,
          role: column.role,
          masked: column.masked === true,
        })),
        rows: result.rows.slice(0, maxItems ?? TOOL_MAX_ROWS).map((row) => row.map(cellOf)),
        slots: Object.entries(result.slots).map(([slot, fields]) => ({
          slot,
          fields: [...fields],
        })),
        restRow: result.restRow,
        restWithheld,
        withheldGroups: withheld,
        withheldValues,
        notices: noticesOf(result.notices ?? []),
        savedCopy: savedCopyOf(run.saved),
      },
      total: result.truncated ? null : result.rows.length,
      sources: [{ kind: "dataset", id: group.datasetId }],
    };
  },
});
