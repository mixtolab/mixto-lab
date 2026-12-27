/** Los errores del motor de un modelo, con los códigos estables del contrato (ADR 0225). */
import { AppError, type ErrorDetails } from "@mixto/core";
import type { DataModelErrorCode } from "@mixto/core/data-model";

/** Los que no se arreglan cambiando la pregunta: son de los datos o de cómo están. */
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

/** Una falla de la pregunta que no tiene código propio en el contrato. */
export function questionError(reason: string, details: ErrorDetails = {}): AppError {
  return new AppError("validation_failed", "The question cannot be answered", {
    details: { ...details, reason },
  });
}
