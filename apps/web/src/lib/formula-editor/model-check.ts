/**
 * La revisión de una métrica por fórmula mientras se escribe: la misma que corre al guardar el modelo
 * (`checkDataModel` y `checkDataModelDatasets`), sobre el modelo con la métrica puesta. Se queda solo con
 * los problemas de su fórmula, cada uno con su ruta dentro de ella, para marcarlo en su lugar.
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
  /** La métrica como queda, si el formulario ya la arma; sin ella, solo con su nombre. */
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
