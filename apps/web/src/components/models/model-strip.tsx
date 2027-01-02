"use client";

/**
 * The line over the map (ADR 0360): what is chosen and what can be changed of it, without opening
 * anything.
 */
import { DATASET_COLUMN_LABEL_MAX_LENGTH, type DatasetColumnType } from "@mixto/core";
import { type DataModel, type DataModelRelation, dataModelOrderOf } from "@mixto/core/data-model";
import { Menu, type MenuEntry } from "@mixto/ui";
import {
  BadgeCheck,
  Boxes,
  ChevronDown,
  Link2,
  Link2Off,
  type LucideIcon,
  Pencil,
  Sigma,
  SquareArrowOutUpRight,
  SquaresIntersect,
  Table2,
} from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import { DataGlyph } from "@/components/workbench/data-glyph";
import { sourceIcon } from "@/components/workbench/data-tree";
import { StripLine, StripPart, StripSaid, stripChip } from "@/components/workbench/strip";
import { isDateColumn, isNumberColumn } from "@/lib/model-editor/document";
import type { Aggregation } from "@/lib/model-editor/measure-form";
import {
  cutsOfColumn,
  measuresOfColumn,
  usesOfCuts,
  withCut,
  withOrder,
  withoutCuts,
} from "@/lib/model-map/changes";
import type { MapJoin, MapTable, ModelMap } from "@/lib/model-map/graph";
import type { JoinableTable } from "@/lib/model-map/joinable";
import type { ModelPage } from "@/lib/model-map/pages";
import { workspaceHref } from "@/lib/nav";
import { titleOf, titlesOf } from "./shared";
import type { VerificationOf } from "./use-verification";

type Edit = (next: DataModel, about?: string | null) => void;

/** What is chosen, by its drawing and its name. */
function Chosen({
  icon: Icon,
  name,
  children = null,
}: {
  icon: LucideIcon;
  name: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 items-center gap-2">
      <Icon aria-hidden className="size-4 text-primary" />
      <span className="max-w-72 truncate font-strong">{name}</span>
      {children}
    </div>
  );
}

function Action({
  icon: Icon,
  children,
  onClick,
  disabled = false,
  title,
}: {
  icon: LucideIcon;
  children: string;
  onClick: () => void;
  disabled?: boolean;
  title?: string | undefined;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      className={`shrink-0 ${buttonSecondary}`}
      onClick={onClick}
    >
      <Icon aria-hidden className="size-4" />
      <span className="max-sm:sr-only">{children}</span>
    </button>
  );
}

/** Nothing in particular: the model itself, and what can be done here. */
export function ModelStrip({ name, hint }: { name: string; hint: string | null }) {
  const chosen = <Chosen icon={Boxes} name={name} />;
  return hint === null ? (
    <StripLine>{chosen}</StripLine>
  ) : (
    <StripSaid of={chosen}>{hint}</StripSaid>
  );
}

/** A set: who is in it. */
export function SetStrip({
  title,
  hint,
  onEdit,
}: {
  title: string;
  hint: string;
  onEdit: (() => void) | null;
}) {
  const t = useTranslations("models.map");
  const chosen = <Chosen icon={SquaresIntersect} name={title} />;
  return (
    <>
      <StripSaid of={chosen}>{hint}</StripSaid>
      {onEdit === null ? null : (
        <Action icon={Pencil} onClick={onEdit}>
          {t("edit")}
        </Action>
      )}
    </>
  );
}

// ── A measure ──────────────────────────────────────────────────────────────────────────

