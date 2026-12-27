"use client";

import type { TestReport } from "@mixto/connectors";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { buttonSecondary } from "@/components/state-panel";
import { callApi } from "@/lib/api-client";
import { isTestReport, minutesToWait } from "@/lib/connector-form";
import { TestResult, useSourceErrorText } from "./test-result";

/** Prueba la conexión guardada, paso por paso, y deja anotado cuándo y cómo salió. */
export function TestSaved({ slug, connectionId }: { slug: string; connectionId: string }) {
  const t = useTranslations("connections");
  const router = useRouter();
  const sourceError = useSourceErrorText();
  const [report, setReport] = useState<TestReport | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  async function run() {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setPending(true);
    setReport(null);
    setFailure(null);
    const result = await callApi(
      `/api/w/${encodeURIComponent(slug)}/connections/${encodeURIComponent(connectionId)}/test`,
      { method: "POST", signal: controller.signal },
    );
    if (abort.current !== controller) return;
    setPending(false);
    if (result.ok) {
      const body = result.body as { report?: unknown } | null;
      if (body && isTestReport(body.report)) setReport(body.report);
      else setFailure(t("errors.unexpected"));
      // La fecha de la última prueba cambió.
      router.refresh();
    } else if (!result.aborted) {
      const problem = result.problem;
      setFailure(
        problem.kind === "source"
          ? sourceError(problem.errorClass)
          : problem.kind === "rate_limited"
            ? t("errors.testLimited", {
                minutes: minutesToWait(problem.retryAfterSeconds),
              })
            : problem.kind === "forbidden"
              ? t("errors.forbidden")
              : problem.kind === "not_found"
                ? t("errors.notFound")
                : t("errors.unexpected"),
      );
      router.refresh();
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div>
        <button
          type="button"
          disabled={pending}
          onClick={() => void run()}
          className={buttonSecondary}
        >
          {pending ? t("test.running") : t("test.saved")}
        </button>
      </div>
      {failure ? (
        <p
          role="alert"
          className="rounded-theme border border-danger px-3 py-2 text-body text-danger"
        >
          {failure}
        </p>
      ) : null}
      {report ? <TestResult report={report} /> : null}
    </div>
  );
}
