"use client";

import { useTranslations } from "next-intl";
import type { RunResponseDto } from "@/lib/dataset-api";
import type { RunFailureDetails } from "@/lib/dataset-client";
import { useAppFormat } from "@/lib/use-format";
import { HelpCode } from "../connections/source-help";

/**
 * El aviso de que el resultado es de antes (ADR 0111): lo guardado venció, se entregó porque el
 * dataset pidió "servir y refrescar", y se está recalculando. Dice desde cuándo venció y qué pasó
 * con el refresco. Sin esto, quien ve la tabla creería que son datos de hoy.
 */
export function StaleNotice({ last }: { last: RunResponseDto | null }) {
  const t = useTranslations("datasets.cache.staleNotice");
  const format = useAppFormat();
  if (last?.stale !== true) return null;
  const expired = last.expiresAt ? new Date(last.expiresAt) : null;
  return (
    <section
      role="status"
      data-testid="stale-notice"
      aria-label={t("title")}
      className="mb-3 flex flex-col gap-1 break-words rounded-theme border border-warning px-3 py-2 text-body"
    >
      <p className="font-emphasis text-warning">{t("title")}</p>
      {expired ? <p>{t("expired", { when: format.relative(expired, new Date()) })}</p> : null}
      <p>{t(last.refresh ?? "unavailable")}</p>
    </section>
  );
}

/** Qué pasó con la última corrida: de dónde vinieron los datos y cuánto tardó. */
export function CacheInfo({ last }: { last: RunResponseDto | null }) {
  const t = useTranslations("datasets.cache");
  const format = useAppFormat();
  if (!last) return <p className="text-body text-muted-foreground">{t("none")}</p>;
  return (
    <dl className="grid max-w-md grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-body">
      <dt className="text-muted-foreground">{t("origin")}</dt>
      <dd>{t(`origins.${last.origin}`)}</dd>
      <dt className="text-muted-foreground">{t("age")}</dt>
      <dd>{last.ageSeconds === null ? t("fresh") : format.duration(last.ageSeconds, "seconds")}</dd>
      {last.stale === true ? (
        <>
          <dt className="text-muted-foreground">{t("staleState")}</dt>
          <dd>
            {last.expiresAt ? format.dateTime(new Date(last.expiresAt), "short", "short") : ""}
          </dd>
        </>
      ) : null}
      {last.origin === "cache" && last.stale !== true ? (
        <>
          <dt className="text-muted-foreground">{t("expires")}</dt>
          <dd>
            {last.expiresAt
              ? format.dateTime(new Date(last.expiresAt), "short", "short")
              : t("noExpiry")}
          </dd>
        </>
      ) : null}
      {last.saved ? (
        <>
          <dt className="text-muted-foreground">{t("savedCopy")}</dt>
          <dd>
            {format.dateTime(new Date(last.saved.readAt), "medium", "short")}
            {last.saved.late ? ` (${t("savedLate")})` : ""}
          </dd>
        </>
      ) : null}
      <dt className="text-muted-foreground">{t("duration")}</dt>
      <dd>{format.duration(last.durationMs, "milliseconds")}</dd>
      <dt className="text-muted-foreground">{t("rows")}</dt>
      <dd>
        {last.rows.length}
        {last.truncated ? ` (${t("truncated")})` : ""}
      </dd>
    </dl>
  );
}

/** Cuántas líneas de detalle se muestran de un rechazo; el resto se cuenta. */
const MAX_DETAIL_LINES = 8;

/**
 * Lo que el motor contó de un rechazo: dónde está cada problema del texto, qué parámetro falla,
 * qué encontró el filtro de solo lectura, el tope que se pasó, el mensaje de la fuente y, si la
 * fuente no entendió la consulta, con qué tipo viajó cada parámetro y qué declarar. Nunca hay
 * valores de parámetros: el motor no los manda.
 */
export function RunFailureList({ run }: { run: RunFailureDetails }) {
  const t = useTranslations("datasets.problems");
  const format = useAppFormat();
  const lines = [
    ...run.template.map((p) =>
      t("atPosition", {
        line: p.line,
        column: p.column,
        problem: t(`template.${p.problem}`),
      }),
    ),
    ...run.parameters.map((p) =>
      t("forParameter", { parameter: p.parameter, problem: t(`parameters.${p.problem}`) }),
    ),
    ...run.readOnly.map((p) =>
      p.word === null
        ? t(`readOnly.${p.problem}`)
        : t("withWord", { problem: t(`readOnly.${p.problem}`), word: p.word }),
    ),
  ];
  if (run.limit?.kind === "time") {
    lines.push(t("maxSeconds", { seconds: Math.max(1, Math.round(run.limit.max / 1000)) }));
  }
  if (run.limit?.kind === "bytes_read") {
    lines.push(t("maxMegabytes", { size: format.bytes(run.limit.max) }));
  }
  if (run.sourceMessage !== null) lines.push(t("sourceMessage", { message: run.sourceMessage }));
  // La fuente no entendió la consulta y hay parámetros que viajan con su tipo: qué declarar.
  if (run.typedParameters.length > 0) {
    const names = run.typedParameters.map((p) =>
      t("typedParameter", { parameter: p.parameter, type: t(`typed.${p.type}`) }),
    );
    lines.push(t("typedHint", { parameters: names.join("; ") }));
  }
  if (lines.length === 0 && !run.help) return null;
  const shown = lines.slice(0, MAX_DETAIL_LINES);
  const more = lines.length - shown.length;
  return (
    <ul aria-label={t("title")} className="flex list-disc flex-col gap-1 pl-5 text-body">
      {shown.map((line, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: dos líneas pueden decir lo mismo y no cambian de lugar.
        <li key={index} className="break-words">
          {line}
        </li>
      ))}
      {more > 0 ? <li>{t("more", { count: more })}</li> : null}
      {run.help ? (
        <li className="list-none">
          <HelpCode help={run.help} />
        </li>
      ) : null}
    </ul>
  );
}
