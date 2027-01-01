"use client";

/** The tables that can go in the model: touching one puts it on the map. */
import { SearchField } from "@mixto/ui";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import { sourceIcon } from "@/components/workbench/data-tree";
import { bringHref } from "@/lib/bring/client";
import type { EditorDataset } from "@/lib/page-editor/model";

const plain = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

export function BringPanel({
  slug,
  modelId,
  datasets,
  inModel,
  onBring,
}: {
  slug: string;
  modelId: string;
  datasets: readonly EditorDataset[];
  /** The ids of those that are already there: one can be put twice. */
  inModel: ReadonlySet<string>;
  onBring: (dataset: EditorDataset) => void;
}) {
  const t = useTranslations("models.map");
  const data = useTranslations("pages.data");
  const [text, setText] = useState("");
  const wanted = plain(text);
  const found = datasets.filter((one) => plain(one.name).includes(wanted));
  return (
    <div className="flex min-h-full flex-col">
      {datasets.length < 8 ? null : (
        <div className="px-3 pt-3">
          <SearchField
            label={t("bringSearch")}
            value={text}
            className="max-w-none"
            onChange={(event) => setText(event.target.value)}
          />
        </div>
      )}
      {found.length === 0 ? (
        <p className="p-4 text-muted-foreground">
          {datasets.length === 0 ? t("nothingToBring") : t("nothingFound", { text: text.trim() })}
        </p>
      ) : (
        <ul className="flex-1 p-1.5">
          {found.map((dataset) => {
            const Icon = sourceIcon(dataset.source ?? null);
            return (
              <li key={dataset.id}>
                <button
                  type="button"
                  className="flex h-control w-full min-w-0 items-center gap-2.5 rounded-theme px-2.5 text-left motion-colors hover:bg-accent hover:text-accent-foreground"
                  onClick={() => onBring(dataset)}
                >
                  <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{dataset.name}</span>
                  <span className="shrink-0 text-caption text-muted-foreground">
                    {inModel.has(dataset.id)
                      ? t("inModel")
                      : data("columns", { count: dataset.columns.length })}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="sticky bottom-0 border-t bg-background p-2">
        <Link href={bringHref(slug, undefined, modelId)} className={`w-full ${buttonSecondary}`}>
          <Plus aria-hidden className="size-4" />
          {t("newTable")}
        </Link>
      </div>
    </div>
  );
}
