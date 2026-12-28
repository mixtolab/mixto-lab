"use client";

import {
  DATASET_DESCRIPTION_MAX_LENGTH,
  DATASET_FOLDER_MAX_DEPTH,
  DATASET_NAME_MAX_LENGTH,
} from "@mixto/core";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import type { ConnectionChoiceDto } from "@/lib/dataset-api";
import { createDatasetClient, datasetPageHref, errorKey } from "@/lib/dataset-client";
import { workspaceHref } from "@/lib/nav";

/** El valor del selector para leer de datasets guardados: ninguna conexión tiene ese número. */
const SAVED_SOURCES = "saved-datasets";

/** Crea un dataset, sobre una conexión o sobre otros datasets guardados, y abre su editor. */
export function NewDatasetForm({
  slug,
  connections,
}: {
  slug: string;
  connections: ConnectionChoiceDto[];
}) {
  const t = useTranslations("datasets.new");
  const errors = useTranslations("datasets.errors");
  const router = useRouter();
  const client = useMemo(() => createDatasetClient(slug), [slug]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [folder, setFolder] = useState("");
  const [connectionId, setConnectionId] = useState(connections[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ReturnType<typeof errorKey> | null>(null);

  if (connections.length === 0) {
    return <p className="text-body text-muted-foreground">{t("noConnections")}</p>;
  }

  return (
    <form
      className="flex flex-col gap-4 rounded-theme-large border bg-card p-4 text-card-foreground md:p-5"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setProblem(null);
        const response = await client.create({
          connectionId: connectionId === SAVED_SOURCES ? null : connectionId,
          name,
          description: description.trim() === "" ? null : description,
          folder: folder.trim() === "" ? null : folder,
        });
        if (response.ok) {
          router.push(datasetPageHref(slug, response.value.id));
        } else {
          setProblem(errorKey(response));
          setBusy(false);
        }
      }}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor="new-name" className="text-body font-emphasis">
          {t("name")}
        </label>
        <input
          id="new-name"
          value={name}
          required
          maxLength={DATASET_NAME_MAX_LENGTH}
          onChange={(e) => setName(e.target.value)}
          className={inputClass}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="new-description" className="text-body font-emphasis">
          {t("description")}
        </label>
        <textarea
          id="new-description"
          rows={3}
          value={description}
          maxLength={DATASET_DESCRIPTION_MAX_LENGTH}
          onChange={(e) => setDescription(e.target.value)}
          className={`${inputClass} h-auto py-2`}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="new-folder" className="text-body font-emphasis">
          {t("folder")}
        </label>
        <input
          id="new-folder"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
          aria-describedby="new-folder-hint"
          className={inputClass}
        />
        <p id="new-folder-hint" className="text-caption text-muted-foreground">
          {t("folderHint", { depth: DATASET_FOLDER_MAX_DEPTH })}
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="new-connection" className="text-body font-emphasis">
          {t("connection")}
        </label>
        <select
          id="new-connection"
          value={connectionId}
          onChange={(e) => setConnectionId(e.target.value)}
          className={inputClass}
        >
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
          <option value={SAVED_SOURCES}>{t("savedSources")}</option>
        </select>
        {connectionId === SAVED_SOURCES ? (
          <p className="text-caption text-muted-foreground">{t("savedSourcesHint")}</p>
        ) : null}
      </div>
      {problem ? (
        <p role="alert" className="text-body text-danger">
          {errors(problem)}
        </p>
      ) : null}
      <div className="flex gap-2">
        <button type="submit" disabled={busy || name.trim() === ""} className={buttonPrimary}>
          {busy ? t("creating") : t("create")}
        </button>
        <Link href={workspaceHref(slug, "/datasets")} className={buttonSecondary}>
          {t("cancel")}
        </Link>
      </div>
    </form>
  );
}
