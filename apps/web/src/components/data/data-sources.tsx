"use client";

/** Where the data comes from (ADR 0389): choosing one leaves only what comes from it. */
import { iconButtonClass } from "@mixto/ui";
import { Boxes, CircleAlert, Folder, Plus } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { sourceIcon } from "@/components/workbench/data-tree";
import type { Narrowed } from "@/lib/data-place/address";
import type { PlaceSource } from "@/lib/data-place/place";
import type { Age } from "@/lib/data-place/state";
import { workspaceHref } from "@/lib/nav";

export const sourceGlyph = (source: PlaceSource) =>
  source.test?.ok === false
    ? CircleAlert
    : sourceIcon({ name: source.name, connector: source.kind, family: source.family });

/** One of the list; where there is no room beside, they go one after the other in a line. */
function Choice({
  icon: Icon,
  name,
  about,
  bad = false,
  chosen,
  onChoose,
}: {
  icon: typeof Boxes;
  name: string;
  about: ReactNode;
  bad?: boolean;
  chosen: boolean;
  onChoose: () => void;
}) {
  return (
    <li className="shrink-0">
      <button
        type="button"
        aria-pressed={chosen}
        onClick={onChoose}
        className="flex h-control w-full items-center gap-2 rounded-theme px-2.5 text-body motion-colors hover:bg-accent hover:text-accent-foreground aria-pressed:bg-primary/12 max-lg:border max-lg:aria-pressed:border-primary lg:h-8"
      >
        <Icon
          aria-hidden
          className={`size-4 shrink-0 ${bad ? "text-danger" : chosen ? "text-primary" : "text-muted-foreground"}`}
        />
        <span className="min-w-0 truncate max-lg:max-w-48 lg:flex-1 lg:text-left">{name}</span>
        <span
          className={`shrink-0 text-caption max-lg:hidden ${bad ? "text-danger" : "text-muted-foreground"}`}
        >
          {about}
        </span>
      </button>
    </li>
  );
}

export function DataSources({
  slug,
  sources,
  folders,
  narrowed,
  onNarrow,
  canConnect,
  ago,
}: {
  slug: string;
  sources: readonly { readonly source: PlaceSource; readonly age: Age }[];
  folders: readonly { readonly name: string; readonly tables: number }[];
  narrowed: Narrowed;
  onNarrow: (next: Narrowed) => void;
  canConnect: boolean;
  ago: (at: string) => string;
}) {
  const t = useTranslations("data");
  const said = (age: Age): string => {
    if (age.kind === "read") return ago(age.at);
    return t(age.kind === "live" ? "live" : age.kind === "unread" ? "unread" : "noTablesYet");
  };
  return (
    <nav
      aria-label={t("sources")}
      className="flex min-w-0 flex-col lg:col-start-1 lg:row-span-2 lg:row-start-2 lg:min-h-0 lg:overflow-y-auto lg:border-r lg:p-2"
    >
      <div className="flex h-11 items-center justify-between pr-1 pl-2.5 max-lg:hidden">
        <h2 className="text-body font-strong">{t("sources")}</h2>
        {canConnect ? (
          <Link
            href={workspaceHref(slug, "/connections/new")}
            aria-label={t("connect")}
            title={t("connect")}
            className={iconButtonClass("ghost")}
          >
            <Plus aria-hidden className="size-4" />
          </Link>
        ) : null}
      </div>
      <ul className="flex gap-1.5 max-lg:overflow-x-auto max-lg:px-3 max-lg:py-2 max-lg:[scrollbar-width:none] lg:flex-col lg:gap-0.5">
        <Choice
          icon={Boxes}
          name={t("allSources")}
          about={null}
          chosen={narrowed === null}
          onChoose={() => onNarrow(null)}
        />
        {sources.map(({ source, age }) => (
          <Choice
            key={source.id}
            icon={sourceGlyph(source)}
            name={source.name}
            bad={source.test?.ok === false}
            about={source.test?.ok === false ? t("down") : said(age)}
            chosen={narrowed?.kind === "source" && narrowed.id === source.id}
            onChoose={() => onNarrow({ kind: "source", id: source.id })}
          />
        ))}
        {folders.length === 0 ? null : (
          <>
            <li className="flex items-end px-2.5 pt-4 pb-1 max-lg:hidden">
              <h2 className="text-body font-strong">{t("folders")}</h2>
            </li>
            {folders.map(({ name, tables }) => (
              <Choice
                key={name}
                icon={Folder}
                name={name}
                about={<span className="numeric">{tables}</span>}
                chosen={narrowed?.kind === "folder" && narrowed.name === name}
                onChoose={() => onNarrow({ kind: "folder", name })}
              />
            ))}
          </>
        )}
      </ul>
    </nav>
  );
}
