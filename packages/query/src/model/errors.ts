/** The errors of a model's engine, with the stable codes of the contract (ADR 0225). */
import { AppError, type ErrorDetails } from "@mixto/core";
import type { DataModelErrorCode } from "@mixto/core/data-model";

/** Those that are not fixed by changing the question: they are of the data or of how they are. */
const OF_THE_DATA: ReadonlySet<DataModelErrorCode> = new Set([
  "relation_key_not_unique",
  "date_type_mismatch",
  "needs_saved_copy",
  "access_policy_not_applicable",
]);

export function modelError(code: DataModelErrorCode, details: ErrorDetails = {}): AppError {
  return new AppError(
    OF_THE_DATA.has(code) ? "conflict" : "validation_failed",
    `The model cannot answer the question (${code})`,
    { details: { ...details, reason: code } },
  );
}

/** A failure of the question that has no code of its own in the contract. */
export function questionError(reason: string, details: ErrorDetails = {}): AppError {
  return new AppError("validation_failed", "The question cannot be answered", {
    details: { ...details, reason },
  });
}
