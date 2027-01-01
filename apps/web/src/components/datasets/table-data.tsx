"use client";

/** The data at the left of an open table: its columns are chosen, and the rest is gone to. */
import { iconButtonClass } from "@mixto/ui";
import { Lock, Plus, Table2 } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { AskData } from "@/components/data-requests/ask-data";
import { buttonSecondary } from "@/components/forms/classes";
import { DataTree, TreeRow } from "@/components/workbench/data-tree";
import { bringHref } from "@/lib/bring/client";
import { modelOf } from "@/lib/dataset-table/table-data";
import { type ModelPlace, modelPath } from "@/lib/model-map/address";
import { workspaceHref } from "@/lib/nav";
import {
  type DataGroup,
  type DataRow,
  datasetGroup,
  modelGroups,
} from "@/lib/page-editor/data-list";
import type { EditorDataset, EditorModel } from "@/lib/page-editor/model";

const TABLES = "tables";
const spaceKey = (model: EditorModel) => `m:${model.id}`;

const measurePlace = ({ datum }: DataRow): ModelPlace | null =>
  datum?.kind === "model" ? { kind: "measure", name: datum.field.name } : null;

export function TableData({
  slug,
  datasetId,
  datasets,
  models,
  selected,
  onSelect,
  canEdit = true,
  onClose,
}: {
  slug: string;
  /** The open one. */
  datasetId: string;
  /** With the open one as its draft says it. */
  datasets: readonly EditorDataset[];
  models: readonly EditorModel[];
  /** The name of the chosen column. */
  selected: string | null;
  onSelect: (column: string) => void;
  /** They change the data. Without it, they ask for what is missing (ADR 0393). */
  canEdit?: boolean;
  onClose: () => void;
}) {
  const t = useTranslations("pages.data");
  const asks = useTranslations("dataRequests");
  const own = modelOf(models, datasetId);
  const [space, setSpace] = useState(own === null ? TABLES : spaceKey(own));
  const model = models.find((one) => spaceKey(one) === space) ?? null;
  const spaces = [
    ...models.map((one) => ({ key: spaceKey(one), name: one.name, model: true })),
    { key: TABLES, name: t("allTables"), model: false },
  ];
  const groups = useMemo<readonly DataGroup[]>(
    () =>
      model === null
        ? datasets.map(datasetGroup)
        : modelGroups(model, new Map(datasets.map((one) => [one.id, one]))),
    [model, datasets],
  );
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const isCurrent = (group: DataGroup) => group.datasetId === datasetId;
  // The open table and the measures start open; the others, closed: they are the way to them.
  const isOpen = (key: string) => {
    const group = groups.find((one) => one.key === key);
    const starts = group?.kind === "measures" || (group !== undefined && isCurrent(group));
    return starts !== toggled.has(`${space}|${key}`);
  };
  const hrefOf = (id: string, column: string | null) =>
    workspaceHref(
      slug,
      `/datasets/${id}${column === null ? "" : `?column=${encodeURIComponent(column)}`}`,
    );
  return (
    <DataTree
      spaces={spaces}
      space={
        spaces.find((one) => one.key === space) ?? {
          key: TABLES,
          name: t("allTables"),
          model: false,
        }
      }
      onSpace={setSpace}
      groups={groups}
      isOpen={isOpen}
      onToggle={(key) =>
        setToggled((before) => {
          const next = new Set(before);
          if (!next.delete(`${space}|${key}`)) next.add(`${space}|${key}`);
          return next;
        })
      }
      groupLook={(group) => ({
        current: isCurrent(group),
        action:
          group.kind === "measures" ? (
            model === null || !canEdit ? null : (
              <Link
                href={workspaceHref(slug, modelPath(model.id, { kind: "new-measure" }))}
                aria-label={t("newMeasure")}
                title={t("newMeasure")}
                className={iconButtonClass("ghost", "small")}
              >
                <Plus aria-hidden className="size-4" />
              </Link>
            )
          ) : group.datasetId === null || isCurrent(group) ? null : (
            <Link
              href={hrefOf(group.datasetId, null)}
              aria-label={t("rows", { name: group.label ?? "" })}
              title={t("rows", { name: group.label ?? "" })}
              className={iconButtonClass("ghost", "small")}
            >
              <Table2 aria-hidden className="size-4 text-muted-foreground" />
            </Link>
          ),
      })}
      row={(group, row) => {
        const measure = group.kind === "measures";
        const { column } = row;
        const here = !measure && isCurrent(group) && column !== null;
        const href = here
          ? null
          : measure
            ? model === null
              ? null
              : workspaceHref(slug, modelPath(model.id, measurePlace(row)))
            : group.datasetId === null
              ? null
              : hrefOf(group.datasetId, column);
        return (
          <TreeRow
            key={row.key}
            row={row}
            measure={measure}
            pressed={here ? column === selected : undefined}
            beside={row.note === null ? row.unit : t(row.note)}
            {...(href === null ? {} : { href })}
            {...(here ? { onTouch: () => onSelect(column) } : {})}
          />
        );
      }}
      follow={selected}
      empty={<p className="text-muted-foreground">{t("unread")}</p>}
      bring={
        canEdit ? (
          <Link href={bringHref(slug)} className={`w-full ${buttonSecondary}`}>
            <Plus aria-hidden className="size-4" />
            {t("bring")}
          </Link>
        ) : (
          <AskData
            slug={slug}
            wanted={{ kind: "data" }}
            trigger={
              <button type="button" className={`w-full ${buttonSecondary}`}>
                <Lock aria-hidden className="size-4" />
                {asks("ask.data")}
              </button>
            }
          />
        )
      }
      onClose={onClose}
    />
  );
}