export function MeasureStrip({
  title,
  formula,
  figure,
  verification,
  busy,
  onVerify,
  onEdit,
}: {
  title: string;
  /** How it is calculated: as somebody wrote it, or said in words. */
  formula: { readonly text: string; readonly written: boolean };
  figure: string;
  verification: ReturnType<VerificationOf>;
  busy: boolean;
  /** `null`: whoever looks cannot vouch for it. */
  onVerify: ((verified: boolean) => void) | null;
  /** `null`: it is already being edited. */
  onEdit: (() => void) | null;
}) {
  const t = useTranslations("models.map");
  const verified = verification?.state === "verified";
  return (
    <>
      <StripLine>
        <Chosen icon={Sigma} name={title}>
          {verified ? (
            <BadgeCheck
              aria-label={
                verification.by === null
                  ? t("verified")
                  : t("verifiedBy", { name: verification.by })
              }
              className="size-4 text-primary"
            />
          ) : null}
        </Chosen>
        {formula.written ? (
          <code className="shrink-0 border-l pl-4 font-mono text-support text-muted-foreground">
            {formula.text}
          </code>
        ) : (
          <span className="shrink-0 border-l pl-4 text-muted-foreground">{formula.text}</span>
        )}
      </StripLine>
      <div className="flex shrink-0 items-center gap-1.5">
        <span className="numeric mr-1.5 font-strong max-sm:hidden">{figure}</span>
        {onVerify === null ? null : (
          <Action
            icon={BadgeCheck}
            disabled={verification === null || busy}
            title={verification === null ? t("verifyLater") : undefined}
            onClick={() => onVerify(!verified)}
          >
            {t(verified ? "unverify" : verification?.state === "review" ? "verifyAgain" : "verify")}
          </Action>
        )}
        {onEdit === null ? null : (
          <Action icon={Pencil} onClick={onEdit}>
            {t("edit")}
          </Action>
        )}
      </div>
    </>
  );
}

// ── A table ────────────────────────────────────────────────────────────────────────────

export function TableStrip({
  slug,
  table,
  model,
  onSettings,
  onJoin,
}: {
  slug: string;
  table: MapTable;
  model: DataModel;
  /** `null`: whoever looks does not change it. */
  onSettings: (() => void) | null;
  /** `null`: there is no other table to join it with. */
  onJoin: (() => void) | null;
}) {
  const t = useTranslations("models.map");
  const data = useTranslations("models.data");
  const own = model.tables[table.name];
  const labelOf = (name: string) =>
    [...table.used, ...table.unused].find((one) => one.name === name)?.label ?? name;
  const chip = (name: string, value: string) => (
    <StripPart name={name}>
      {onSettings === null ? (
        <span>{value}</span>
      ) : (
        <button
          type="button"
          aria-label={`${name} ${value}`}
          className={stripChip}
          onClick={onSettings}
        >
          <span className="max-w-44 truncate">{value}</span>
          <ChevronDown aria-hidden className="size-4 text-muted-foreground" />
        </button>
      )}
    </StripPart>
  );
  return (
    <>
      <StripLine>
        <Chosen icon={sourceIcon(table.dataset?.source ?? null)} name={table.title} />
        {chip(t("oneRowPer"), table.rowOf.length === 0 ? t("unsaid") : table.rowOf.join(", "))}
        {chip(
          t("date"),
          own?.date === undefined
            ? t("noDate")
            : `${labelOf(own.date.column)} · ${levelName(data, own.date.grain)}`,
        )}
        {chip(t("keeps"), t(own?.kind === "snapshot" ? "photos" : "things"))}
        {onJoin === null ? null : (
          <button type="button" className={stripChip} onClick={onJoin}>
            <Link2 aria-hidden className="size-3.5" />
            {t("joinWith")}
          </button>
        )}
      </StripLine>
      {table.dataset === null ? null : (
        <Link
          href={workspaceHref(slug, `/datasets/${table.dataset.id}`)}
          className={`shrink-0 ${buttonSecondary}`}
        >
          <Table2 aria-hidden className="size-4" />
          <span className="max-sm:sr-only">{t("openTable")}</span>
        </Link>
      )}
    </>
  );
}

