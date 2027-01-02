"use client";

/** The bar of the page being edited: what it is, how it is seen and what is done with it. */
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { buttonPrimary, buttonSecondary } from "@/components/forms/classes";
import { UndoTools } from "@/components/workbench/undo-tools";
import { UnsavedMark, WorkbenchBar } from "@/components/workbench/workbench";

export function EditorBar({
  back,
  title,
  unsaved,
  saved,
  said,
  published,
  views,
  open,
  comparing,
  onCompare,
  busy,
  onUndo,
  onRedo,
  onSave,
  onPublish,
}: {
  back: string;
  title: string;
  unsaved: boolean;
  /** The number of the version that is saved, and that of the published one. */
  saved: number;
  published: number | null;
  /** What was just done, for whoever does not see the state change. */
  said: string | null;
  views: ReactNode;
  /** Where the published page is seen; `null` if there is none. */
  open: string | null;
  /** Whether what publishing would change is in sight; `null` if it would change nothing. */
  comparing: boolean | null;
  onCompare: () => void;
  busy: "save" | "publish" | "open" | null;
  /** Without it, there is nothing to undo. */
  onUndo: (() => void) | null;
  onRedo: (() => void) | null;
  onSave: (() => void) | null;
  onPublish: (() => void) | null;
}) {
  const t = useTranslations("pages.editor");
  const changes = useTranslations("pages.changes");
  return (
    <WorkbenchBar
      back={back}
      backLabel={t("back")}
      title={<h1 className="min-w-0 truncate text-body-large font-strong">{title}</h1>}
      state={
        <>
          {unsaved ? (
            <UnsavedMark>{t("unsaved")}</UnsavedMark>
          ) : (
            <span>{t("savedState", { number: saved })}</span>
          )}
          <span aria-hidden className="max-sm:hidden">
            ·
          </span>
          <span className="max-sm:sr-only">
            {published === null ? t("neverPublished") : t("publishedState", { number: published })}
          </span>
        </>
      }
      said={said}
      tools={<UndoTools onUndo={onUndo} onRedo={onRedo} />}
      views={views}
    >
      {open === null ? null : (
        <Link className={`max-sm:hidden ${buttonSecondary}`} href={open}>
          {t("open")}
        </Link>
      )}
      {comparing === null ? null : (
        <button
          type="button"
          className={buttonSecondary}
          aria-expanded={comparing}
          onClick={onCompare}
        >
          {changes("button")}
        </button>
      )}
      <button
        type="button"
        className={buttonSecondary}
        disabled={busy !== null || onSave === null}
        onClick={onSave ?? undefined}
      >
        {busy === "save" ? t("saving") : t("save")}
      </button>
      <button
        type="button"
        className={buttonPrimary}
        disabled={busy !== null || onPublish === null}
        onClick={onPublish ?? undefined}
      >
        {busy === "publish" ? t("publishing") : t("publish")}
      </button>
    </WorkbenchBar>
  );
}
