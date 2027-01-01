"use client";

import { DATASET_NOTE_MAX_LENGTH } from "@mixto/core";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";

/** Publishes what is in the draft, or keeps it as a version without readers seeing it yet. */
export function SaveVersionForm({
  busy,
  publishedChanged,
  onSave,
}: {
  busy: boolean;
  /**
   * What is published today is not the version the draft started from: publishing leaves it behind.
   * It happens when another person published, and also when a version was saved without publishing
   * it. It is warned before, because what is published may be another person's work.
   */
  publishedChanged: boolean;
  onSave: (input: { note: string | null; publish: boolean }) => void;
}) {
  const t = useTranslations("datasets.saveVersion");
  const [note, setNote] = useState("");
  const save = (publish: boolean) =>
    onSave({ note: note.trim() === "" ? null : note.trim(), publish });
  return (
    <form
      aria-label={t("title")}
      className="flex w-72 flex-col gap-3 text-body"
      onSubmit={(event) => {
        event.preventDefault();
        save(true);
      }}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor="version-note" className="text-caption text-muted-foreground">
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
      {publishedChanged ? (
        <p role="alert" className="text-support text-warning">
          {t("publishedChangedWarning")}
        </p>
      ) : null}
      <div className="flex flex-col gap-2">
        <button type="submit" disabled={busy} className={buttonPrimary}>
          {t("publish")}
        </button>
        <button
          type="button"
          disabled={busy}
          className={buttonSecondary}
          onClick={() => save(false)}
        >
          {t("keep")}
        </button>
      </div>
    </form>
  );
}
