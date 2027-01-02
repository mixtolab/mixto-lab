"use client";

/**
 * The last line of a calculated column that is being made (ADR 0520): what to do next, what came out of it, or what is
 * wrong and how it is fixed.
 */
import type { DatasetColumnType } from "@mixto/core";
import { columnCalculations, type FormulaNode, printFormula } from "@mixto/core/formula";
import { buttonClass, Popover } from "@mixto/ui";
import { CircleAlert } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import type { Messages } from "@/i18n/messages";
import {
  type Making,
  type MakingProblem,
  NEW_COLUMN,
  withRecipe,
} from "@/lib/calculated-column/making";
import { ratioOf, totalRatio } from "@/lib/calculated-column/recipe";
import { modelPath } from "@/lib/model-map/address";
import { workspaceHref } from "@/lib/nav";
import type { EditorModel } from "@/lib/page-editor/model";
import { useAppFormat } from "@/lib/use-format";
import type { MakingDesk } from "./use-making";

type AskKey = keyof Messages["datasets"]["calculated"]["asks"];
type ProblemKey = keyof Messages["datasets"]["calculated"]["problems"];
type TypeKey = keyof Messages["datasets"]["calculated"]["types"];

const PROBLEMS: Readonly<Record<string, ProblemKey>> = {
  syntax: "syntax",
  too_large: "tooLarge",
  unknown_function: "unknownFunction",
  wrong_arguments: "wrongArguments",
  wrong_type: "wrongType",
  not_constant: "notConstant",
  not_allowed: "notAllowed",
  unknown_name: "unknownName",
  ambiguous_field: "ambiguous",
  mixed_levels: "summary",
  nested_summary: "summary",
  wrong_level: "summary",
  mixed_units: "mixedUnits",
  cycle: "cycle",
};
const TYPES: Readonly<Record<string, TypeKey>> = {
  number: "number",
  integer: "number",
  decimal: "number",
  float: "number",
  text: "text",
  boolean: "boolean",
  day: "date",
  date: "date",
  datetime: "datetime",
  time: "time",
};

const linkClass = "font-emphasis text-primary hover:underline";

/** What is asked for while the sentence is not complete. */
function askOf({ recipe }: Making, { in: place }: MakingDesk): AskKey {
  switch (recipe.kind) {
    case "math":
      return recipe.left === null ? "left" : "right";
    case "bands":
      return recipe.of === null ? "bands" : "limits";
    case "texts":
      return recipe.first === null ? "first" : "second";
    case "date":
      return "date";
    case "fill":
      return recipe.of === null
        ? "fill"
        : place.columns.find((one) => one.name === recipe.of)?.type === "date"
          ? "fillDay"
          : "fillWith";
    case "formula":
      return "formula";
  }
}

export function MakingSays({
  id,
  desk,
  name,
  slug,
  datasetId,
  model,
  truncated,
}: {
  id: string;
  desk: MakingDesk;
  /** What it is called now. */
  name: string;
  slug: string;
  datasetId: string;
  /** The model the table is in, where a measure of it goes. */
  model: EditorModel | null;
  /** There are more rows than these. */
  truncated: boolean;
}) {
  const t = useTranslations("datasets.calculated");
  const { making, reading, problem } = desk;
  if (making === null) return null;
  const text =
    problem === null ? null : (
      <Problem problem={problem} desk={desk}>
        {problem.fix === null || making.recipe.kind !== "formula" ? null : (
          <Fix desk={desk} problem={problem} text={making.recipe.text} />
        )}
      </Problem>
    );
  // By hand, what was last worked out stays in sight, and so does what is said of it.
  const incomplete = reading?.formula == null;
  return (
    <div
      id={id}
      role="status"
      className="flex min-h-8 flex-wrap items-center gap-x-3.5 gap-y-1 border-t px-4 py-1.5 text-support max-md:px-3"
    >
      {text ??
        (incomplete ? (
          <>
            <span className="font-emphasis text-primary">{t(`asks.${askOf(making, desk)}`)}</span>
            {desk.isNew && desk.uses.size === 0 ? (
              <span className="text-muted-foreground">{t("perRow")}</span>
            ) : null}
          </>
        ) : (
          <Result
            desk={desk}
            name={name}
            slug={slug}
            datasetId={datasetId}
            model={model}
            truncated={truncated}
          />
        ))}
    </div>
  );
}

