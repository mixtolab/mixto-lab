/**
 * A measure while it is being written beside the page (ADR 0390): what the person typed, what it is
 * once read, and what is wrong with it over the model as it is published.
 */
import {
  DATASET_COLUMN_LABEL_MAX_LENGTH,
  type DatasetColumn,
  defaultColumnRole,
} from "@mixto/core";
import {
  checkDataModel,
  checkDataModelDatasets,
  type DataModel,
  type DataModelMeasure,
  usesComparison,
} from "@mixto/core/data-model";
import type { FormulaNode } from "@mixto/core/formula";
import type { FormulaCheck } from "@/lib/formula-editor/assist";
import { modelFormulaCheck } from "@/lib/formula-editor/model-check";
import type { FormulaWords } from "@/lib/formula-editor/words";
import { type FormatKind, needsOverTime, type OverTime } from "@/lib/model-editor/measure-form";
import type { ModelDataset } from "@/lib/model-editor/types";
import type { EditorDataset, EditorModel } from "./model";
import type { WrittenMeasure } from "./page-measures";

/** Who can use it: the charts of this page, or every page that draws something of the model. */
export type MeasureScope = "page" | "model";

export interface MeasureDraft {
  readonly modelId: string;
  /** The measure of the page it changes; `null`: a new one. */
  readonly name: string | null;
  readonly label: string;
  readonly description: string;
  /** The formula, with the names people read. */
  readonly text: string;
  readonly format: FormatKind;
  readonly decimals: number | null;
  readonly unit: string;
  readonly overTime: OverTime;
  readonly scope: MeasureScope;
}

export const newDraft = (modelId: string): MeasureDraft => ({
  modelId,
  name: null,
  label: "",
  description: "",
  text: "",
  format: "auto",
  decimals: null,
  unit: "",
  overTime: "last",
  scope: "page",
});

export function draftOf(
  modelId: string,
  name: string,
  { label, description, formula, format, overTime }: WrittenMeasure,
  words: FormulaWords,
): MeasureDraft {
  return {
    ...newDraft(modelId),
    name,
    label,
    description: description ?? "",
    text: words.write(formula),
    format: format?.kind ?? "auto",
    decimals: format?.decimals ?? null,
    unit: format?.kind === "number" ? (format.unit ?? "") : "",
    overTime: overTime ?? "last",
  };
}

function formatOf({ format, decimals, unit }: MeasureDraft): WrittenMeasure["format"] {
  if (format === "auto") return undefined;
  const base = decimals === null ? {} : { decimals };
  if (format !== "number") return { kind: format, ...base };
  return { kind: format, ...base, ...(unit.trim() === "" ? {} : { unit: unit.trim() }) };
}

/** The columns of a table as a model checks them. */
const checked = ({ id, name, columns }: EditorDataset): ModelDataset => ({
  id,
  name,
  columns: columns.map(
    ({ hidden: _hidden, ...one }): DatasetColumn => ({
      name: one.name,
      type: one.type,
      label: one.label,
      format: one.format ?? null,
      decimals: one.decimals ?? null,
      unit: one.unit ?? null,
      currency: one.currency ?? null,
      role: one.role ?? defaultColumnRole(one.type),
      ...(one.dateUnit === undefined ? {} : { dateUnit: one.dateUnit }),
    }),
  ),
  // The model is published: what its tables ask for is already said.
  parameters: [],
});

/** Over what it is written: the model as it is published, with the measures the page already has. */
export interface MeasureGround {
  readonly published: DataModel;
  readonly model: EditorModel;
  readonly datasets: readonly EditorDataset[];
  readonly currency: string | null;
}

/** What it is called while it is tried: writing its name asks for nothing again. */
export const triedName = ({ published }: MeasureGround, { name }: MeasureDraft): string => {
  if (name !== null) return name;
  let free = "_tried";
  while (Object.hasOwn(published.measures, free)) free += "_";
  return free;
};

