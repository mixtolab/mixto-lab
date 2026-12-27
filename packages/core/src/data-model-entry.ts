/**
 * La entrada `@mixto/core/data-model`: el modelo de datos, su pregunta y sus medidas por fórmula. Va
 * aparte del índice porque trae el lenguaje de fórmulas entero, y ni el navegador ni los hilos que
 * dibujan gráficos lo usan.
 */
export * from "./data-model";
export {
  baseOf as formulaSummaryTable,
  type DataModelAggregateMeasure,
  type DataModelFormulaMeasure,
  isFormulaMeasure,
  type ModelFormulaKinds,
  measureDivides,
  usesComparison,
  withOwnUnit,
} from "./data-model-formulas";
export * from "./data-model-question";
export * from "./data-model-versions";
