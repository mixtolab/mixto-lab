"use client";

/** What is said where a figure is not there yet: it is on its way, it costs, or it failed. */
import { useTranslations } from "next-intl";
import { ReadConfirmNotice } from "@/components/datasets/estimate-notice";
import { buttonSecondary } from "@/components/forms/classes";
import type { Asked } from "@/lib/model-map/questions";
import type { Reading } from "@/lib/model-map/readings";
import type { Desk, ModelFigures } from "./use-model-figures";

const isError = (
  t: ReturnType<typeof useTranslations<"models.errors">>,
  key: string | null,
): key is "unexpected" => key !== null && t.has(key as "unexpected");

/** The words of a failure of the server, by its reason or by its kind. */
export function useFailureText() {
  const t = useTranslations("models.errors");
  return ({ code, reason }: { readonly code: string; readonly reason: string | null }): string => {
    const key = [reason, code].find((one): one is "unexpected" => isError(t, one)) ?? "unexpected";
    return t(key);
  };
}

/** `null` if there is an answer to draw. */
export function ReadingState({
  desk: { readings },
  asked,
  reading,
  failed,
}: {
  desk: Desk;
  asked: Asked;
  reading: Reading | undefined;
  /** What it says if it could not be calculated, when there is something better to say. */
  failed?: string | undefined;
}) {
  const t = useTranslations("models.map");
  const errorText = useFailureText();
  if (reading?.kind === "ready") return null;
  if (reading === undefined || reading.kind === "loading") {
    return (
      <p role="status" className="py-6 text-muted-foreground">
        {t("reading")}
      </p>
    );
  }
  if (reading.kind === "confirm") {
    const { estimatedBytesRead } = reading.ask;
    return (
      <div className="max-w-xl py-2">
        <ReadConfirmNotice
          ask={reading.ask}
          onCancel={() => readings.forget(asked)}
          onConfirm={() => readings.readNow(asked, { bytesRead: estimatedBytesRead })}
        />
      </div>
    );
  }
  const unkept = reading.kind === "unkept";
  // Asking again for the same model with something wrong would say the same.
  const wrong = reading.kind === "failed" && reading.reason === "invalid_model";
  return (
    <div role={unkept ? "status" : "alert"} className="flex flex-col items-start gap-3 py-4">
      <p className={unkept ? "text-muted-foreground" : ""}>
        {unkept ? t("costs") : (failed ?? errorText(reading))}
      </p>
      {wrong ? null : (
        <button type="button" className={buttonSecondary} onClick={() => readings.readNow(asked)}>
          {t(unkept ? "read" : "retry")}
        </button>
      )}
    </div>
  );
}

/** What of the figures of the map was not read on its own: it is read when the person says so. */
export function ReadConfirm({
  desk: { readings },
  waiting,
}: {
  desk: Desk;
  waiting: ModelFigures["waiting"];
}) {
  const t = useTranslations("models.map");
  const unkept = waiting.filter(({ reading }) => reading.kind === "unkept");
  const large = waiting.flatMap(({ asked, reading }) =>
    reading.kind === "confirm" ? [{ asked, ask: reading.ask }] : [],
  );
  const [next] = large;
  if (next !== undefined) {
    return (
      <div className="shrink-0 p-3">
        <ReadConfirmNotice
          ask={next.ask}
          onCancel={() => readings.forget(next.asked)}
          onConfirm={() => readings.readNow(next.asked, { bytesRead: next.ask.estimatedBytesRead })}
        />
      </div>
    );
  }
  if (unkept.length === 0) return null;
  return (
    <div
      role="status"
      className="flex min-h-control shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1 text-body text-muted-foreground"
    >
      <span>{t("costs")}</span>
      <button
        type="button"
        className={buttonSecondary}
        onClick={() => {
          for (const { asked } of unkept) readings.readNow(asked);
        }}
      >
        {t("readAll")}
      </button>
    </div>
  );
}
