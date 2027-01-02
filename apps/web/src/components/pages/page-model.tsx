"use client";

/** The page seen from its data (ADR 0371): the map, and over it what is chosen of it. */
import { ArrowLeft, Pencil } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, type Ref, useContext, useEffect } from "react";
import type { Wanted } from "@/components/data-requests/ask-data";
import { buttonSecondary } from "@/components/forms/classes";
import { joinTitles, ModelMapView } from "@/components/models/model-map";
import { ReadConfirm } from "@/components/models/reading-state";
import type { ModelFigures } from "@/components/models/use-model-figures";
import { InFoot } from "@/components/workbench/foot";
import { StripSaid } from "@/components/workbench/strip";
import { litBy, type MapChoice, type MapEnd, measureKey } from "@/lib/model-map/graph";
import type { ModelPage } from "@/lib/model-map/pages";
import type { PublishedModel } from "@/lib/model-map/published";
import { workspaceHref } from "@/lib/nav";
import type { EditorDataset } from "@/lib/page-editor/model";
import { useAppFormat } from "@/lib/use-format";
import { useBeside } from "./column-brings";
import { type DataBrings, type PublishedFigures, profileOf, useProfiles } from "./data-brings";
import type { DataDesk } from "./data-desk";
import { ChangeLink, DataLinks, type DataPlace } from "./data-links";
import { useCalculation } from "./datum-card";
import type { PageMap } from "./page-map";
import { typeIcon } from "./type-look";

const NOBODY: ReadonlySet<string> = new Set();

export function PageModelView({
  area,
  desk,
  brings,
  figures,
  page,
  published,
  pageId,
  choice,
  writing,
  onChoose,
}: {
  area: Ref<HTMLDivElement>;
  desk: DataDesk;
  brings: DataBrings;
  figures: PublishedFigures;
  /** `null`: the model is not known yet, or could not be read. */
  page: PageMap | null;
  /** The model, as it is published; `null` with the tables on their own. */
  published: PublishedModel | null;
  pageId: string;
  choice: MapChoice | null;
  /** A measure is already being written. */
  writing: boolean;
  onChoose: (choice: MapChoice) => void;
}) {
  const t = useTranslations("pages.origin");
  const format = useAppFormat();
  const { space } = desk;
  const modelId = space.kind === "model" ? space.model.id : null;
  const { models } = brings;
  // Also when it is renewed: another page may use it now.
  useEffect(() => {
    if (modelId !== null && published !== null) models.wantPages(modelId);
  }, [models, modelId, published]);
  const failed = published?.document === null;
  const tables = page === null ? [] : [...page.map.facts, ...page.map.lookups];
  const found = useProfiles(
    brings,
    "map",
    tables.map((one) => one.dataset ?? undefined),
  );
  if (page === null) {
    return (
      <div className="flex flex-col items-start gap-3 p-6 text-muted-foreground">
        <p role="status">{t(failed ? "failed" : "reading")}</p>
        {failed ? (
          <button type="button" className={buttonSecondary} onClick={models.renew}>
            {t("retry")}
          </button>
        ) : null}
      </div>
    );
  }
  if (tables.length === 0) {
    return <p className="p-6 text-muted-foreground">{t("nothing")}</p>;
  }
  const others = (published?.pages ?? []).filter((one) => one.id !== pageId);
  const seen: ModelFigures = {
    measures: figures.measures,
    failed: figures.failed,
    reading: figures.reading,
    waiting: figures.waiting,
    problems: null,
    tables: new Map(
      tables.flatMap(({ name, dataset }) => {
        const profile = dataset === null ? null : found.get(dataset.id)?.profile;
        return profile
          ? [
              [
                name,
                {
                  text: format.number(profile.rows),
                  rows: profile.rows,
                  readAt: profile.readAt,
                },
              ] as const,
            ]
          : [];
      }),
    ),
  };
  return (
    // What comes into sight stays between the strip over it and the list that comes up from below.
    <div
      ref={area}
      className="flex min-w-0 flex-col max-lg:[&_[aria-pressed]]:scroll-mt-31 max-lg:[&_[aria-pressed]]:scroll-mb-[54dvh] lg:h-full"
    >
      {figures.desk === null ? null : (
        <InFoot>
          <ReadConfirm desk={figures.desk} waiting={figures.waiting} />
        </InFoot>
      )}
      <div className="min-w-0 lg:min-h-0 lg:flex-1 lg:overflow-auto">
        <ModelMapView
          map={page.map}
          choice={choice}
          broken={NOBODY}
          figures={seen}
          verified={NOBODY}
          now={new Date()}
          onChoose={onChoose}
          onAddMeasure={
            space.kind === "model" && !writing ? () => desk.measure(space.model, null) : null
          }
          onOffers={null}
          readers={{
            title: t("thisPage"),
            none: t("noCharts"),
            icon: (at) => typeIcon(page.charts[at]?.type ?? { category: "basic" }),
            more: <Others pages={others} page={page} choice={choice} />,
          }}
        />
      </div>
    </div>
  );
}