/** A usual level in the language of the person; one of the own calendar, by its name. */
export const levelName = (
  data: ReturnType<typeof useTranslations<"models.data">>,
  level: string,
): string => (data.has(level as "day") ? data(level as "day") : level);

// ── A column ───────────────────────────────────────────────────────────────────────────

export function ColumnStrip({
  table,
  column,
  model,
  joinable,
  beside,
  onEdit,
  onMeasure,
  onJoin,
}: {
  table: { readonly name: string; readonly title: string };
  column: {
    readonly name: string;
    readonly label: string;
    readonly type: DatasetColumnType;
    readonly hidden: boolean;
  };
  model: DataModel;
  /** The columns of other tables it could be joined by. */
  joinable: readonly JoinableTable[];
  /** The columns of its table: its values can go by one of them. */
  beside: readonly {
    readonly name: string;
    readonly label: string;
    readonly type: DatasetColumnType;
    readonly hidden: boolean;
    readonly missing: boolean;
  }[];
  onEdit: Edit;
  onMeasure: (agg: Aggregation) => void;
  onJoin: (table: string, column: string) => void;
}) {
  const t = useTranslations("models.map");
  const data = useTranslations("models.data");
  const operations = useTranslations("models.measures");
  const cuts = cutsOfColumn(model, table.name, column.name);
  const [cut] = cuts;
  const own = cut === undefined ? undefined : model.dimensions[cut];
  const isDate = model.tables[table.name]?.date?.column === column.name;
  const uses = titlesOf(model, usesOfCuts(model, table.name, column.name));
  const measured = measuresOfColumn(model, table.name, column.name);
  const numeric = isNumberColumn(column);
  const operationsOf: readonly Aggregation[] = numeric
    ? ["sum", "avg", "min", "max", "count_distinct"]
    : ["count_distinct", "count"];
  const orderBy = dataModelOrderOf(model, table.name, column.name);
  const orders = beside.filter(
    ({ name, type, hidden, missing }) =>
      name !== column.name && !hidden && !missing && type !== "json" && type !== "binary",
  );
  const joins: MenuEntry[] = joinable.flatMap(({ table: other, title, columns }, at) => [
    ...(at === 0 ? [] : [{ kind: "separator" as const, id: `line ${other}` }]),
    { kind: "label" as const, id: `label ${other}`, label: title },
    ...columns.map((one) => ({
      id: `${other} ${one.name}`,
      label: one.label ?? one.name,
      onSelect: () => onJoin(other, one.name),
    })),
  ]);
  return (
    <StripLine>
      <NamedColumn table={table} column={column} />
      {column.hidden ? (
        <span className="shrink-0 text-muted-foreground">{t("protected")}</span>
      ) : (
        <>
          <StripPart name={t("isFor")}>
            <button
              type="button"
              aria-pressed={cuts.length > 0}
              // Without it, what uses it would be left pointing at nothing.
              disabled={cuts.length > 0 && uses !== ""}
              title={uses === "" ? undefined : t("cutInUse", { uses })}
              className={`${stripChip} aria-pressed:bg-primary/10 aria-pressed:text-primary`}
              onClick={() =>
                onEdit(
                  cuts.length > 0
                    ? withoutCuts(model, table.name, column.name)
                    : withCut(model, table.name, column),
                )
              }
            >
              {t("cut")}
            </button>
            <Menu
              items={operationsOf.map((agg) => ({
                id: agg,
                label: operations(agg),
                onSelect: () => onMeasure(agg),
              }))}
              trigger={
                <button
                  type="button"
                  aria-pressed={measured.length > 0}
                  className={`${stripChip} aria-pressed:bg-primary/10 aria-pressed:text-primary`}
                >
                  {t("measure")}
                  <ChevronDown aria-hidden className="size-4 opacity-70" />
                </button>
              }
            />
          </StripPart>
          {cut === undefined || own === undefined ? null : (
            <StripPart name={t("calledAs")}>
              <input
                aria-label={t("cutName", { name: column.label })}
                value={own.label ?? ""}
                placeholder={column.label}
                maxLength={DATASET_COLUMN_LABEL_MAX_LENGTH}
                className="h-control w-40 rounded-theme border bg-surface px-2.5 text-support text-surface-foreground md:h-8"
                onChange={({ target: { value } }) => {
                  const { label: _label, ...rest } = own;
                  onEdit(
                    {
                      ...model,
                      dimensions: {
                        ...model.dimensions,
                        [cut]: value === "" ? rest : { ...rest, label: value },
                      },
                    },
                    `cut ${cut}`,
                  );
                }}
              />
            </StripPart>
          )}
          {cut === undefined || isDateColumn(column) || orders.length === 0 ? null : (
            <StripPart name={t("goesBy")}>
              <Menu
                items={[
                  {
                    id: "own",
                    label: t("goesByItself"),
                    onSelect: () => onEdit(withOrder(model, table.name, column.name, null)),
                  },
                  { kind: "separator" as const, id: "line" },
                  ...orders.map(({ name, label }) => ({
                    id: `by ${name}`,
                    label,
                    onSelect: () => onEdit(withOrder(model, table.name, column.name, name)),
                  })),
                ]}
                trigger={
                  <button type="button" className={stripChip}>
                    <span className="max-w-52 truncate">
                      {orderBy === undefined
                        ? t("goesByItself")
                        : (beside.find(({ name }) => name === orderBy)?.label ?? orderBy)}
                    </span>
                    <ChevronDown aria-hidden className="size-4 opacity-70" />
                  </button>
                }
              />
            </StripPart>
          )}
          {isDateColumn(column) && isDate ? (
            <span className="shrink-0 text-caption text-muted-foreground">
              {t("isDate", { table: table.title })}
            </span>
          ) : null}
          {column.type === "datetime" && own?.date !== undefined ? (
            <StripPart name={data("dateKind")}>
              <Menu
                items={(["local", "instant"] as const).map((kind) => ({
                  id: kind,
                  label: data(kind),
                  onSelect: () =>
                    onEdit({
                      ...model,
                      dimensions: {
                        ...model.dimensions,
                        ...(cut === undefined ? {} : { [cut]: { ...own, date: kind } }),
                      },
                    }),
                }))}
                trigger={
                  <button type="button" className={stripChip}>
                    <span className="max-w-52 truncate">{data(own.date)}</span>
                    <ChevronDown aria-hidden className="size-4 opacity-70" />
                  </button>
                }
              />
            </StripPart>
          ) : null}
          {joins.length === 0 ? null : (
            <Menu
              items={joins}
              trigger={
                <button type="button" className={stripChip}>
                  <Link2 aria-hidden className="size-3.5" />
                  {t("joinWith")}
                </button>
              }
            />
          )}
        </>
      )}
    </StripLine>
  );
}

