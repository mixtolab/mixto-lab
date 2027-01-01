"use client";

/** The list beside the map: the measures with their figure and each table with its columns. */
import type { DataModel } from "@mixto/core/data-model";
import { iconButtonClass } from "@mixto/ui";
import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { DataTree, TreeRow } from "@/components/workbench/data-tree";
import type { MapChoice } from "@/lib/model-map/graph";
import { type DataGroup, modelGroups } from "@/lib/page-editor/data-list";
import type { EditorDataset, EditorModel } from "@/lib/page-editor/model";
import { titleOf } from "./shared";
import type { ModelFigures } from "./use-model-figures";

const NONE = () => {};
const measuresKey = "measures";
const tableKey = (table: string): string => `t:${table}`;

export function ModelData({
  editorModel,
  model,
  datasets,
  figures,
  choice,
  onChoose,
  onAddMeasure,
  bring,
  onClose,
}: {
  editorModel: EditorModel;
  model: DataModel;
  datasets: ReadonlyMap<string, EditorDataset>;
  figures: ModelFigures;
  choice: MapChoice | null;
  onChoose: (choice: MapChoice) => void;
  /** `null`: whoever looks does not change the model. */
  onAddMeasure: (() => void) | null;
  /** How another table gets here, at the foot of the list. */
  bring: ReactNode;
  onClose: () => void;
}) {
  const t = useTranslations("models.map");
  /** What was opened or closed by hand; the rest is as it starts. */
  const [touched, setTouched] = useState<ReadonlyMap<string, boolean>>(new Map());
  const table = choice?.kind === "column" ? choice.table : null;
  const isOpen = (key: string) =>
    (table !== null && key === tableKey(table)) || (touched.get(key) ?? key === measuresKey);
  const groups = modelGroups(editorModel, datasets);
  const space = { key: editorModel.id, name: editorModel.name, model: true };
  const chosen = (group: DataGroup, row: DataGroup["rows"][number]): boolean => {
    if (choice?.kind === "measure") return row.key === `m:${choice.name}`;
    return (
      choice?.kind === "column" && group.table === choice.table && row.column === choice.column
    );
  };
  return (
    <DataTree
      spaces={[space]}
      space={space}
      onSpace={NONE}
      groups={groups}
      isOpen={isOpen}
      onToggle={(key) => {
        const open = !isOpen(key);
        setTouched((before) => new Map(before).set(key, open));
        const group = groups.find((one) => one.key === key);
        // Opening a table is looking at it; closing the one of the chosen column goes up to it.
        if (group?.table != null && (open || table === group.table)) {
          onChoose({ kind: "table", name: group.table });
        }
      }}
      groupLook={(group) =>
        group.table === null
          ? {
              action:
                onAddMeasure === null ? null : (
                  <button
                    type="button"
                    aria-label={t("newMeasure")}
                    title={t("newMeasure")}
                    className={iconButtonClass("ghost", "small")}
                    onClick={onAddMeasure}
                  >
                    <Plus aria-hidden className="size-4" />
                  </button>
                ),
            }
          : {
              current: choice?.kind === "table" && choice.name === group.table,
              note: figures.tables.get(group.table)?.text ?? undefined,
            }
      }
      row={(group, row) => {
        const { datum, column } = row;
        const name = datum?.kind === "model" ? datum.field.name : null;
        const measure = group.table === null;
        return (
          <TreeRow
            key={row.key}
            // A measure of the list is called as the model says, also while it is being written.
            row={
              measure && name !== null
                ? { ...row, label: titleOf(name, model.measures[name]) }
                : row
            }
            measure={measure}
            pressed={chosen(group, row)}
            beside={measure && name !== null ? (figures.measures.get(name) ?? null) : null}
            onTouch={() => {
              if (measure) {
                if (name !== null) onChoose({ kind: "measure", name });
              } else if (group.table !== null && column !== null) {
                onChoose({ kind: "column", table: group.table, column });
              }
            }}
          />
        );
      }}
      follow={JSON.stringify(choice)}
      empty={<p className="px-3 py-4 text-muted-foreground">{t("noTables")}</p>}
      bring={bring}
      onClose={onClose}
    />
  );
}
