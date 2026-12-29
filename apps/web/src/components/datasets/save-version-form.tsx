"use client";

import { DATASET_NOTE_MAX_LENGTH } from "@mixto/core";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";

/** Saves what is in the draft as a version, with a note and, if wanted, publishing it. */
export function SaveVersionForm({
  busy,
  publishedChanged,
  defaultPublish = false,
  onSave,
  onCancel,
}: {
  busy: boolean;
  /**
   * What is published today is not the version the draft started from: publishing leaves it behind.
   * It happens when another person published, and also when a version was saved without publishing
   * it. It is warned before, because what is published may be another person's work.
   */
  publishedChanged: boolean;
  /** Whether «Publicarla ahora» starts checked. */
  defaultPublish?: boolean;
  onSave: (input: { note: string | null; publish: boolean }) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("datasets.saveVersion");
  const [note, setNote] = useState("");
  const [publish, setPublish] = useState(defaultPublish);
  return (
    <form
      aria-label={t("title")}
      className="flex flex-col gap-3 rounded-theme border bg-surface p-4 text-surface-foreground"
      onSubmit={(event) => {
        event.preventDefault();
        onSave({ note: note.trim() === "" ? null : note.trim(), publish });
      }}
    >
      <h3 className="text-body font-strong">{t("title")}</h3>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="version-note" className="text-body font-emphasis">
          {t("note")}
        </label>
        <textarea
          id="version-note"
          rows={2}
          value={note}
          maxLength={DATASET_NOTE_MAX_LENGTH}
          onChange={(e) => setNote(e.target.value)}
          className={`${inputClass} h-auto py-2`}
        />
      </div>
      <label className="flex items-center gap-2 text-body">
        <input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} />
        {t("publish")}
      </label>
      <p className="text-caption text-muted-foreground">{t("publishHint")}</p>
      {publishedChanged && publish ? (
        <p role="alert" className="rounded-theme border border-warning px-3 py-2 text-body">
          {t("publishedChangedWarning")}
        </p>
      ) : null}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className={buttonPrimary}>
          {t("confirm")}
        </button>
        <button type="button" onClick={onCancel} className={buttonSecondary}>
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}
