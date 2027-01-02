"use client";

/** What still has to be fixed to publish, said with the names the person gave. */
import type { DataModel } from "@mixto/core/data-model";
import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ModelProblem } from "@/lib/model-client";
import { problemPlace } from "@/lib/model-editor/document";
import { endKey, joinKey, type MapChoice, measureKey } from "@/lib/model-map/graph";

/** What a problem is about, on the map; `null` if it is of something that is not drawn. */
export function choiceOf(model: DataModel, { path }: ModelProblem): MapChoice | null {
  const { section, name } = problemPlace(path);
  if (name === null) return null;
  if (section === "tables") return { kind: "table", name };
  if (section === "relations") return { kind: "join", key: name };
  if (section === "measures") return { kind: "measure", name };
  if (section === "sets") return { kind: "set", name };
  const cut = section === "dimensions" ? model.dimensions[name] : undefined;
  return cut === undefined ? null : { kind: "column", table: cut.table, column: cut.column };
}

const keyOfChoice = (choice: MapChoice): string | null => {
  if (choice.kind === "table") return endKey({ table: choice.name, column: null });
  if (choice.kind === "join") return joinKey(choice.key);
  if (choice.kind === "measure") return measureKey(choice.name);
  return choice.kind === "column" ? endKey(choice) : null;
};

/** The pieces of the map that are marked. */
export const brokenOf = (
  model: DataModel,
  problems: readonly ModelProblem[],
): ReadonlySet<string> =>
  new Set(
    problems.flatMap((one) => {
      const choice = choiceOf(model, one);
      const key = choice === null ? null : keyOfChoice(choice);
      return key === null ? [] : [key];
    }),
  );

const PLACES = {
  tables: "table",
  relations: "relation",
  dimensions: "dimension",
  measures: "measure",
  sets: "set",
  hierarchies: "hierarchy",
  time: "calendar",
  rates: "rates",
  openTables: "openTables",
  document: "document",
} as const;

export function ModelProblems({
  model,
  problems,
  tableName,
  onChoose,
}: {
  model: DataModel;
  problems: readonly ModelProblem[];
  tableName: (table: string) => string;
  onChoose: (choice: MapChoice) => void;
}) {
  const t = useTranslations("models.problemsBox");
  const reasons = useTranslations("models.problem");
  if (problems.length === 0) return null;
  const titleIn = (section: string, name: string): string => {
    const relation = section === "relations" ? model.relations[name] : undefined;
    if (relation !== undefined) return `${tableName(relation.from)} → ${tableName(relation.to)}`;
    if (section === "tables") return tableName(name);
    const pieces: Record<string, Record<string, { label?: string | undefined }>> = {
      dimensions: model.dimensions,
      hierarchies: model.hierarchies,
      measures: model.measures,
      sets: model.sets ?? {},
    };
    return pieces[section]?.[name]?.label ?? name;
  };
  const line = (problem: ModelProblem): string => {
    const reason = problem.reason as "invalid";
    const text = reasons.has(reason) ? reasons(reason) : reasons("invalid");
    const named = problem.params.column ?? problem.params.name;
    const detail =
      problem.params.column === undefined && typeof named === "string" && named in model.measures
        ? titleIn("measures", named)
        : named;
    const message = typeof detail === "string" ? t("detail", { message: text, detail }) : text;
    const { section, name } = problemPlace(problem.path);
    if (name !== null) return t(PLACES[section], { name: titleIn(section, name), message });
    if (section === "time") return t("calendar", { message });
    if (section === "rates") return t("rates", { message });
    return message;
  };
  return (
    <ul
      aria-label={t("title", { count: problems.length })}
      className="max-h-32 shrink-0 overflow-y-auto border-b"
    >
      {problems.map((problem) => {
        const choice = choiceOf(model, problem);
        const inside = (
          <>
            <TriangleAlert aria-hidden className="size-4 shrink-0 text-danger" />
            <span className="min-w-0">{line(problem)}</span>
          </>
        );
        const look = "flex min-h-control w-full items-center gap-2.5 px-4 text-left";
        return (
          <li key={`${problem.path} ${problem.reason}`}>
            {choice === null ? (
              <p className={look}>{inside}</p>
            ) : (
              <button
                type="button"
                className={`${look} motion-colors hover:bg-accent hover:text-accent-foreground`}
                onClick={() => onChoose(choice)}
              >
                {inside}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
