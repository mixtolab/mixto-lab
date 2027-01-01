"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Segmented } from "@/components/workbench/segmented";
import { RunHistory } from "./run-history";
import { VersionsPanel, type VersionsPanelProps } from "./versions-panel";

/** What was changed in a table and what was read of it. */
export function HistoryPanel({
  currentUserId,
  refresh,
  ...versions
}: VersionsPanelProps & { currentUserId: string; refresh: number }) {
  const t = useTranslations("datasets.table");
  const [view, setView] = useState<"versions" | "runs">("versions");
  return (
    <div className="flex flex-col gap-4 p-4">
      <Segmented
        wide
        label={t("history")}
        options={[
          { value: "versions", label: t("changes") },
          { value: "runs", label: t("readings") },
        ]}
        value={view}
        onChange={setView}
      />
      {view === "versions" ? (
        <VersionsPanel {...versions} />
      ) : (
        <RunHistory
          client={versions.client}
          datasetId={versions.datasetId}
          currentUserId={currentUserId}
          refresh={refresh}
        />
      )}
    </div>
  );
}
