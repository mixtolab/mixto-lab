"use client";

/**
 * A measure made or changed without leaving the page (ADR 0390): what it is called, its formula, what
 * it gives and who can use it. What the formula names is touched in the list beside it, which is
 * always in sight.
 */
import { DATA_MODEL_UNIT_MAX_LENGTH } from "@mixto/core/data-model";
import { DATASET_COLUMN_MAX_DECIMALS, periodWriter } from "@mixto/core/format";
import { namesIn } from "@mixto/core/formula";
import { iconButtonClass, Popover, Select, TextArea, TextField } from "@mixto/ui";
import type { WidgetFormat } from "@mixto/widgets";
import { SlidersHorizontal } from "lucide-react";
import { useTranslations } from "next-intl";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { AskData, type Wanted } from "@/components/data-requests/ask-data";
import { ReadConfirmNotice } from "@/components/datasets/estimate-notice";
import { buttonPrimary, buttonSecondary } from "@/components/forms/classes";
import { FormulaEditor } from "@/components/formula-editor/formula-editor";
import { AnswerLine } from "@/components/models/answer-bars";
import { useFailureText } from "@/components/models/reading-state";
import { type Desk, useAnswers } from "@/components/models/use-model-figures";
import { Segmented } from "@/components/workbench/segmented";
import type { FoundProfiles } from "@/lib/column-profile/profiles";
import { periodText } from "@/lib/column-profile/say";
import type { FormulaTextProblem } from "@/lib/formula-editor/assist";
import { type FormatKind, OVER_TIME } from "@/lib/model-editor/measure-form";
import { figuresSaid } from "@/lib/model-map/figure-text";
import { type Asked, formulaByDate, formulaFigures } from "@/lib/model-map/questions";
import { keyOf, type Reading } from "@/lib/model-map/readings";
import { isDate } from "@/lib/page-editor/column-use";
import { nameProblem, readDraft, triedName } from "@/lib/page-editor/measure-draft";
import { startersFor } from "@/lib/page-editor/measure-starters";
import type { DocumentObject } from "@/lib/page-editor/model";
import { followedBy } from "@/lib/page-editor/own-columns";
import {
  formulasOver,
  measureField,
  measureUsers,
  type WrittenMeasure,
} from "@/lib/page-editor/page-measures";
import { useAppFormat } from "@/lib/use-format";
import { type DataBrings, profileOf, useProfiles, usePublishedModel } from "./data-brings";
import { DataLinks } from "./data-links";
import type { Writing } from "./measure-desk";

const FORMATS: readonly FormatKind[] = ["auto", "number", "percent", "currency"];
/** There is no period to compare with: the measure is worth the same in every chart. */
const NOT_HERE = ["compared", "change"];
const pill =
  "inline-flex h-control shrink-0 items-center rounded-pill border bg-surface px-3 text-support text-surface-foreground motion-colors hover:bg-accent hover:text-accent-foreground md:h-8";

interface CardProps {
  writing: Writing;
  brings: DataBrings;
  document: DocumentObject | null;
  /** The page: it is not one of the others that use the model. */
  pageId: string;
  /** Whoever edits can also leave it in the model. */
  shares: boolean;
  /** What a chart of the page is called. */
  chartName: (id: string) => string | null;
  format: WidgetFormat;
}

