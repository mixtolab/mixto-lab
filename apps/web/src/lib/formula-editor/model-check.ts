/**
 * The check of a formula metric while it is typed: the same one that runs on saving the model
 * (`checkDataModel` and `checkDataModelDatasets`), on the model with the metric put in. It keeps only the
 * problems of its formula, each with its path inside it, to mark it in its place.
 */
import { jsonPointer } from "@mixto/core";
import {
  checkDataModel,
  checkDataModelDatasets,
  type DataModel,
  type DataModelMeasure,
  isFormulaMeasure,
} from "@mixto/core/data-model";
import type { FormulaNode } from "@mixto/core/formula";
import type { ModelDataset } from "@/lib/model-editor/types";
import type { FormulaCheck } from "./assist";

export function modelFormulaCheck(
  model: DataModel,
  name: string,
  /** The metric as it is left, if the form already builds it; without it, only with its name. */
  measure: DataModelMeasure | undefined,
  datasets: readonly ModelDataset[],
  workspaceCurrency: string | null,
): FormulaCheck {
  const known = new Map(datasets.map((one) => [one.id, one]));
  const prefix = jsonPointer(["measures", name, "value", "formula"]);
  return (formula: FormulaNode) => {
    const base = measure && isFormulaMeasure(measure) ? measure : undefined;
    const placed: DataModelMeasure = base
      ? { ...base, value: { ...base.value, formula } }
      : { label: name, value: { kind: "formula", formula } };
    const candidate: DataModel = { ...model, measures: { ...model.measures, [name]: placed } };
    const problems = [
      ...checkDataModel(candidate),
      ...checkDataModelDatasets(candidate, known, workspaceCurrency).problems,
    ];
    return problems
      .filter((one) => one.path === prefix || one.path.startsWith(`${prefix}/`))
      .map((one) => ({ ...one, path: one.path.slice(prefix.length) }));
  };
}
