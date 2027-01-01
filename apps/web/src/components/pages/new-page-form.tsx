"use client";

import {
  PAGE_FOLDER_MAX_LENGTH,
  PAGE_SLUG_MAX_LENGTH,
  PAGE_TITLE_NAME_MAX_LENGTH,
  type PageIcon,
} from "@mixto/core";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { inputClass } from "@/components/forms/classes";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import { workspaceHref } from "@/lib/nav";
import { createPageClient, type PageApiFailure } from "@/lib/page-editor/client";
import { emptyPageDocument, isRecord, slugFromName } from "@/lib/page-editor/document";
import type { EditorDataset, EditorWidgetType } from "@/lib/page-editor/model";
import { proposedDocument } from "@/lib/page-editor/propose-page";
import { IconPicker } from "./icon-picker";
import { StartFromData, useStartFromData } from "./start-from-data";

type Field = "name" | "slug" | "folder";
type Problem = {
  field: Field | null;
  key: "slugTaken" | `${Field}Invalid` | "failed" | "sessionEnded";
};

export function NewPageForm({
  slug,
  ...sources
}: {
  slug: string;
  /** What the person can start a page from: none for whoever does not edit queries. */
  datasets: readonly EditorDataset[];
  widgets: readonly EditorWidgetType[];
  /** The regional format of the workspace: written numbers are read with it (ADR 0229). */
  formatLocale: { data: string; space: string };
}) {
  const t = useTranslations("pages.new");
  const errors = useTranslations("pages.editor");
  const router = useRouter();
  const [name, setName] = useState("");
  const [address, setAddress] = useState<string | null>(null);
  const [folder, setFolder] = useState("");
  const [icon, setIcon] = useState<PageIcon | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  // The address follows the name until the person writes it.
  const slugValue = address ?? slugFromName(name);
  const start = useStartFromData(sources);

  async function create() {
    setBusy(true);
    setProblem(null);
    const response = await createPageClient(slug).create({
      name,
      slug: slugValue,
      folder: folder.trim() === "" ? null : folder,
      icon,
      document:
        start.dataset === null
          ? emptyPageDocument(name.trim())
          : proposedDocument(
              name.trim(),
              start.dataset,
              start.accepted,
              sources.widgets,
              start.values,
            ),
    });
    if (response.ok) {
      router.push(workspaceHref(slug, `/pages/${response.value.page.id}`));
      return;
    }
    setBusy(false);
    setProblem(problemOf(response));
  }

  const text = (p: Problem) =>
    p.key === "failed" || p.key === "sessionEnded" ? errors(p.key) : t(p.key);
  const errorFor = (field: Field) =>
    problem?.field === field ? (
      <p id={`new-${field}-error`} role="alert" className="text-caption text-danger">
        {text(problem)}
      </p>
    ) : null;
  const invalid = (field: Field) =>
    problem?.field === field
      ? { "aria-invalid": true, "aria-describedby": `new-${field}-error` }
      : {};

  return (
    <form
      className="flex flex-col gap-4 rounded-theme-large border bg-card p-4 text-card-foreground"
      onSubmit={(event) => {
        event.preventDefault();
        void create();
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
          maxLength={PAGE_TITLE_NAME_MAX_LENGTH}
          onChange={(e) => setName(e.target.value)}
          className={inputClass}
          {...invalid("name")}
        />
        {errorFor("name")}
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="new-slug" className="text-body font-emphasis">
          {t("address")}
        </label>
        <input
          id="new-slug"
          value={slugValue}
          required
          maxLength={PAGE_SLUG_MAX_LENGTH}
          onChange={(e) => setAddress(e.target.value)}
          className={inputClass}
          {...invalid("slug")}
        />
        {errorFor("slug") ?? (
          <p className="text-caption text-muted-foreground">{t("addressHint")}</p>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="new-folder" className="text-body font-emphasis">
          {t("folder")}
        </label>
        <input
          id="new-folder"
          value={folder}
          maxLength={PAGE_FOLDER_MAX_LENGTH}
          onChange={(e) => setFolder(e.target.value)}
          className={inputClass}
          {...invalid("folder")}
        />
        {errorFor("folder") ?? (
          <p className="text-caption text-muted-foreground">{t("folderHint")}</p>
        )}
      </div>
      <IconPicker value={icon} onChange={setIcon} />
      <StartFromData start={start} />
      {problem !== null && problem.field === null ? (
        <p role="alert" className="text-body text-danger">
          {text(problem)}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-3">
        <Link href={workspaceHref(slug, "/pages")} className={buttonSecondary}>
          {t("cancel")}
        </Link>
        <button type="submit" disabled={busy || !start.ready} className={buttonPrimary}>
          {t(busy ? "creating" : "create")}
        </button>
      </div>
    </form>
  );
}

function problemOf(response: PageApiFailure): Problem {
  if (response.code === "unauthenticated") return { field: null, key: "sessionEnded" };
  if (response.reason === "slug_taken") return { field: "slug", key: "slugTaken" };
  const problems = Array.isArray(response.details.problems) ? response.details.problems : [];
  const first: unknown = problems[0];
  const field = isRecord(first) ? first.field : undefined;
  return field === "name" || field === "slug" || field === "folder"
    ? { field, key: `${field}Invalid` }
    : { field: null, key: "failed" };
}
