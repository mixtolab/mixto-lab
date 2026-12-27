"use client";

import { useTranslations } from "next-intl";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import {
  type ApiResult,
  type ErrorKey,
  errorKey,
  type ReadConfirmationAsk,
  type RunFailureDetails,
} from "@/lib/dataset-client";
import type { EstimateDto } from "@/lib/run-history-api";
import { useAppFormat } from "@/lib/use-format";
import { RunFailureList } from "./run-info";

/** Lo que muestra el aviso: pidiendo, la respuesta de la fuente, o por qué no se pudo estimar. */
export type EstimateState =
  | { kind: "loading" }
  | { kind: "done"; value: EstimateDto; published: boolean }
  | { kind: "failed"; error: ErrorKey; run?: RunFailureDetails };

/** Lo que responde la ruta de estimar, como lo muestra el aviso. */
export function estimateStateOf(
  response: ApiResult<EstimateDto>,
  published: boolean,
): EstimateState {
  if (response.ok) return { kind: "done", value: response.value, published };
  return {
    kind: "failed",
    error: response.status === 404 ? "unavailable" : errorKey(response),
    ...(response.run ? { run: response.run } : {}),
  };
}

/**
 * Lo que la fuente estima que leería la consulta, antes de ejecutarla (ADR 0090). Dice las tres
 * cosas por separado: la fuente no sabe estimar, sabe pero no informó, o lo que informó. Nunca
 * un precio: el producto no sabe cuánto cobra la fuente, solo lo que ella estima.
 */
export function EstimateNotice({ state, onClose }: { state: EstimateState; onClose: () => void }) {
  const t = useTranslations("datasets.estimate");
  const errors = useTranslations("datasets.errors");
  const format = useAppFormat();
  const failed = state.kind === "failed";
  const over = state.kind === "done" && state.value.kind === "estimated" && state.value.overLimit;
  return (
    <div
      role={failed || over ? "alert" : "status"}
      className={`flex flex-col gap-2 rounded-theme border px-3 py-2 text-body ${failed || over ? "border-danger" : ""}`}
    >
      <p className="font-emphasis">{t("title")}</p>
      {state.kind === "loading" ? <p>{t("estimating")}</p> : null}
      {state.kind === "failed" ? (
        <div className="flex flex-col gap-1 text-danger">
          <p>{t("failed")}</p>
          <p>{errors(state.error)}</p>
          {state.run ? <RunFailureList run={state.run} /> : null}
        </div>
      ) : null}
      {state.kind === "done" && state.value.kind === "unsupported" ? (
        <p>{t("unsupported")}</p>
      ) : null}
      {state.kind === "done" && state.value.kind === "unknown" ? <p>{t("unknown")}</p> : null}
      {state.kind === "done" && state.value.kind === "estimated" ? (
        <ul className="flex list-none flex-col gap-1">
          {state.value.bytesRead === null ? null : (
            <li>{t("bytes", { size: format.bytes(state.value.bytesRead) })}</li>
          )}
          {/* Con un filtro de filas de por medio el número no llega: se dice por qué. */}
          {state.value.withheld ? <li>{t("withheld")}</li> : null}
          {state.value.rows === null ? null : (
            <li>{t("rows", { rows: format.number(state.value.rows) })}</li>
          )}
          {state.value.overConfirm && state.value.confirmReadBytes !== null ? (
            <li>{t("threshold", { size: format.bytes(state.value.confirmReadBytes) })}</li>
          ) : null}
          <li>{t("limit", { size: format.bytes(state.value.maxBytesRead) })}</li>
          {state.value.overLimit ? <li className="text-danger">{t("overLimit")}</li> : null}
        </ul>
      ) : null}
      {state.kind === "done" && state.value.kind !== "unsupported" ? (
        <p className="text-caption text-muted-foreground">{t("noPrice")}</p>
      ) : null}
      {state.kind === "done" && state.published && state.value.kind !== "unsupported" ? (
        <p className="text-caption text-muted-foreground">{t("cached")}</p>
      ) : null}
      {state.kind === "loading" ? null : (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={onClose} className={`${buttonSecondary} h-8 px-3`}>
            {t("dismiss")}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * El motor pidió confirmar la lectura antes de ejecutar (ADR 0090): la conexión tiene umbral de
 * aviso y lo que la fuente estima lo alcanza, o la fuente no dijo cuánto leería. Nada se ejecutó.
 * "Ejecutar" vuelve a pedir la ejecución con lo que aquí se aceptó; "Cancelar" no ejecuta nada.
 * Lo que se muestra es lo que dijo el servidor en su rechazo, no una estimación de la pantalla.
 */
export function ReadConfirmNotice({
  ask,
  onConfirm,
  onCancel,
}: {
  ask: ReadConfirmationAsk;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("datasets.estimate");
  const format = useAppFormat();
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-theme border px-3 py-2 text-body">
      <p className="font-emphasis">{t("confirmTitle")}</p>
      <ul className="flex list-none flex-col gap-1">
        {ask.estimatedBytesRead !== null ? (
          <li>{t("bytes", { size: format.bytes(ask.estimatedBytesRead) })}</li>
        ) : (
          // Sin número: no se le entrega a quien tiene un filtro de filas, o la fuente no lo dijo.
          <li>{ask.withheld ? t("withheld") : t("askUnknown")}</li>
        )}
        <li>{t("threshold", { size: format.bytes(ask.confirmReadBytes) })}</li>
      </ul>
      <p className="text-caption text-muted-foreground">{t("noPrice")}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={onConfirm} className={`${buttonPrimary} h-8 px-3`}>
          {t("run")}
        </button>
        <button type="button" onClick={onCancel} className={`${buttonSecondary} h-8 px-3`}>
          {t("cancel")}
        </button>
      </div>
    </div>
  );
}