/** The other pages that ask for what is lit or, with nothing measured lit, for anything of the model. */
function Others({
  pages,
  page: { map },
  choice,
}: {
  pages: readonly ModelPage[];
  page: PageMap;
  choice: MapChoice | null;
}) {
  const t = useTranslations("pages.origin");
  const links = useContext(DataLinks);
  const lit = litBy(map, choice);
  const measures = map.measures.filter((one) => lit.has(measureKey(one.name)));
  const using =
    measures.length === 0
      ? pages
      : pages.filter((one) => measures.some(({ name }) => one.measures.includes(name)));
  const named = using.filter((one) => one.id !== "");
  if (named.length === 0) return null;
  return (
    <section aria-label={t("alsoIn")} className="flex flex-col gap-1 lg:-mt-4">
      <h3 className="text-caption font-emphasis text-muted-foreground">{t("alsoIn")}</h3>
      <ul>
        {named.map(({ id, name }) => (
          <li key={id} className="flex">
            <a
              href={workspaceHref(links?.slug ?? "", `/pages/${id}`)}
              target="_blank"
              rel="noreferrer"
              className="flex h-control min-w-0 items-center text-support text-muted-foreground hover:text-foreground hover:underline md:h-7"
            >
              <span className="truncate">{name}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What is chosen of the map: what it is, how it comes out, what it gives and where it is changed. */
export function PageModelStrip({
  desk,
  brings,
  figures,
  page,
  choice,
  chart,
  own,
  onBack,
}: {
  desk: DataDesk;
  brings: DataBrings;
  figures: PublishedFigures;
  page: PageMap | null;
  choice: MapChoice | null;
  /** The chosen chart of the page: the way back leads to it. */
  chart: string | null;
  /** What is chosen of the map is that chart: its name is already said. */
  own: boolean;
  onBack: () => void;
}) {
  const t = useTranslations("pages.origin");
  const asks = useTranslations("dataRequests");
  const links = useContext(DataLinks);
  /** They look at the model and do not change it: the line says so, and how it is asked for. */
  const looks = links?.canUse === true && !links.canQuery;
  const chosen = useChosen({ desk, brings, figures, page, choice });
  const model = desk.space.kind === "model" ? desk.space.model : null;
  const back = chart === null || own ? t("backToPage") : t("back", { name: chart });
  const edit = (
    <>
      <Pencil aria-hidden className="size-4" />
      <span aria-hidden className="max-lg:hidden">
        {t("edit")}
      </span>
    </>
  );
  return (
    <section
      aria-label={t("label")}
      className="sticky top-(--mx-sticky-top) layer-sticky flex h-14 min-w-0 md:h-10 items-center gap-3 border-b bg-background px-3 text-body"
    >
      {chart === null ? null : (
        <button
          type="button"
          title={back}
          className="inline-flex h-control max-w-72 min-w-0 shrink-0 items-center gap-2 rounded-theme border bg-surface px-3 text-support font-emphasis text-surface-foreground motion-colors hover:bg-accent hover:text-accent-foreground max-lg:w-control max-lg:justify-center max-lg:px-0"
          onClick={onBack}
        >
          <ArrowLeft aria-hidden className="size-4 shrink-0" />
          <span className="truncate max-lg:sr-only">{back}</span>
        </button>
      )}
      {chosen === null ? (
        <>
          <StripSaid>{looks && model !== null ? asks("canUse.model") : t("hint")}</StripSaid>
          {looks && model !== null ? (
            <ChangeLink
              to={{ kind: "model", id: model.id, place: null }}
              wanted={{ kind: "change", about: { kind: "model", id: model.id }, name: model.name }}
              className={ASK}
            >
              {null}
            </ChangeLink>
          ) : null}
        </>
      ) : (
        <>
          <p className="flex min-w-0 flex-1 items-baseline gap-3">
            <b className="max-w-full shrink-0 truncate font-strong">{chosen.name}</b>
            <span className="min-w-0 truncate text-support text-muted-foreground max-md:hidden">
              {chosen.detail}
            </span>
          </p>
          {chosen.figure === null ? null : (
            <span className="numeric max-w-1/2 shrink-0 truncate font-strong">{chosen.figure}</span>
          )}
          {chosen.to === null ? null : "place" in chosen.to ? (
            <ChangeLink
              to={chosen.to.place}
              wanted={chosen.to.wanted}
              name={chosen.to.label}
              className={looks ? ASK : EDIT}
            >
              {edit}
            </ChangeLink>
          ) : (
            <button
              type="button"
              aria-label={chosen.to.label}
              className={EDIT}
              onClick={chosen.to.open}
            >
              {edit}
            </button>
          )}
        </>
      )}
    </section>
  );
}

interface Chosen {
  readonly name: string;
  readonly detail: ReactNode;
  readonly figure: string | null;
  /** Where it is changed: in its own screen or, one of the page, here. */
  readonly to:
    | { readonly place: DataPlace; readonly label: string; readonly wanted: Wanted }
    | { readonly open: () => void; readonly label: string }
    | null;
}

const ASK = `shrink-0 ${buttonSecondary}`;
const EDIT =
  "inline-flex h-control shrink-0 items-center gap-2 rounded-theme border bg-surface px-3 text-support font-emphasis text-surface-foreground motion-colors hover:bg-accent hover:text-accent-foreground max-lg:w-control max-lg:justify-center max-lg:px-0";

function useChosen({
  desk,
  brings,
  figures,
  page,
  choice,
}: {
  desk: DataDesk;
  brings: DataBrings;
  figures: PublishedFigures;
  page: PageMap | null;
  choice: MapChoice | null;
}): Chosen | null {
  const t = useTranslations("pages.origin");
  const data = useTranslations("pages.data");
  const words = useTranslations("models.map");
  const format = useAppFormat();
  const calculationOf = useCalculation(desk);
  const beside = useBeside(brings);
  const found = brings.profiles.found();
  if (page === null || choice === null) return null;
  const { map } = page;
  const { space } = desk;
  const model = space.kind === "model" ? space.model : null;
  const tableOf = (name: string) => [...map.facts, ...map.lookups].find((one) => one.name === name);
  const columnOf = ({ table, column }: MapEnd): EditorDataset["columns"][number] | undefined =>
    tableOf(table)?.dataset?.columns.find((one) => one.name === column);
  const label = (end: MapEnd) => {
    const own = columnOf(end);
    return own?.label ?? own?.name ?? end.column ?? "";
  };
  const ofModel = (part?: { readonly name: string; readonly label: string }): Wanted => ({
    kind: "change",
    about: {
      kind: "model",
      id: model?.id ?? "",
      ...(part === undefined ? {} : { part: part.name }),
    },
    name: model?.name ?? "",
    part: part?.label,
  });
  /** A table is changed in its model or, on its own, where it is made. */
  const placeOf = (table: string, column: string | null): Chosen["to"] => {
    const own = tableOf(table);
    const dataset = own?.dataset;
    const wanted: Wanted = dataset
      ? {
          kind: "change",
          about: { kind: "dataset", id: dataset.id, ...(column === null ? {} : { part: column }) },
          name: own?.title ?? dataset.name,
          part: column === null ? undefined : label({ table, column }),
        }
      : ofModel();
    if (model !== null) {
      const place = { kind: "table", table, column } as const;
      return { place: { kind: "model", id: model.id, place }, label: t("editInModel"), wanted };
    }
    return dataset
      ? { place: { kind: "dataset", id: dataset.id }, label: t("editTable"), wanted }
      : null;
  };
  switch (choice.kind) {
    // A set is chosen on the map of its model, which says what it is.
    case "set":
      return null;
    case "measure": {
      const field = model?.fields.find(
        (one) => one.name === choice.name && one.role === "measure" && one.own === undefined,
      );
      if (model === null || field === undefined) return null;
      return {
        name: field.label,
        detail: calculationOf(model, field.calculation),
        figure: figures.measures.get(field.name) ?? null,
        to:
          field.page === true
            ? { open: () => desk.measure(model, field.name), label: t("edit") }
            : {
                place: {
                  kind: "model",
                  id: model.id,
                  place: { kind: "measure", name: field.name },
                },
                label: t("editInModel"),
                wanted: ofModel(field),
              },
      };
    }
    case "table": {
      const table = tableOf(choice.name);
      if (table === undefined) return null;
      const rows = table.dataset === null ? undefined : found.get(table.dataset.id)?.profile?.rows;
      return {
        name: table.title,
        detail:
          table.rowOf.length === 0 ? null : words("rowOf", { names: format.list(table.rowOf) }),
        figure:
          rows === undefined ? null : data("rowCount", { written: format.number(rows), rows }),
        to: placeOf(table.name, null),
      };
    }
    case "column": {
      const table = tableOf(choice.table);
      const own = columnOf(choice);
      if (table === undefined || own === undefined) return null;
      const profile = own.hidden ? null : profileOf(found, table.dataset?.id ?? null, own.name);
      return {
        name: own.label ?? own.name,
        detail: own.hidden
          ? words("protected")
          : data("cards.from", { column: own.name, table: table.title }),
        figure: beside(profile, own, own.role === "measure"),
        to: placeOf(table.name, own.name),
      };
    }
    case "join": {
      const join = map.joins.find((one) => one.key === choice.key);
      if (join === undefined) return null;
      return {
        name: words("joined", joinTitles(map, join)),
        detail: t("by", { from: label(join.from), to: label(join.to) }),
        figure: null,
        to: placeOf(join.from.table, join.from.column),
      };
    }
    case "page": {
      const chart = map.pages[choice.at];
      if (chart === undefined) return null;
      const measures = map.measures.filter((one) => chart.measures.includes(one.name));
      const asked = [
        ...measures.map((one) => one.title),
        ...(chart.reads ?? []).map((one) =>
          one.column === null ? (tableOf(one.table)?.title ?? "") : label(one),
        ),
      ];
      const names = [...new Set(asked)].filter((one) => one !== "");
      return {
        name: chart.name,
        detail: names.length === 0 ? null : t("uses", { names: format.list(names) }),
        figure: null,
        to: null,
      };
    }
  }
}
