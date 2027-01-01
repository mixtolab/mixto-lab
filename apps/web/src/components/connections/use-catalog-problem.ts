"use client";

/** Why what a source has could not be read, in the words of the app. */
import { useTranslations } from "next-intl";
import type { ApiProblem } from "@/lib/connector-form";
import type { SourceHelp } from "@/lib/source-help";
import { useSourceErrorText } from "./test-result";

type ErrorKey = "forbidden" | "notFound" | "unexpected" | "noCatalog" | "timeout";

/** Which error key a problem of the API shows. Source failures go apart. */
function errorKeyOf(problem: ApiProblem): ErrorKey | null {
  switch (problem.kind) {
    case "forbidden":
      return "forbidden";
    case "not_found":
      return "notFound";
    case "no_catalog":
      return "noCatalog";
    case "source":
      return problem.errorClass === "timeout" ? "timeout" : null;
    default:
      return "unexpected";
  }
}

/** What did not go well: a text of the app, or what to do according to the connector. */
export type CatalogFailure = string | SourceHelp;

export function useCatalogProblem(): (problem: ApiProblem) => CatalogFailure {
  const t = useTranslations("connections.catalog");
  const sourceError = useSourceErrorText();
  return (problem) => {
    if (problem.kind === "source" && problem.help) return problem.help;
    const key = errorKeyOf(problem);
    if (key) return t(`errors.${key}`);
    return problem.kind === "source" ? sourceError(problem.errorClass) : t("errors.unexpected");
  };
}