export function MeasureCard(props: CardProps) {
  const { writing, brings, document, pageId, shares, chartName } = props;
  const { draft, model, words, read, ground, change, formula } = writing;
  const t = useTranslations("pages.measure");
  const reasons = useTranslations("models.problem");
  const failureText = useFailureText();
  const app = useAppFormat();
  const links = useContext(DataLinks);
  const [unnamed, setUnnamed] = useState(false);
  const name = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // With a finger the keyboard would come up over the list, which is what goes next.
    if (!window.matchMedia("(pointer: coarse)").matches)
      name.current?.focus({ preventScroll: true });
  }, []);

  const found = useProfiles(
    brings,
    "measure",
    (ground?.model.tables ?? []).map((table) =>
      ground?.datasets.find((one) => one.id === table.datasetId),
    ),
  );
  const empty = draft.text.trim() === "";
  const starters = useMemo(
    () =>
      ground === null || !empty
        ? []
        : startersFor(ground.model, words, {
            valid: (text) => readDraft(ground, { ...draft, text }, words).sound,
            profileOf: (datasetId, column) => profileOf(found, datasetId, column),
          }),
    [ground, empty, words, draft, found],
  );

  const wrongName = nameProblem(model, draft);
  const saidName = wrongName !== null && (wrongName !== "missing" || unnamed) ? wrongName : null;
  const reasonText = (reason: string): string => {
    const own = `problems.${reason}` as "problems.protected_column";
    if (t.has(own)) return t(own);
    return reasons(reasons.has(reason as "invalid") ? (reason as "invalid") : "invalid");
  };
  const problemText = ({ reason }: FormulaTextProblem) => reasonText(reason);

  const users = draft.name === null ? null : measureUsers(document, draft.name);
  const usedBy = [
    ...(users?.measures ?? []),
    ...(users?.charts ?? []).map((id) => chartName(id) ?? id),
  ];
  const { published } = usePublishedModel(brings, model.id);
  const toModel = draft.scope === "model";
  const { models } = brings;
  const known = published !== null;
  useEffect(() => {
    if (toModel && known) models.wantPages(model.id);
  }, [models, model.id, toModel, known]);
  /** The other measures of the page that it uses: they go to the model with it. */
  const used = read?.written ? namesIn(read.written.formula).measures.map((one) => one.name) : [];
  const together = Object.entries(formulasOver(document, model.id, used)).flatMap(([name, one]) =>
    name === draft.name ? [] : [one.label],
  );

  /** One of the page that already works can be proposed for everybody, as it is being seen. */
  const proposed: Wanted | null =
    draft.name === null || !read?.written || !read.sound || wrongName !== null
      ? null
      : {
          kind: "measure",
          modelId: model.id,
          model: model.name,
          name: draft.name,
          label: read.written.label,
          measures: {
            ...formulasOver(document, model.id, used),
            [draft.name]: { kind: "formula", ...read.written },
          },
          pageId,
        };

  const submit = () => {
    if (wrongName !== null) {
      setUnnamed(true);
      name.current?.focus();
      return;
    }
    writing.finish();
  };
  const primary = writing.busy
    ? t("saving")
    : draft.name === null
      ? t(toModel ? "createAll" : "create")
      : t(toModel ? "toAll" : "done");

  return (
    <section
      aria-label={draft.name === null ? t("new") : t("edit", { name: draft.label })}
      className="absolute inset-x-3 top-2 layer-sticky grid max-w-225 rounded-theme-large border bg-card text-body text-card-foreground shadow-floating max-lg:fixed max-lg:inset-x-2 max-lg:top-16 max-lg:flex max-lg:max-h-[calc(48dvh-var(--spacing)*18)] max-lg:flex-col max-lg:gap-3 max-lg:overflow-y-auto max-lg:overscroll-contain md:max-lg:top-2 md:max-lg:left-18 md:max-lg:max-h-[calc(48dvh-var(--spacing)*4)] lg:grid-cols-[minmax(0,1fr)_15.25rem]"
    >
      <form
        className="flex min-w-0 flex-col gap-3 max-lg:contents lg:p-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="flex min-w-0 flex-col gap-3 max-lg:px-3 max-lg:pt-1">
          <div>
            <input
              ref={name}
              aria-label={t("name")}
              aria-invalid={saidName !== null}
              aria-describedby={saidName === null ? undefined : "measure-name-problem"}
              placeholder={t("name")}
              value={draft.label}
              className={`h-control w-full border-b bg-transparent text-body-large font-strong outline-none placeholder:text-muted-foreground focus:border-primary ${saidName === null ? "" : "border-danger"}`}
              onChange={(event) => change({ label: event.target.value })}
            />
            {saidName === null ? null : (
              <p id="measure-name-problem" role="alert" className="pt-1 text-caption text-danger">
                {t(`nameProblems.${saidName}`)}
              </p>
            )}
          </div>
          <FormulaEditor
            label={t("formula")}
            placeholder={t("formulaHint")}
            value={draft.text}
            onChange={(text) => change({ text })}
            names={words.names.filter((one) => one.insert !== ownText(writing))}
            naming={words.read}
            check={read?.check}
            problemText={problemText}
            hiddenFunctions={NOT_HERE}
            handle={formula}
          />
        </div>
        {/* On a phone each part goes on its own: what it gives, before how it is seen, and its
            buttons always in sight. */}
        <div className="flex min-w-0 flex-col gap-3 max-lg:contents">
          {empty ? (
            // Its room is there from the start: what is under it does not move when they are known.
            ground !== null && starters.length === 0 ? null : (
              <fieldset className="flex min-h-control min-w-0 shrink-0 items-center gap-1.5 max-lg:order-3 max-lg:overflow-x-auto max-lg:px-3 md:min-h-8 lg:flex-wrap">
                <legend className="sr-only">{t("starters")}</legend>
                {starters.map(({ kind, text, examples }) => (
                  <button
                    key={kind}
                    type="button"
                    title={text}
                    className={pill}
                    onClick={() => formula.current?.start(text, examples)}
                  >
                    {t(`starter.${kind}`)}
                  </button>
                ))}
              </fieldset>
            )
          ) : (
            <Shown writing={writing} />
          )}
          {read?.problem ? (
            <p role="alert" className="text-caption text-danger max-lg:order-3 max-lg:px-3">
              {reasonText(read.problem)}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 max-lg:contents">
            <div className="shrink-0 max-lg:order-4 max-lg:px-3">
              {shares ? (
                <Segmented
                  label={t("scope")}
                  options={(["page", "model"] as const).map((value) => ({
                    value,
                    label: t(`scopes.${value}`),
                  }))}
                  value={draft.scope}
                  onChange={(scope) => change({ scope })}
                />
              ) : (
                <div className="flex items-center gap-3 text-support text-muted-foreground">
                  <p>{t("onlyHere")}</p>
                  {proposed === null || links === null ? null : (
                    <AskData
                      slug={links.slug}
                      wanted={proposed}
                      trigger={
                        <button
                          type="button"
                          className="font-emphasis text-foreground underline underline-offset-4"
                        >
                          {t("propose")}
                        </button>
                      }
                    />
                  )}
                </div>
              )}
            </div>
            <div className="ml-auto flex items-center gap-1.5 max-lg:sticky max-lg:bottom-0 max-lg:layer-sticky max-lg:order-6 max-lg:ml-0 max-lg:justify-end max-lg:border-t max-lg:bg-card max-lg:px-3 max-lg:py-1.5">
              {draft.name === null || usedBy.length > 0 ? null : (
                <button
                  type="button"
                  className="inline-flex h-control items-center rounded-theme px-3 font-emphasis text-danger motion-colors hover:bg-accent"
                  onClick={writing.remove}
                >
                  {t("remove")}
                </button>
              )}
              <button
                type="button"
                className="inline-flex h-control items-center rounded-theme px-3 font-emphasis motion-colors hover:bg-accent hover:text-accent-foreground"
                onClick={writing.discard}
              >
                {t("cancel")}
              </button>
              <button
                type="submit"
                disabled={read?.sound !== true || writing.busy}
                className={buttonPrimary}
              >
                {primary}
              </button>
            </div>
          </div>
          {toModel || usedBy.length > 0 || writing.failed !== null ? (
            <div className="text-caption text-muted-foreground max-lg:order-5 max-lg:px-3">
              {writing.failed === null ? null : (
                <p role="alert" className="text-danger">
                  {failureText(writing.failed)}
                </p>
              )}
              {toModel ? (
                <p>
                  {[
                    t("publishes", { model: model.name }),
                    ...(published?.pages === undefined
                      ? []
                      : [
                          t("pages", {
                            pages: published.pages.filter((one) => one.id !== pageId).length,
                          }),
                        ]),
                    ...(together.length === 0
                      ? []
                      : [
                          t("together", {
                            count: together.length,
                            names: app.list(together),
                          }),
                        ]),
                  ].join(" ")}
                </p>
              ) : null}
              {usedBy.length === 0 ? null : (
                <p className="truncate">{t("usedBy", { names: app.list(usedBy) })}</p>
              )}
            </div>
          ) : null}
        </div>
      </form>
      <div
        aria-live="polite"
        className="min-w-0 border-l p-4 max-lg:order-2 max-lg:border-l-0 max-lg:px-3 max-lg:py-0 max-lg:empty:hidden"
      >
        <Result {...props} found={found} />
      </div>
    </section>
  );
}

/** How the formula being changed would name itself: it cannot. */
const ownText = ({ draft, words }: Writing) =>
  draft.name === null ? null : (words.measure(draft.name)?.insert ?? null);

/** How it is seen: what kind of figure it is and, of tables that keep pictures, which date counts. */
function Shown({ writing: { draft, read, change } }: Pick<CardProps, "writing">) {
  const t = useTranslations("pages.measure");
  const settings = useTranslations("models.measures");
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 max-lg:order-3 max-lg:px-3">
      <span className="flex min-w-0 items-center gap-x-2 max-md:gap-x-1">
        <span aria-hidden className="text-caption text-muted-foreground max-md:hidden">
          {t("format")}
        </span>
        <Segmented
          label={t("format")}
          options={FORMATS.map((value) => ({ value, label: t(`formats.${value}`) }))}
          value={draft.format}
          onChange={(format) => change({ format })}
        />
        <Popover
          label={t("more")}
          trigger={
            <button
              type="button"
              aria-label={t("more")}
              title={t("more")}
              className={iconButtonClass("ghost", "small")}
            >
              <SlidersHorizontal aria-hidden className="size-4" />
            </button>
          }
        >
          <div className="flex w-64 flex-col gap-3">
            {draft.format === "auto" ? null : (
              <Select
                label={settings("decimals")}
                value={draft.decimals === null ? "" : String(draft.decimals)}
                onChange={({ target: { value } }) =>
                  change({ decimals: value === "" ? null : Number(value) })
                }
              >
                <option value="">{settings("decimalsAuto")}</option>
                {Array.from({ length: DATASET_COLUMN_MAX_DECIMALS + 1 }, (_, at) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: how many decimals is what it is
                  <option key={at} value={at}>
                    {at}
                  </option>
                ))}
              </Select>
            )}
            {draft.format !== "number" ? null : (
              <TextField
                label={settings("unit")}
                value={draft.unit}
                maxLength={DATA_MODEL_UNIT_MAX_LENGTH}
                onChange={(event) => change({ unit: event.target.value })}
              />
            )}
            <TextArea
              label={settings("description")}
              rows={2}
              value={draft.description}
              maxLength={1000}
              onChange={(event) => change({ description: event.target.value })}
            />
          </div>
        </Popover>
      </span>
      {read?.overDates !== true ? null : (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span aria-hidden className="text-caption text-muted-foreground">
            {t("overDates")}
          </span>
          <Segmented
            label={t("overDates")}
            options={OVER_TIME.map((value) => ({ value, label: t(`dates.${value}`) }))}
            value={draft.overTime}
            onChange={(overTime) => change({ overTime })}
          />
        </span>
      )}
    </div>
  );
}

