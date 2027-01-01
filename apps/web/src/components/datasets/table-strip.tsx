"use client";

/**
 * Over the rows, one line (ADR 0359): with nothing chosen, where the table comes from, how often it
 * is read and who uses it; with a column chosen, what it is called, what it is for, how it is seen
 * and who sees it.
 */
import { DATASET_COLUMN_LABEL_MAX_LENGTH, type DatasetColumn, isNumberFormat } from "@mixto/core";
import { iconButtonClass, Popover } from "@mixto/ui";
import { ChevronDown, Clock, type LucideIcon, RotateCw, Square } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { DataGlyph } from "@/components/workbench/data-glyph";
import { sourceIcon } from "@/components/workbench/data-tree";
import { Segmented } from "@/components/workbench/segmented";
import { StripLine, StripPart, stripChip } from "@/components/workbench/strip";
import { workspaceHref } from "@/lib/nav";
import type { EditorSource } from "@/lib/page-editor/model";
import { ColumnLook } from "./column-look";

export type TablePanel = "about" | "reading" | "values" | "access" | "history";
export type ColumnAccess = "normal" | "sensitive" | "hidden";
export interface TableUsage {
  readonly kind: string;
  readonly id: string;
  readonly name: string;
}

/** Stops the reading that is on its way, whatever the line is about. */
function StopReading({ cancelling, onCancel }: { cancelling: boolean; onCancel: () => void }) {
  const t = useTranslations("datasets.table");
  return (
    <button
      type="button"
      disabled={cancelling}
      className="inline-flex h-control shrink-0 items-center gap-1.5 rounded-theme px-2.5 text-support font-emphasis hover:bg-accent hover:text-accent-foreground"
      onClick={onCancel}
    >
      <Square aria-hidden className="size-3.5" />
      {t(cancelling ? "stopping" : "stop")}
    </button>
  );
}

// ── The table ──────────────────────────────────────────────────────────────────────────