/** A column for whoever only looks: what it is, and what the model uses it for. */
export function SeenColumnStrip({
  table,
  column,
  model,
}: Pick<Parameters<typeof ColumnStrip>[0], "table" | "column" | "model">) {
  const t = useTranslations("models.map");
  const uses = [
    ...(cutsOfColumn(model, table.name, column.name).length > 0 ? [t("cut")] : []),
    ...(measuresOfColumn(model, table.name, column.name).length > 0 ? [t("measure")] : []),
  ];
  return (
    <StripLine>
      <NamedColumn table={table} column={column} />
      {column.hidden ? (
        <span className="shrink-0 text-muted-foreground">{t("protected")}</span>
      ) : uses.length === 0 ? null : (
        <StripPart name={t("isFor")}>
          <span>{uses.join(", ")}</span>
        </StripPart>
      )}
    </StripLine>
  );
}

function NamedColumn({
  table,
  column,
}: Pick<Parameters<typeof ColumnStrip>[0], "table" | "column">) {
  const t = useTranslations("models.map");
  return (
    <div className="flex shrink-0 items-center gap-2">
      <DataGlyph type={column.type} className="size-4 text-primary" />
      <span className="max-w-60 truncate font-strong">{column.label}</span>
      <span className="text-caption text-muted-foreground">
        {t("inTable", { table: table.title })}
      </span>
    </div>
  );
}