function Problem({
  problem: { reason, params },
  desk,
  children,
}: {
  problem: MakingProblem;
  desk: MakingDesk;
  children: ReactNode;
}) {
  const t = useTranslations("datasets.calculated");
  const said = (value: unknown) => (typeof value === "string" ? value : "");
  const type = (value: unknown) => {
    const [first] = Array.isArray(value) ? value : [value];
    const key = TYPES[said(first)];
    return key === undefined ? t("types.other") : t(`types.${key}`);
  };
  const unfinished = desk.isUnfinished;
  const named = said(params.name);
  const column = desk.in.columns.find((one) => one.name === named);
  const key = unfinished ? "unfinished" : (PROBLEMS[reason] ?? "syntax");
  const minimum = typeof params.minimum === "number" ? params.minimum : 0;
  const text =
    key === "mixedUnits" && params.expected !== null && params.actual !== null
      ? t("problems.mixedTwo", { one: said(params.expected), other: said(params.actual) })
      : t(`problems.${key}`, {
          name: column?.label ?? named,
          count: minimum,
          expected: type(params.expected),
          actual: type(params.actual),
        });
  if (unfinished) return <span className="text-muted-foreground">{text}</span>;
  return (
    <>
      <span className="inline-flex items-center gap-1.5 text-danger">
        <CircleAlert aria-hidden className="size-3.5 shrink-0" />
        {text}
      </span>
      {children}
    </>
  );
}

/** What was surely meant, to change it with one touch. */
function Fix({ desk, problem, text }: { desk: MakingDesk; problem: MakingProblem; text: string }) {
  const t = useTranslations("datasets.calculated");
  const { making, in: place, words } = desk;
  const { fix } = problem;
  if (fix === null || making === null) return null;
  const name = words.names.find((one) => one.insert === fix.insert)?.label;
  return (
    <button
      type="button"
      className={linkClass}
      onClick={() =>
        desk.change(
          withRecipe(
            making,
            { kind: "formula", text: text.slice(0, fix.from) + fix.insert + text.slice(fix.to) },
            place,
          ),
        )
      }
    >
      {t("changeFor", { name: name ?? fix.insert.replace("(", "") })}
    </button>
  );
}

const isNumber = (type: DatasetColumnType | undefined) =>
  type === "integer" || type === "decimal" || type === "float";