/** How many dates are drawn: of each month, or of each day of what does not reach three months. */
const POINTS = { month: 24, day: 31 } as const;
const FEW = 3;

interface Plan {
  readonly name: string;
  readonly total: Asked;
  readonly month: Asked | null;
  readonly day: Asked | null;
}

/** What it gives with the data there is today, and how it goes over time. */
function Result({
  writing,
  brings,
  document,
  format,
  found,
}: CardProps & { found: FoundProfiles }) {
  const t = useTranslations("pages.measure");
  const { draft, model, read, ground } = writing;
  const { published, desk } = usePublishedModel(brings, model.id);
  const { locale } = brings.environment;
  /** The first day of a month stands for all of it. */
  const sayMonth = useMemo(() => {
    const write = periodWriter(locale, { month: "short", year: "numeric" });
    return (key: string) => write(key, key);
  }, [locale]);
  const whole = published?.document ?? null;
  const name = ground === null ? "" : triedName(ground, draft);
  // What it is called changes nothing of what it gives.
  const { label: _label, description: _description, ...bare } = read?.written ?? { label: "" };
  const written = read?.sound === true ? JSON.stringify({ label: name, ...bare }) : null;
  const plan = useMemo((): Plan | null => {
    if (written === null || whole === null) return null;
    const measure = JSON.parse(written) as WrittenMeasure;
    const used = namesIn(measure.formula).measures.map((one) => one.name);
    const formulas = {
      ...formulasOver(document, model.id, used),
      [name]: { kind: "formula" as const, ...measure },
    };
    const total = formulaFigures(whole, formulas).find((one) =>
      one.question.measures.includes(name),
    );
    if (total === undefined) return null;
    const followed = followedBy(model, measureField(model, name, measure));
    const by = (level: keyof typeof POINTS) =>
      followed?.levels.includes(level)
        ? formulaByDate(total, { ...followed, level }, POINTS[level])
        : null;
    return { name, total, month: by("month"), day: by("day") };
  }, [written, whole, document, model, name]);

  const known = (asked: Asked | null | undefined): Reading | undefined =>
    asked ? desk.found.get(keyOf(asked)) : undefined;
  const month = known(plan?.month);
  const few = month?.kind === "ready" && month.answer.rows.length < FEW;
  const asked = useMemo(
    () =>
      plan === null
        ? []
        : [plan.total, plan.month, few ? plan.day : null].filter((one) => one !== null),
    [plan, few],
  );
  useAnswers(desk, "measure", asked);
  const total = known(plan?.total);
  const line = few ? known(plan?.day) : month;

  const figure =
    plan === null || total?.kind !== "ready"
      ? null
      : (figuresSaid(brings.environment, [plan.total], [total]).measures.get(plan.name) ?? null);
  const drawn =
    plan !== null && line?.kind === "ready" && line.answer.rows.length > 1
      ? { answer: line.answer, name: plan.name, byMonth: !few }
      : null;
  const settled = total?.kind === "ready" && line?.kind !== "loading";
  const now = { figure, drawn };
  // While it is written, what it gave a moment ago stays, set back.
  const [kept, setKept] = useState(now);
  const said = settled ? JSON.stringify([figure, plan?.name, drawn === null]) : null;
  const [last, setLast] = useState<string | null>(null);
  if (settled && (said !== last || kept.drawn?.answer !== drawn?.answer)) {
    setLast(said);
    setKept(now);
  }

  if (draft.text.trim() === "") {
    return <p className="text-support text-muted-foreground max-lg:hidden">{t("result")}</p>;
  }
  if (plan !== null && total !== undefined && total.kind !== "ready" && total.kind !== "loading") {
    return <Unanswered desk={desk} asked={plan.total} reading={total} />;
  }
  if (!settled && last === null) {
    return (
      <p role="status" className="text-support text-muted-foreground">
        {plan === null ? t("result") : t("reading")}
      </p>
    );
  }
  const shown = settled ? now : kept;
  const period = coveredPeriod(writing, found, brings);
  return (
    <div
      className={`flex h-full min-w-0 flex-col gap-1 max-lg:flex-row-reverse max-lg:items-baseline max-lg:justify-between ${settled ? "" : "opacity-50"}`}
    >
      {period === null && shown.drawn === null ? null : (
        <p className="numeric min-h-5 text-support text-muted-foreground">{period}</p>
      )}
      <p className="numeric text-heading font-strong break-words">{shown.figure ?? t("none")}</p>
      {shown.drawn === null ? null : (
        <div className="min-h-20 flex-1 max-lg:hidden">
          <AnswerLine
            answer={shown.drawn.answer}
            measure={shown.drawn.name}
            title={draft.label.trim() === "" ? t("unnamed") : draft.label}
            sayDate={shown.drawn.byMonth ? sayMonth : null}
            format={format}
          />
        </div>
      )}
    </div>
  );
}

