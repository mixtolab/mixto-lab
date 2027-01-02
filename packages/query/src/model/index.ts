/** The engine of a data model (F5a task 2, ADR 0237). */
export { atOnce } from "./at-once";
export type { ModelComparisonRule } from "./compared";
export { answerModelQuestion } from "./engine";
export {
  type CheckedCopy,
  checkSummary,
  type SummaryCheck,
  type SummaryProblem,
  type SummaryVerdict,
} from "./summary-check";
export type {
  ModelDataset,
  ModelEngineInput,
  ModelPlace,
  ModelStatement,
  ModelStatementResult,
  ModelSummary,
} from "./types";
