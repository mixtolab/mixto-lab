"use client";

import {
  DATASET_DESCRIPTION_MAX_LENGTH,
  DATASET_FOLDER_MAX_DEPTH,
  DATASET_NAME_MAX_LENGTH,
} from "@mixto/core";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonPrimary } from "@/components/state-panel";
import type { ConnectionChoiceDto, DatasetSummaryDto } from "@/lib/dataset-api";

export interface DetailsChange {
  name: string;
  description: string | null;
  folder: string | null;
  /** Missing in a dataset that reads from others: it has no connection to change. */
  connectionId?: string;
}

/** Name, description, folder and connection of the dataset. */
export function DetailsForm({
  dataset,
  connections,
  busy,
  onSave,
}: {
  dataset: DatasetSummaryDto;
  connections: ConnectionChoiceDto[];
  busy: boolean;
  onSave: (change: DetailsChange) => void;
}) {
  const t = useTranslations("datasets.details");
  const [name, setName] = useState(dataset.name);
  const [description, setDescription] = useState(dataset.description ?? "");
  const [folder, setFolder] = useState(dataset.folder ?? "");
  const [connectionId, setConnectionId] = useState(dataset.connectionId);

  return (
    <form
      className="flex max-w-xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSave({
          name,
          description: description.trim() === "" ? null : description,
          folder: folder.trim() === "" ? null : folder,
          ...(connectionId === null ? {} : { connectionId }),
        });
      }}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor="details-name" className="text-body font-emphasis">
          {t("name")}
        </label>
        <input
          id="details-name"
          value={name}
          maxLength={DATASET_NAME_MAX_LENGTH}
          onChange={(e) => setName(e.target.value)}
          className={inputClass}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="details-description" className="text-body font-emphasis">
          {t("description")}
        </label>
        <textarea
          id="details-description"
          rows={3}
          value={description}
          maxLength={DATASET_DESCRIPTION_MAX_LENGTH}
          onChange={(e) => setDescription(e.target.value)}
          className={`${inputClass} h-auto py-2`}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="details-folder" className="text-body font-emphasis">
          {t("folder")}
        </label>
        <input
          id="details-folder"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
          aria-describedby="details-folder-hint"
          className={inputClass}
        />
        <p id="details-folder-hint" className="text-caption text-muted-foreground">
          {t("folderHint", { depth: DATASET_FOLDER_MAX_DEPTH })}
        </p>
      </div>
      {connectionId === null ? (
        <p className="text-body text-muted-foreground">{t("savedSources")}</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <label htmlFor="details-connection" className="text-body font-emphasis">
            {t("connection")}
          </label>
          <select
            id="details-connection"
            value={connectionId}
            onChange={(e) => setConnectionId(e.target.value)}
            className={inputClass}
          >
            {connections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <p className="text-caption text-muted-foreground">{t("connectionHint")}</p>
        </div>
      )}
      <div>
        <button type="submit" disabled={busy || name.trim() === ""} className={buttonPrimary}>
          {t("save")}
        </button>
      </div>
    </form>
  );
}