/** From when to when goes what is added up; of pictures in time, the one that counts. */
function coveredPeriod(
  { model, read, draft }: Writing,
  found: FoundProfiles,
  { environment }: DataBrings,
): string | null {
  const written = read?.written;
  if (!written) return null;
  const { tables = [] } = measureField(model, "", written);
  const ranges = (model.tables ?? []).flatMap((table) => {
    if (!tables.includes(table.name)) return [];
    const date = table.date ?? table.columns?.find((one) => isDate(one))?.name ?? null;
    const range = profileOf(found, table.datasetId, date)?.range;
    return range === undefined ? [] : [range];
  });
  const from = ranges.map((one) => String(one.from)).sort()[0];
  const to = ranges
    .map((one) => String(one.to))
    .sort()
    .at(-1);
  if (from === undefined || to === undefined) return null;
  if (read.overDates && draft.overTime !== "average") {
    const only = draft.overTime === "last" ? to : from;
    return periodText(only, only, environment);
  }
  return periodText(from, to, environment);
}

/** Why there is no figure yet, and what can be done about it. */
function Unanswered({
  desk: { readings },
  asked,
  reading,
}: {
  desk: Desk;
  asked: Asked;
  reading: Exclude<Reading, { kind: "ready" | "loading" }>;
}) {
  const t = useTranslations("pages.data.brings");
  const failureText = useFailureText();
  if (reading.kind === "confirm") {
    return (
      <ReadConfirmNotice
        ask={reading.ask}
        onCancel={() => readings.forget(asked)}
        onConfirm={() => readings.readNow(asked, { bytesRead: reading.ask.estimatedBytesRead })}
      />
    );
  }
  const costs = reading.kind === "unkept";
  return (
    <div role={costs ? "status" : "alert"} className="flex flex-col items-start gap-2 text-support">
      <p className={costs ? "text-muted-foreground" : ""}>
        {costs ? t("unkept") : failureText(reading)}
      </p>
      <button type="button" className={buttonSecondary} onClick={() => readings.readNow(asked)}>
        {t(costs ? "read" : "retry")}
      </button>
    </div>
  );
}