/** What only the page says of a formula: what is kept from everyone, and what has no period here. */
const ownProblems = (
  model: EditorModel,
  formula: FormulaNode,
  at = "",
): ReturnType<FormulaCheck> => {
  if (formula.kind === "column") {
    const hidden = model.tables
      ?.find((one) => one.name === formula.table)
      ?.columns?.some((one) => one.name === formula.name && one.hidden === true);
    return hidden
      ? [{ path: at, reason: "protected_column", params: { column: formula.name } }]
      : [];
  }
  if (formula.kind !== "call") return [];
  const own =
    formula.fn === "compared" || formula.fn === "change"
      ? [{ path: at, reason: "nothing_to_compare", params: {} }]
      : [];
  return [...own, ...formula.args.flatMap((one, i) => ownProblems(model, one, `${at}/args/${i}`))];
};

export interface ReadMeasure {
  /** What it is as it stands; `null` while the formula is not understood. */
  readonly written: WrittenMeasure | null;
  /** What is wrong with the formula, to say it in its place. */
  readonly check: FormulaCheck;
  /** Something of it is of tables that keep pictures: how its dates are put together has to be said. */
  readonly overDates: boolean;
  /** What is wrong with it besides its formula: how it is shown. */
  readonly problem: string | null;
  /** It can be calculated. */
  readonly sound: boolean;
}

export function readDraft(
  ground: MeasureGround,
  draft: MeasureDraft,
  words: FormulaWords,
): ReadMeasure {
  const { published, model, currency } = ground;
  const name = triedName(ground, draft);
  const datasets = ground.datasets.map(checked);
  const format = formatOf(draft);
  const measured = (formula: FormulaNode): DataModelMeasure => {
    const bare: DataModelMeasure = {
      label: name,
      value: { kind: "formula", formula },
      ...(format === undefined ? {} : { format }),
    };
    return needsOverTime(published, name, bare) ? { ...bare, overTime: draft.overTime } : bare;
  };
  const check: FormulaCheck = (formula) => {
    const own = ownProblems(model, formula);
    if (own.length > 0) return own;
    return modelFormulaCheck(published, name, measured(formula), datasets, currency)(formula);
  };
  const parsed = draft.text.trim() === "" ? null : words.read(draft.text);
  const nothing = { written: null, check, overDates: false, problem: null, sound: false };
  if (parsed === null || !parsed.ok) return nothing;
  const { formula } = parsed;
  const whole = measured(formula);
  const candidate: DataModel = {
    ...published,
    measures: { ...published.measures, [name]: whole },
  };
  const at = `/measures/${name}`;
  const known = new Map(datasets.map((one) => [one.id, one]));
  const besides = [
    ...checkDataModel(candidate),
    ...checkDataModelDatasets(candidate, known, currency).problems,
  ].find(({ path }) => path.startsWith(`${at}/`) && !path.startsWith(`${at}/value/formula`));
  const overDates = whole.overTime !== undefined;
  const description = draft.description.trim();
  return {
    written: {
      label: draft.label.trim(),
      ...(description === "" ? {} : { description }),
      formula,
      ...(format === undefined ? {} : { format }),
      ...(overDates ? { overTime: draft.overTime } : {}),
    },
    check,
    overDates,
    problem: besides?.reason ?? null,
    sound: besides === undefined && check(formula).length === 0 && !usesComparison(candidate, name),
  };
}

const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();

/** Why it cannot be called that; `null` if it can. Two with one name could not be told apart. */
export function nameProblem(
  model: EditorModel,
  { name, label }: Pick<MeasureDraft, "name" | "label">,
): "missing" | "taken" | "long" | null {
  const wanted = fold(label);
  if (wanted === "") return "missing";
  if (label.trim().length > DATASET_COLUMN_LABEL_MAX_LENGTH) return "long";
  const taken = model.fields.some(
    (one) => one.role === "measure" && one.name !== name && fold(one.label) === wanted,
  );
  return taken ? "taken" : null;
}
