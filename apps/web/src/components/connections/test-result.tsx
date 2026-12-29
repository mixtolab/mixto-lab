"use client";

import { useMessages, useTranslations } from "next-intl";
import { type ConnectionTestReport, type StepView, stepViews } from "@/lib/connector-form";
import { SourceHelpBlock } from "./source-help";

const statusClass: Record<StepView["status"], string> = {
  passed: "text-success",
  failed: "text-danger",
  skipped: "text-muted-foreground",
};

/** Una clase de error de la fuente en el idioma de la pantalla; una desconocida, como `unavailable`. */
export function useSourceErrorText() {
  const t = useTranslations("connections.errorClass");
  const known = useMessages().connections.errorClass;
  return (errorClass: string) =>
    t(Object.hasOwn(known, errorClass) ? (errorClass as keyof typeof known) : "unavailable");
}

/**
 * El diagnóstico de una prueba, paso por paso. El mensaje original de la fuente se muestra a
 * quien administra la conexión: la pantalla solo la ve quien puede hacerlo.
 */
export function TestResult({ report }: { report: ConnectionTestReport }) {
  const t = useTranslations("connections.test");
  const stepNames = useMessages().connections.test.steps;
  const errorText = useSourceErrorText();
  const steps = stepViews(report);
  const refused = report.queriesRefused === true;
  return (
    <section
      aria-labelledby="test-result-title"
      data-testid="test-result"
      data-ok={report.ok && !refused ? "true" : "false"}
      className="flex flex-col gap-3 rounded-theme border bg-surface p-4 text-surface-foreground"
    >
      <h3 id="test-result-title" className="font-emphasis">
        {t("title")}
      </h3>
      <p
        role="status"
        className={`text-body font-emphasis ${report.ok && !refused ? "text-success" : "text-danger"}`}
      >
        {refused ? t("refused") : report.ok ? t("ok") : t("failed")}
      </p>
      <ol className="flex flex-col gap-2">
        {steps.map((step) => (
          <li key={step.step} data-step={step.step} data-status={step.status} className="text-body">
            <div className="flex items-center justify-between gap-3">
              <span>
                {Object.hasOwn(stepNames, step.step)
                  ? t(`steps.${step.step}` as "steps.resolve")
                  : step.step}
              </span>
              <span className={`shrink-0 font-emphasis ${statusClass[step.status]}`}>
                {t(`status.${step.status}`)}
              </span>
            </div>
            {step.help ? (
              <div className="text-danger">
                <SourceHelpBlock help={step.help} />
              </div>
            ) : step.errorClass ? (
              <p className="mt-1 text-danger">{errorText(step.errorClass)}</p>
            ) : null}
            {step.sourceMessage ? (
              <details className="mt-1">
                <summary className="cursor-pointer text-caption text-muted-foreground">
                  {t("sourceMessage")}
                </summary>
                <pre className="mt-1 whitespace-pre-wrap break-words rounded-theme border bg-background p-2 text-caption">
                  {step.sourceMessage}
                </pre>
              </details>
            ) : null}
          </li>
        ))}
      </ol>
      {report.sourceVersion ? (
        <p className="text-caption text-muted-foreground">
          {t("version")}: {report.sourceVersion}
        </p>
      ) : null}
      <p
        data-testid="write-access"
        data-write={report.writeAccess}
        className={`text-body ${report.writeAccess === "detected" || refused ? "font-emphasis text-warning" : "text-muted-foreground"}`}
      >
        {refused && report.writeAccess !== "not_detected"
          ? t(`writeRefused.${report.writeAccess}`)
          : t(`write.${report.writeAccess}`)}
      </p>
    </section>
  );
}
