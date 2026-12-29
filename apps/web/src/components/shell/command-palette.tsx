"use client";

/**
 * The «Buscar o ir a…» search box (Ctrl K): sections, published pages and actions the role allows,
 * and a way out to search the text among datasets. It is only loaded on opening it.
 */
import { Dialog } from "@mixto/ui";
import { Plus, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { PageTile } from "@/components/page-tile";
import type { NavItem } from "@/lib/nav";
import { pageHref } from "@/lib/page-href";
import { NAV_ICONS } from "./icons";
import type { ShellPage } from "./nav-links";
import type { CreateAction } from "./shell-menus";

export interface PaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceSlug: string;
  items: NavItem[];
  pages: readonly ShellPage[];
  actions: readonly CreateAction[];
  /** The dataset list, if the person can see it. */
  datasetsHref?: string | undefined;
}

interface Entry {
  key: string;
  group: "sections" | "pages" | "actions";
  label: string;
  href: string;
  icon: ReactNode;
}

/** The groups come out in this order. */
const GROUPS = ["sections", "pages", "actions"] as const;

const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase();

function Results({
  workspaceSlug,
  items,
  pages,
  actions,
  datasetsHref,
  onOpenChange,
}: PaletteProps) {
  const t = useTranslations("shell");
  const nav = useTranslations("nav");
  const router = useRouter();
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  useEffect(() => input.current?.focus(), []);

  const text = query.trim();
  const matches = (label: string) => fold(label).includes(fold(text));
  const entries: Entry[] = [
    ...items
      .map((item) => {
        const Icon = NAV_ICONS[item.icon];
        return {
          key: `section-${item.id}`,
          group: "sections" as const,
          label: nav(item.label),
          href: item.href,
          icon: <Icon aria-hidden className="size-4 text-muted-foreground" />,
        };
      })
      .filter((entry) => matches(entry.label)),
    // All of them: on the phone this list is the only one that has them all, and it scrolls.
    ...pages
      .filter((page) => matches(page.name))
      .map((page) => ({
        key: `page-${page.slug}`,
        group: "pages" as const,
        label: page.name,
        href: pageHref(workspaceSlug, page.slug),
        icon: <PageTile slug={page.slug} icon={page.icon} />,
      })),
    ...actions
      .map((action) => ({
        key: `action-${action.id}`,
        group: "actions" as const,
        label: t(`create.${action.id}`),
        href: action.href,
        icon: <Plus aria-hidden className="size-4 text-muted-foreground" />,
      }))
      .filter((entry) => matches(entry.label)),
    ...(datasetsHref && text
      ? [
          {
            key: "search-datasets",
            group: "actions" as const,
            label: t("search.inDatasets", { text }),
            href: `${datasetsHref}?search=${encodeURIComponent(text)}`,
            icon: <Search aria-hidden className="size-4 text-muted-foreground" />,
          },
        ]
      : []),
  ];
  const current = Math.min(active, Math.max(entries.length - 1, 0));
  const optionId = (index: number) => `${listId}-${index}`;

  function go(entry: Entry | undefined) {
    if (!entry) return;
    onOpenChange(false);
    router.push(entry.href);
  }

  return (
    <>
      <input
        ref={input}
        type="text"
        role="combobox"
        aria-label={t("search.open")}
        aria-expanded
        aria-controls={listId}
        aria-activedescendant={entries.length > 0 ? optionId(current) : undefined}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            const next = (current + step + entries.length) % Math.max(entries.length, 1);
            setActive(next);
            document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
          } else if (event.key === "Enter") {
            event.preventDefault();
            go(entries[current]);
          }
        }}
        className="h-control w-full shrink-0 rounded-theme border border-input-border bg-background px-control-x text-body"
      />
      <div
        id={listId}
        role="listbox"
        aria-label={t("search.results")}
        className="max-h-80 overflow-y-auto"
      >
        {GROUPS.map((group) => {
          const members = entries.filter((entry) => entry.group === group);
          if (members.length === 0) return null;
          const labelId = `${listId}-${group}`;
          return (
            // biome-ignore lint/a11y/useSemanticElements: inside a list of options the group is `role="group"`, not a `fieldset`.
            <div key={group} role="group" aria-labelledby={labelId}>
              <p
                id={labelId}
                role="presentation"
                className="px-2 pt-3 pb-1 text-caption font-strong text-muted-foreground uppercase"
              >
                {t(`search.groups.${group}`)}
              </p>
              {members.map((entry) => {
                const index = entries.indexOf(entry);
                return (
                  <div
                    key={entry.key}
                    id={optionId(index)}
                    role="option"
                    tabIndex={-1}
                    aria-selected={index === current}
                    onPointerMove={() => setActive(index)}
                    onClick={() => go(entry)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") go(entry);
                    }}
                    className={`flex h-9 cursor-pointer items-center gap-2 rounded-theme px-2 text-body ${
                      index === current ? "bg-accent text-accent-foreground" : ""
                    }`}
                  >
                    {entry.icon}
                    <span className="truncate">{entry.label}</span>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {entries.length === 0 ? (
        <p role="status" className="px-2 py-4 text-body text-muted-foreground">
          {t("search.empty")}
        </p>
      ) : null}
    </>
  );
}

export function CommandPalette(props: PaletteProps) {
  const t = useTranslations("shell");
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t("search.title")}
      closeLabel={t("search.close")}
    >
      <Results {...props} />
    </Dialog>
  );
}