export function TableSentence({
  slug,
  source,
  reads,
  values,
  undeclared,
  usages,
  readAt,
  running,
  cancelling,
  open,
  onOpen,
  onRead,
  onCancel,
}: {
  slug: string;
  /** `null`: it is made from other tables. */
  source: EditorSource | null;
  /** How often it is read, in a few words; `null` until it is known. */
  reads: string | null;
  /** How many values are asked for to read it. */
  values: number;
  /** How many the query uses and nobody declared. */
  undeclared: number;
  /** `null`: not known yet. */
  usages: readonly TableUsage[] | null;
  /** How long ago the rows that are seen were read. */
  readAt: string | null;
  running: boolean;
  cancelling: boolean;
  open: TablePanel | null;
  onOpen: (panel: TablePanel | null) => void;
  onRead: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("datasets.table");
  const way = (panel: TablePanel, Icon: LucideIcon | null, text: ReactNode, name: string) => (
    <button
      type="button"
      aria-pressed={open === panel}
      aria-label={name}
      className={stripChip}
      onClick={() => onOpen(open === panel ? null : panel)}
    >
      {Icon === null ? null : <Icon aria-hidden className="size-4 text-muted-foreground" />}
      {text}
    </button>
  );
  const from = source?.name ?? t("otherTables");
  return (
    <>
      <StripLine>
        <StripPart name={t("from")}>
          {way(
            "about",
            sourceIcon(source),
            <span className="max-w-52 truncate">{from}</span>,
            `${t("from")} ${from}`,
          )}
        </StripPart>
        <StripPart name={t("reads")}>
          {way("reading", Clock, reads ?? "…", `${t("reads")} ${reads ?? ""}`)}
        </StripPart>
        <StripPart name={t("values")}>
          {way(
            "values",
            null,
            undeclared > 0 ? (
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className="size-1.5 rounded-pill bg-warning" />
                {t("undeclared", { count: undeclared })}
              </span>
            ) : (
              t("valueCount", { count: values })
            ),
            `${t("values")} ${undeclared > 0 ? t("undeclared", { count: undeclared }) : t("valueCount", { count: values })}`,
          )}
        </StripPart>
      </StripLine>
      <div className="flex shrink-0 items-center gap-1">
        {readAt === null || running ? null : (
          <span className="text-caption text-muted-foreground max-xl:hidden">
            {t("readAt", { when: readAt })}
          </span>
        )}
        {running ? (
          <StopReading cancelling={cancelling} onCancel={onCancel} />
        ) : (
          <button
            type="button"
            aria-label={t("readAgain")}
            title={t("readAgain")}
            className={iconButtonClass("ghost")}
            onClick={onRead}
          >
            <RotateCw aria-hidden className="size-4" />
          </button>
        )}
        <UsedBy slug={slug} usages={usages} />
      </div>
    </>
  );
}

const PLACES: Readonly<Record<string, string>> = {
  page: "/pages",
  data_model: "/models",
  dataset: "/datasets",
};

function UsedBy({ slug, usages }: { slug: string; usages: readonly TableUsage[] | null }) {
  const t = useTranslations("datasets.table");
  if (usages === null) return null;
  const pages = usages.filter((one) => one.kind === "page").length;
  const text =
    usages.length === 0
      ? t("unused")
      : pages === usages.length
        ? t("usedByPages", { count: pages })
        : t("usedBy", { count: usages.length });
  const shape =
    "inline-flex h-control items-center gap-1 rounded-theme px-2 text-support font-emphasis max-sm:hidden";
  if (usages.length === 0) {
    return <span className={`${shape} font-regular text-muted-foreground`}>{text}</span>;
  }
  return (
    <Popover
      label={text}
      align="end"
      menu
      trigger={
        <button type="button" className={`${shape} hover:bg-accent hover:text-accent-foreground`}>
          {text}
          <ChevronDown aria-hidden className="size-4 text-muted-foreground" />
        </button>
      }
    >
      <ul className="max-h-80 w-72 overflow-y-auto">
        {usages.map((one, at) => {
          const place = PLACES[one.kind];
          const inside = (
            <>
              <span className="min-w-0 flex-1 truncate">
                {one.name === "" ? t("unseenUse") : one.name}
              </span>
              <span className="shrink-0 text-caption text-muted-foreground">
                {t(`uses.${one.kind in PLACES ? (one.kind as "page") : "other"}`)}
              </span>
            </>
          );
          const row = "flex min-h-control items-center gap-3 rounded-theme px-2 text-support";
          return (
            // Two that are not seen have neither name nor id.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            <li key={at}>
              {place === undefined || one.id === "" ? (
                <span className={row}>{inside}</span>
              ) : (
                <Link
                  href={workspaceHref(slug, `${place}/${one.id}`)}
                  className={`${row} hover:bg-accent hover:text-accent-foreground`}
                >
                  {inside}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </Popover>
  );
}

// ── A column of it ─────────────────────────────────────────────────────────────────────

export function ColumnSentence({
  column,
  repeated,
  example,
  access,
  running,
  cancelling,
  onCancel,
  onAccess,
  onChange,
  onDone,
}: {
  column: DatasetColumn;
  /** Another column has the same name: what a date stands for cannot be told apart. */
  repeated: boolean;
  /** One of its values, as it is seen today. */
  example: string | null;
  /** Who sees it; `null` if whoever looks does not administer that, or it is not known yet. */
  access: ColumnAccess | null;
  running: boolean;
  cancelling: boolean;
  onCancel: () => void;
  onAccess: () => void;
  onChange: (next: DatasetColumn) => void;
  onDone: () => void;
}) {
  const t = useTranslations("datasets.table");
  const formats = useTranslations("datasets.columns.formats");
  const numeric = column.format !== null && isNumberFormat(column.format);
  const look = example ?? formats(column.format ?? "auto");
  return (
    <>
      <StripLine>
        <div className="flex shrink-0 items-center gap-2">
          <DataGlyph type={column.type} className="size-4 text-primary" />
          <input
            aria-label={t("columnName", { name: column.name })}
            value={column.label ?? ""}
            placeholder={column.name}
            maxLength={DATASET_COLUMN_LABEL_MAX_LENGTH}
            className="h-control w-48 rounded-theme border bg-surface px-2.5 text-support font-emphasis text-surface-foreground placeholder:text-surface-foreground md:h-8"
            onChange={({ target: { value } }) =>
              onChange({ ...column, label: value.trim() === "" ? null : value })
            }
          />
          {column.label === null || column.label === column.name ? null : (
            <span className="max-w-40 truncate font-mono text-caption text-muted-foreground">
              {column.name}
            </span>
          )}
        </div>
        <StripPart name={t("isFor")}>
          <Segmented
            label={t("isFor")}
            options={(["measure", "dimension"] as const).map((role) => ({
              value: role,
              label: t(`roles.${role}`),
            }))}
            value={column.role}
            onChange={(role) => onChange({ ...column, role })}
          />
        </StripPart>
        <StripPart name={t("looks")}>
          <Popover
            label={t("looks")}
            trigger={
              <button type="button" aria-label={`${t("looks")} ${look}`} className={stripChip}>
                <span className="max-w-44 truncate">{look}</span>
                {numeric && column.decimals !== null ? (
                  <span className="text-caption text-muted-foreground">
                    {t("decimals", { count: column.decimals })}
                  </span>
                ) : null}
                <ChevronDown aria-hidden className="size-4 text-muted-foreground" />
              </button>
            }
          >
            <ColumnLook column={column} repeated={repeated} onChange={onChange} />
          </Popover>
        </StripPart>
        {access === null ? null : (
          <StripPart name={t("seenBy")}>
            <button
              type="button"
              aria-label={`${t("seenBy")} ${t(`access.${access}`)}`}
              className={stripChip}
              onClick={onAccess}
            >
              {t(`access.${access}`)}
              <ChevronDown aria-hidden className="size-4 text-muted-foreground" />
            </button>
          </StripPart>
        )}
      </StripLine>
      {running ? <StopReading cancelling={cancelling} onCancel={onCancel} /> : null}
      <button
        type="button"
        className="inline-flex h-control shrink-0 items-center rounded-theme border bg-surface px-3 text-support font-emphasis text-surface-foreground motion-colors hover:bg-accent hover:text-accent-foreground"
        onClick={onDone}
      >
        {t("done")}
      </button>
    </>
  );
}
