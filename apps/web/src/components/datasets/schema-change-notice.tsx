"use client";

import type { DatasetSchemaChange } from "@mixto/core";
import { useTranslations } from "next-intl";
import type { DatasetSummaryDto } from "@/lib/dataset-api";

type Change = NonNullable<DatasetSummaryDto["schemaChange"]>;

/**
 * The notice that the source delivers columns other than those the published version saved (ADR
 * 0038). It names each column that changed and, if something already consumes the dataset, what it
 * is.
 */
export function SchemaChangeNotice({
  change,
  affected,
  canEdit = true,
}: {
  change: Change;
  affected: readonly { kind: string; id: string; name: string }[];
  /** Whoever only uses the table is told who puts it right, and not how. */
  canEdit?: boolean;
}) {
  const t = useTranslations("datasets.schemaChange");
  const line = (c: DatasetSchemaChange): string => {
    switch (c.kind) {
      case "added":
        return t("added", { name: c.column, type: t(`types.${c.type}`) });
      case "removed":
        return t("removed", { name: c.column, type: t(`types.${c.type}`) });
      case "retyped":
        return t("retyped", {
          name: c.column,
          from: t(`types.${c.from}`),
          to: t(`types.${c.to}`),
        });
      case "moved":
        return t("moved", { name: c.column, from: c.from + 1, to: c.to + 1 });
    }
  };
  return (
    <section
      role="status"
      data-testid="schema-change"
      aria-label={t("title", { number: change.versionNumber })}
      className="flex flex-col gap-2 break-words rounded-theme border border-danger px-3 py-2 text-body"
    >
      <p className="font-emphasis text-danger">{t("title", { number: change.versionNumber })}</p>
      <p>{t(canEdit ? "explain" : "explainUse")}</p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {change.changes.map((c, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two changes may name the same column
          <li key={index}>{line(c)}</li>
        ))}
      </ul>
      {affected.length > 0 ? (
        <p>{t("affected", { names: affected.map((a) => a.name).join(", ") })}</p>
      ) : null}
    </section>
  );
}
