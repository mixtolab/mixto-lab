"use client";

import { useTranslations } from "next-intl";
import type { FileProblem } from "@/lib/file-upload";

/** An error shown on the load screen, with its detail if it brings it. */
export function ProblemText({ problem }: { problem: FileProblem }) {
  const t = useTranslations("files.errors");
  const key = problem.key as Parameters<typeof t>[0];
  return (
    <div
      role="alert"
      className="flex min-w-0 flex-col gap-1 rounded-theme border border-danger px-3 py-2 text-body text-danger"
    >
      <p data-testid="file-problem" data-problem={problem.key}>
        {t(key, problem.values)}
      </p>
      {problem.detail ? (
        <p className="break-words font-mono text-caption">
          {t("detail", { text: problem.detail })}
        </p>
      ) : null}
    </div>
  );
}
