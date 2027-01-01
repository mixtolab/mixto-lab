/**
 * What the screen of a model asks, asked to what is published of it (ADR 0393): whoever does not
 * change the model cannot ask a document of their own. The pieces that only serve to ask, such as how
 * many rows a table has, go in the question, as the columns a page brings of its own.
 */
import type { QuestionColumn } from "@mixto/core";
import type { DataModel, DataModelDimension, DataModelMeasure } from "@mixto/core/data-model";
import type { ModelClient } from "@/lib/model-client";
import { sameValue } from "@/lib/same-value";
import type { Asked, ModelQuestion } from "./questions";
import { type Preview, unnamed } from "./readings";

/** As a question brings it; `null` if a question cannot. */
function ownMeasure(measure: DataModelMeasure): QuestionColumn | null {
  if (!("table" in measure) || measure.value.kind !== "aggregate") return null;
  const { table, value, overTime } = measure;
  // A question only summarizes a column of the table it is of.
  if ("columnTable" in value && value.columnTable !== undefined) return null;
  const held = overTime === undefined ? {} : { overTime };
  return value.agg === "count_rows"
    ? { kind: "rows", table, ...held }
    : { kind: "measure", table, column: value.column, agg: value.agg, ...held };
}

const ownCut = ({ table, column, date }: DataModelDimension): QuestionColumn => ({
  kind: "dimension",
  table,
  column,
  ...(date === undefined ? {} : { date: true }),
});

/**
 * The same question to what is published, and what each piece that goes in it is called on the screen.
 * `null` if it asks for something that cannot go in it.
 */
export function questionToPublished(
  published: DataModel,
  { document, question }: Asked,
): { question: ModelQuestion; names: ReadonlyMap<string, string> } | null {
  const known = unnamed(published);
  const columns: Record<string, QuestionColumn> = { ...question.columns };
  const names = new Map<string, string>();
  let whole = true;
  const to = (name: string, own: QuestionColumn | null, same: boolean): string => {
    if (same || Object.hasOwn(columns, name)) return name;
    if (own === null) {
      whole = false;
      return name;
    }
    const asked = `_${name}`;
    columns[asked] = own;
    names.set(asked, name);
    return asked;
  };
  const nameOf = (name: string): string => {
    const measure = document.measures[name];
    if (measure !== undefined) {
      const { label: _label, description: _description, ...own } = measure;
      return to(name, ownMeasure(measure), sameValue(own, known.measures[name]));
    }
    const cut = document.dimensions[name];
    if (cut === undefined) return name;
    const { label: _label, description: _description, ...own } = cut;
    return to(name, ownCut(cut), sameValue(own, known.dimensions[name]));
  };
  const { measures, by, filters, sort, columns: _columns, ...rest } = question;
  const asked: ModelQuestion = {
    ...rest,
    measures: measures.map(nameOf),
    ...(by === undefined
      ? {}
      : { by: by.map((one) => ({ ...one, dimension: nameOf(one.dimension) })) }),
    ...(filters === undefined
      ? {}
      : { filters: filters.map((one) => ({ ...one, field: nameOf(one.field) })) }),
    ...(sort === undefined
      ? {}
      : { sort: sort.map((one) => ({ ...one, field: nameOf(one.field) })) }),
  };
  // One that is only offered is not in what is published: nobody can ask for it.
  if ((rest.relations ?? []).some((name) => published.relations[name] === undefined)) return null;
  if (!whole) return null;
  return {
    question: Object.keys(columns).length === 0 ? asked : { ...asked, columns },
    names,
  };
}

/** How the screen of a model is answered by what is published of it. */
export const askPublished =
  (client: Pick<ModelClient, "figures">, modelId: string, published: DataModel): Preview =>
  async ({ document, question, ...how }, signal) => {
    const asked = questionToPublished(published, { document, question });
    if (asked === null) {
      return { ok: false, status: 409, code: "conflict", reason: "invalid_model" };
    }
    const answer = await client.figures(modelId, { question: asked.question, ...how }, signal);
    if (!answer.ok || asked.names.size === 0) return answer;
    return {
      ok: true,
      value: {
        ...answer.value,
        columns: answer.value.columns.map((one) => ({
          ...one,
          name: asked.names.get(one.name) ?? one.name,
        })),
      },
    };
  };
