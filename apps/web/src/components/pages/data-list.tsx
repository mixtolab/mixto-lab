"use client";

/**
 * The data, always in sight beside the page (ADR 0388): the measures of the model and each table
 * with its columns. Touching one puts it in the chosen chart or starts another; it can also be
 * dragged to its place. Whatever cannot be drawn says why.
 */
import { iconButtonClass, Popover } from "@mixto/ui";
import { Info, Link2, Plus, Table2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import { DataTree, TreeRow } from "@/components/workbench/data-tree";
import type { FoundProfiles } from "@/lib/column-profile/profiles";
import type { MapChoice } from "@/lib/model-map/graph";
import { type DataGroup, type DataRow, slotsUsing } from "@/lib/page-editor/data-list";
import { useAppFormat } from "@/lib/use-format";
import { useBeside } from "./column-brings";
import { type DataBrings, type PublishedFigures, profileOf, useProfiles } from "./data-brings";
import { type DataDesk, nameOfDatum } from "./data-desk";
import { BringLink, DataLink, NothingPublished } from "./data-links";
import { DatumCard } from "./datum-card";
import type { Writing } from "./measure-desk";
import { placeOf } from "./page-map";

export interface Tracing {
  readonly choice: MapChoice | null;
  /** Whether it is on the way of what is chosen. */
  readonly isLit: (place: MapChoice) => boolean;
  readonly onChoose: (place: MapChoice) => void;
}

/** What a row of the measures is of: those a column says it is in are the same ones. */
const MEASURES: DataGroup = {
  key: "measures",
  kind: "measures",
  label: null,
  description: null,
  datasetId: null,
  table: null,
  source: null,
  rows: [],
};

const strong = (chunks: ReactNode) => <b className="font-strong">{chunks}</b>;

export function DataList({
  desk,
  brings,
  figures,
  tracing: seen,
  writing,
  onPoint,
  onOrigin,
  onJoin,
  onClose,
}: {
  desk: DataDesk;
  brings: DataBrings;
  figures: PublishedFigures;
  /** A measure is being written: touching writes in its formula, and neither puts nor chooses. */
  writing: Writing | null;
  /** What is being seen is where it comes from: touching chooses on the map, and puts nothing. */
  tracing: Tracing | null;
  /** The piece of data that is being looked at. */
  onPoint: (place: MapChoice | null) => void;
  /** Goes to see where it comes from. */
  onOrigin: (place: MapChoice) => void;
  /** Joins a table that is on its own; `null` if whoever builds the page cannot. */
  onJoin: ((datasetId: string) => void) | null;
  onClose: () => void;
}) {
  const t = useTranslations("pages.data");
  const format = useAppFormat();
  const { waiting } = desk;
  const tracing = writing === null ? seen : null;
  const found = useProfiles(
    brings,
    "list",
    desk.groups
      .filter((group) => group.datasetId !== null && desk.isOpen(group.key))
      .map((group) => desk.datasetOf(group.datasetId ?? "")),
  );
  /** How many rows a table has; `undefined` if it is not known. */
  const rowsOf = ({ datasetId }: DataGroup): string | undefined => {
    const rows = datasetId === null ? undefined : found.get(datasetId)?.profile?.rows;
    return rows === undefined ? undefined : t("rowCount", { written: format.number(rows), rows });
  };
  const [about, setAbout] = useState<string | null>(null);
  const spaces = desk.spaces.map((one) => ({
    key: desk.keyOf(one),
    name: one.kind === "model" ? one.model.name : t("allTables"),
    model: one.kind === "model",
  }));
  const at = desk.keyOf(desk.space);
  return (
    <DataTree
      spaces={spaces}
      space={
        spaces.find((one) => one.key === at) ?? { key: at, name: t("allTables"), model: false }
      }
      onSpace={(key) => {
        const next = desk.spaces.find((one) => desk.keyOf(one) === key);
        if (next !== undefined) desk.setSpace(next);
      }}
      groups={desk.groups}
      isOpen={desk.isOpen}
      onToggle={(group) => desk.toggle(group)}
      groupLook={(group) => ({
        dim:
          writing === null &&
          waiting !== null &&
          !group.rows.some((row) => row.datum !== null && desk.takes(waiting.slot, row.datum)),
        current: group.datasetId !== null && group.datasetId === desk.arrived,
        action: (
          <GroupAction desk={desk} group={group} writing={writing !== null} onJoin={onJoin} />
        ),
        note: rowsOf(group),
      })}
      row={(group, row) => (
        <Row
          key={row.key}
          desk={desk}
          brings={brings}
          found={found}
          figures={figures}
          group={group}
          row={row}
          open={about === row.key}
          onAbout={(show) => setAbout(show ? row.key : null)}
          tracing={tracing}
          writing={writing}
          onPoint={onPoint}
          onOrigin={onOrigin}
        />
      )}
      where={
        writing !== null ? (
          <Written desk={desk} writing={writing} />
        ) : tracing === null ? (
          <Where desk={desk} />
        ) : null
      }
      search={waiting === null ? null : `${waiting.slot}:${waiting.index}`}
      follow={
        tracing === null
          ? `${desk.chart?.id ?? ""} ${desk.arrived ?? ""}`
          : JSON.stringify(tracing.choice)
      }
      empty={<NothingPublished />}
      bring={<BringLink className={`w-full ${buttonSecondary}`}>{t("bring")}</BringLink>}
      said={desk.said}
      onClose={onClose}
    />
  );
}

/** What is touched goes in the formula, if it is of its model. */
function Written({ desk: { space }, writing: { model } }: { desk: DataDesk; writing: Writing }) {
  const t = useTranslations("pages.measure");
  const here = space.kind === "model" && space.model.id === model.id;
  return (
    <p
      className={`flex h-8 items-center md:h-7 rounded-theme px-2.5 text-caption ${here ? "bg-primary/10 text-primary" : "border text-muted-foreground"}`}
    >
      <span className="truncate">{here ? t("touch") : t("other", { model: model.name })}</span>
    </p>
  );
}

/** Where what is touched goes. It is always there, so that nothing in the list moves. */
function Where({ desk }: { desk: DataDesk }) {
  const t = useTranslations("pages.data");
  const { chart, waiting, here } = desk;
  const button = "shrink-0 font-emphasis underline-offset-4 hover:underline";
  if (chart === null) {
    return (
      <p className="flex h-8 items-center md:h-7 px-2 text-caption text-muted-foreground">
        <span className="truncate">{t.rich("addedToNew", { b: strong })}</span>
      </p>
    );
  }
  return (
    <p
      className={`flex h-8 items-center md:h-7 justify-between gap-3 rounded-theme px-2.5 text-caption ${here || waiting ? "bg-primary/10 text-primary" : "border text-muted-foreground"}`}
    >
      <span className="min-w-0 truncate">
        {waiting !== null
          ? t.rich("choosing", { b: strong, slot: desk.slotLabel(waiting.slot) })
          : t.rich(here ? "addedTo" : "elsewhere", { b: strong, name: chart.name })}
      </span>
      {waiting !== null ? (
        <button type="button" className={button} onClick={() => desk.wait(null)}>
          {t("cancel")}
        </button>
      ) : (
        <button type="button" className={button} onClick={() => desk.choose(null)}>
          {t("otherChart")}
        </button>
      )}
    </p>
  );
}

/** What a group offers: another measure, or the rows of a table. */
function GroupAction({
  desk,
  group,
  writing,
  onJoin,
}: {
  desk: DataDesk;
  group: DataGroup;
  /** One is already being written. */
  writing: boolean;
  onJoin: ((datasetId: string) => void) | null;
}) {
  const t = useTranslations("pages.data");
  const { space } = desk;
  if (group.kind === "measures") {
    return space.kind === "model" ? (
      <button
        type="button"
        aria-label={t("newMeasure")}
        title={t("newMeasure")}
        disabled={writing}
        className={iconButtonClass("ghost", "small")}
        onClick={() => desk.measure(space.model, null)}
      >
        <Plus aria-hidden className="size-4" />
      </button>
    ) : null;
  }
  const { datasetId } = group;
  const join = t("join", { name: group.label ?? "" });
  return datasetId === null ? null : (
    <>
      {/* Only of the one that is open: a long list is read without an icon more in each line. */}
      {space.kind === "model" || onJoin === null || !desk.isOpen(group.key) ? null : (
        <button
          type="button"
          aria-label={join}
          title={join}
          className={iconButtonClass("ghost", "small")}
          onClick={() => onJoin(datasetId)}
        >
          <Link2 aria-hidden className="size-4 text-muted-foreground" />
        </button>
      )}
      <DataLink
        to={{ kind: "dataset", id: datasetId }}
        name={t("rows", { name: group.label ?? "" })}
        className={iconButtonClass("ghost", "small")}
      >
        <Table2 aria-hidden className="size-4 text-muted-foreground" />
      </DataLink>
    </>
  );
}

function Row({
  desk,
  brings,
  found,
  figures,
  group,
  row,
  open,
  onAbout,
  tracing,
  writing,
  onPoint,
  onOrigin,
}: Pick<Parameters<typeof DataList>[0], "tracing" | "writing" | "onPoint" | "onOrigin"> & {
  desk: DataDesk;
  brings: DataBrings;
  /** What is known of each table. */
  found: FoundProfiles;
  figures: PublishedFigures;
  group: DataGroup;
  row: DataRow;
  /** Its explanation is open. */
  open: boolean;
  onAbout: (show: boolean) => void;
}) {
  const t = useTranslations("pages.data");
  const { waiting, dragged } = desk;
  const { datum } = row;
  const name = row.counts === true ? t("counts") : row.label;
  const slots = slotsUsing(group, row, desk.used, desk.chart?.source ?? null);
  const inUse = slots.length > 0;
  const apart = datum === null ? null : desk.apart(datum);
  const beside = useBeside(brings);
  /** What it brings: the figure of a measure, or what there is in a column. */
  const said = () => {
    if (row.counts === true) return null;
    if (row.column === null) {
      return (datum?.kind === "model" ? figures.measures.get(datum.field.name) : null) ?? row.unit;
    }
    const own = desk
      .datasetOf(group.datasetId ?? "")
      ?.columns.find((one) => one.name === row.column);
    const profile = profileOf(found, group.datasetId, row.column);
    return beside(profile, own, row.role === "measure") ?? row.unit;
  };
  const unfit = waiting !== null && (datum === null || !desk.takes(waiting.slot, datum));
  const place = placeOf(group, row);
  const about = (
    <Popover
      label={t("about", { name })}
      align="start"
      open={open}
      onOpenChange={onAbout}
      trigger={
        <button
          type="button"
          aria-label={t("about", { name })}
          className={`absolute right-0.5 flex size-6 items-center justify-center rounded-theme text-muted-foreground hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100 pointer-coarse:size-9 pointer-coarse:opacity-100 ${open ? "" : "opacity-0"}`}
        >
          <Info aria-hidden className="size-3.5" />
        </button>
      }
    >
      <DatumCard
        desk={desk}
        brings={brings}
        known={group.datasetId === null ? undefined : found.get(group.datasetId)}
        figures={figures}
        group={group}
        row={{ ...row, label: name }}
        apart={apart}
        onDone={() => onAbout(false)}
        onTouch={(measure) => {
          const own = writing?.nameOf(MEASURES, measure) ?? null;
          if (writing === null) desk.touch(measure);
          else if (own !== null) writing.formula.current?.put(own);
        }}
        onChange={
          writing === null && datum?.kind === "model" && datum.field.page === true
            ? () => {
                onAbout(false);
                desk.measure(datum.model, datum.field.name);
              }
            : null
        }
        onOrigin={
          tracing !== null || place === null
            ? null
            : () => {
                onAbout(false);
                onOrigin(place);
              }
        }
      />
    </Popover>
  );
  if (writing !== null) {
    const written = writing.nameOf(group, row);
    return (
      <TreeRow
        row={{ ...row, label: name }}
        measure={group.kind === "measures" || row.counts === true}
        pressed={written === null ? undefined : writing.names(group, row)}
        beside={row.note ? t(row.note) : said()}
        quiet={written === null || row.note !== null}
        disabled={written === null}
        onTouch={() => {
          if (written !== null) writing.formula.current?.put(written);
        }}
      >
        {about}
      </TreeRow>
    );
  }
  if (tracing !== null) {
    return (
      <TreeRow
        row={{ ...row, label: name }}
        measure={group.kind === "measures" || row.counts === true}
        pressed={place !== null && JSON.stringify(place) === JSON.stringify(tracing.choice)}
        lit={place !== null && tracing.isLit(place)}
        beside={row.note ? t(row.note) : said()}
        quiet={row.note !== null}
        disabled={place === null}
        onTouch={() => {
          if (place !== null) tracing.onChoose(place);
        }}
      >
        {about}
      </TreeRow>
    );
  }
  return (
    <TreeRow
      row={{ ...row, label: name }}
      measure={group.kind === "measures" || row.counts === true}
      onPoint={place === null ? undefined : (here) => onPoint(here ? place : null)}
      pressed={datum === null ? undefined : inUse}
      lit={datum?.kind === "model" && datum.field.name === desk.fresh}
      beside={inUse ? slots.map(desk.slotLabel).join(", ") : row.note ? t(row.note) : said()}
      quiet={datum === null || apart !== null || row.note !== null}
      disabled={unfit}
      dim={(unfit && datum !== null) || (dragged !== null && dragged === datum)}
      onTouch={() => {
        if (desk.touch(row) === "about") onAbout(true);
      }}
      {...(datum === null || apart !== null
        ? {}
        : {
            drag: {
              onStart: (event: React.DragEvent) => {
                event.dataTransfer.effectAllowed = "copy";
                event.dataTransfer.setData("text/plain", nameOfDatum(datum));
                desk.drag(datum);
              },
              onEnd: () => desk.drag(null),
            },
          })}
    >
      {about}
    </TreeRow>
  );
}