function Result({
  desk,
  name,
  slug,
  datasetId,
  model,
  truncated,
}: {
  desk: MakingDesk;
  name: string;
  slug: string;
  datasetId: string;
  model: EditorModel | null;
  truncated: boolean;
}) {
  const t = useTranslations("datasets.calculated");
  const format = useAppFormat();
  const { making, facts, in: place, only, closed } = desk;
  const column = making?.column ?? null;
  if (making === null || column === null) return null;
  const b = (chunks: ReactNode) => <strong className="numeric">{chunks}</strong>;
  const nameOf = (one: string | null) => {
    const found = place.columns.find(({ name: known }) => known === one);
    return found?.label ?? one ?? "";
  };
  if (closed !== null)
    return <span className="text-muted-foreground">{t(`closed.${closed}`)}</span>;
  const { formula } = column;
  const isWeekday = formula?.kind === "call" && formula.fn === "weekday";
  const aside =
    formula !== undefined && isNumber(column.type) && ratioOf(formula) !== null ? (
      <Total
        desk={desk}
        formula={formula}
        name={name}
        slug={slug}
        datasetId={datasetId}
        model={model}
      />
    ) : isWeekday ? (
      <span className="text-muted-foreground md:ml-auto">{t("weekday")}</span>
    ) : null;
  // It is being looked at: in an instant there is something to say.
  if (facts === null) return <span className="text-muted-foreground">{t("looking")}</span>;
  const total = { rows: facts.rows, total: format.number(facts.rows) };
  const empty = facts.empty.length;
  const why = facts.why;
  const reason =
    why === null || why.reason.is === "other"
      ? null
      : why.reason.is === "column"
        ? t("why.column", { name: nameOf(why.reason.name) })
        : why.reason.is === "zero"
          ? why.reason.name === null
            ? t("why.zero")
            : t("why.zeroOf", { name: nameOf(why.reason.name) })
          : t("why.unmatched");
  return (
    <>
      {facts.rows === 0 ? (
        <span>{t("noRows")}</span>
      ) : only !== null ? (
        <>
          <span>{t.rich("onlyEmpty", { ...total, b, written: format.number(empty) })}</span>
          <button type="button" className={linkClass} onClick={() => desk.setOnlyEmpty(false)}>
            {t("seeAll")}
          </button>
        </>
      ) : empty === 0 ? (
        <span>{t.rich(truncated ? "fullFirst" : "full", { ...total, b })}</span>
      ) : (
        <>
          <span>
            {t.rich(truncated ? "emptyInFirst" : "emptyIn", {
              ...total,
              b,
              written: format.number(empty),
            })}
            {reason === null ? null : t(why?.all ? "because" : "mostlyBecause", { reason })}
          </span>
          <button type="button" className={linkClass} onClick={() => desk.setOnlyEmpty(true)}>
            {t("seeEmpty")}
          </button>
        </>
      )}
      {facts.below === 0 || only !== null ? null : (
        <span>{t.rich("below", { b, written: format.number(facts.below) })}</span>
      )}
      {aside}
    </>
  );
}

/** As a model writes it: each column with its table. */
function inModel(formula: FormulaNode, table: string): string {
  const placed = (node: FormulaNode): FormulaNode =>
    node.kind === "column"
      ? { ...node, table }
      : node.kind === "call"
        ? { ...node, args: node.args.map(placed) }
        : node;
  return printFormula(placed(formula));
}

/** A ratio of each row does not add up: the one of the total is a measure. */
function Total({
  desk,
  formula,
  name,
  slug,
  datasetId,
  model,
}: {
  desk: MakingDesk;
  formula: FormulaNode;
  name: string;
  slug: string;
  datasetId: string;
  model: EditorModel | null;
}) {
  const t = useTranslations("datasets.calculated");
  const { making, in: place, words, all } = desk;
  const column = making?.column;
  const measure = totalRatio(formula);
  if (measure === null || making === null) return null;
  // The model knows what the query brings, and the calculated ones once they are published: it goes by the first.
  const own = making.of ?? NEW_COLUMN;
  const expanded = columnCalculations(
    place.columns.filter((one) => one.formula === undefined),
    { columns: all, settings: { timezone: "UTC", weekStart: 1, today: "2000-01-01" } },
  ).find((one) => one.name === own)?.formula;
  const whole = expanded === undefined ? null : totalRatio(expanded);
  const table = model?.tables?.find((one) => one.datasetId === datasetId)?.name;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 text-muted-foreground md:ml-auto">
      {t("ratio")}
      <Popover
        label={t("measure.title")}
        align="end"
        trigger={
          <button type="button" className={linkClass}>
            {t("measure.create")}
          </button>
        }
      >
        <div className="flex w-72 flex-col gap-2 text-support">
          <p className="font-emphasis">{t("measure.named", { name })}</p>
          <code className="break-words font-mono text-caption">= {words.write(measure)}</code>
          <p className="text-muted-foreground">{t("measure.why")}</p>
          {model === null || whole === null || table === undefined ? (
            <p className="text-muted-foreground">{t("measure.noModel")}</p>
          ) : (
            <Link
              className={buttonClass("primary", "small")}
              href={workspaceHref(
                slug,
                modelPath(model.id, {
                  kind: "new-measure",
                  measure: {
                    name,
                    formula: inModel(whole, table),
                    percent: column?.format === "percent",
                  },
                }),
              )}
            >
              {t("measure.in", { model: model.name })}
            </Link>
          )}
        </div>
      </Popover>
    </span>
  );
}