// ── A join ─────────────────────────────────────────────────────────────────────────────

export function JoinStrip({
  map,
  join,
  relation,
  onChange,
}: {
  map: ModelMap;
  join: MapJoin;
  relation: DataModelRelation;
  /** `null`: whoever looks does not change it. */
  onChange: {
    readonly cardinality: (cardinality: DataModelRelation["cardinality"]) => void;
    readonly join: () => void;
    readonly separate: () => void;
  } | null;
}) {
  const t = useTranslations("models.map");
  const data = useTranslations("models.relations");
  const tableOf = (name: string) =>
    [...map.facts, ...map.lookups].find((one) => one.name === name) ?? null;
  const matches = data(relation.cardinality === "one_to_one" ? "oneToOne" : "manyToOne");
  const side = (name: string, columns: readonly string[]) => {
    const table = tableOf(name);
    const known = [...(table?.used ?? []), ...(table?.unused ?? [])];
    return (
      <span className="flex shrink-0 items-center gap-2">
        <span className="text-caption text-muted-foreground">{table?.title ?? name}</span>
        <span className="font-emphasis">
          {columns
            .map((one) => known.find(({ name: own }) => own === one)?.label ?? one)
            .join(", ")}
        </span>
      </span>
    );
  };
  return (
    <>
      <StripLine>
        <div className="flex shrink-0 items-center gap-3">
          <Link2 aria-hidden className="size-4 text-primary" />
          {side(
            relation.from,
            relation.on.map((one) => one.from),
          )}
          <span aria-hidden>=</span>
          {side(
            relation.to,
            relation.on.map((one) => one.to),
          )}
        </div>
        {join.offered !== null ? null : (
          <StripPart name={t("matches")}>
            {onChange === null ? (
              <span>{matches}</span>
            ) : (
              <Menu
                items={(["many_to_one", "one_to_one"] as const).map((kind) => ({
                  id: kind,
                  label: data(kind === "one_to_one" ? "oneToOne" : "manyToOne"),
                  onSelect: () => onChange.cardinality(kind),
                }))}
                trigger={
                  <button type="button" className={stripChip}>
                    {matches}
                    <ChevronDown aria-hidden className="size-4 text-muted-foreground" />
                  </button>
                }
              />
            )}
          </StripPart>
        )}
      </StripLine>
      {onChange === null ? null : join.offered === null ? (
        <Action icon={Link2Off} onClick={onChange.separate}>
          {t("separate")}
        </Action>
      ) : (
        <Action icon={Link2} onClick={onChange.join}>
          {t("joinNow")}
        </Action>
      )}
    </>
  );
}

// ── A page ─────────────────────────────────────────────────────────────────────────────

export function PageStrip({
  slug,
  page,
  model,
}: {
  slug: string;
  page: ModelPage;
  model: DataModel;
}) {
  const t = useTranslations("models.map");
  return (
    <>
      <StripLine>
        <span className="shrink-0 font-strong">{page.id === "" ? t("unseenPage") : page.name}</span>
        <span className="shrink-0 text-muted-foreground">
          {t("asksFor", {
            names: page.measures.map((name) => titleOf(name, model.measures[name])).join(", "),
          })}
        </span>
      </StripLine>
      {page.id === "" ? null : (
        <Link
          href={workspaceHref(slug, `/pages/${page.id}`)}
          className={`shrink-0 ${buttonSecondary}`}
        >
          <SquareArrowOutUpRight aria-hidden className="size-4" />
          <span className="max-sm:sr-only">{t("openPage")}</span>
        </Link>
      )}
    </>
  );
}
