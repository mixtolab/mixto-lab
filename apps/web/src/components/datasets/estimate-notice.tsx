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

/** What the notice shows: asking, the source's answer, or why it could not be estimated. */
export type EstimateState =
  | { kind: "loading" }
  | { kind: "done"; value: EstimateDto; published: boolean }
  | { kind: "failed"; error: ErrorKey; run?: RunFailureDetails };

/** What the estimate route answers, as the notice shows it. */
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
 * What the source estimates the query would read, before running it (ADR 0090). It says the three
 * things separately: the source cannot estimate, it can but did not report, or what it reported.
 * Never a price: the product does not know how much the source charges, only what it estimates.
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
          {/* With a row filter involved the number does not arrive: why is said. */}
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
 * The engine asked to confirm the read before running (ADR 0090): the connection has a warning
 * threshold and what the source estimates reaches it, or the source did not say how much it would
 * read. Nothing ran. "Run" asks for the run again with what was accepted here; "Cancel" runs
 * nothing. What is shown is what the server said in its rejection, not an estimate of the screen.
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
          // Without a number: it is not given to whoever has a row filter, or the source did not
          // say.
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
