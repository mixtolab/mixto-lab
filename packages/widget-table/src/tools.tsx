/**
 * The tools of the compact look (ADR 0450): small buttons at the end of the title line, so that the
 * rows start right under it. Searching opens in its place.
 */
import { Icon, iconButtonClass } from "@mixto/ui";
import { CheckMenu, type CheckMenuItem } from "@mixto/widgets-kit/check-menu";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

export interface ToolsProps {
  /** `null`: there is nothing to search. */
  readonly search: { readonly value: string; readonly onChange: (value: string) => void } | null;
  readonly filters: {
    /** How many columns are filtered. */
    readonly on: number;
    readonly open: boolean;
    /** The row of filters it opens. */
    readonly id: string;
    readonly onToggle: () => void;
  } | null;
  readonly columns: {
    readonly items: readonly CheckMenuItem[];
    readonly onChange: (id: string, shown: boolean) => void;
  } | null;
  /** How many rows are left, while only some are seen. */
  readonly left: string | null;
}

const BUTTON = `${iconButtonClass("ghost", "small")} cursor-pointer text-muted-foreground`;

export function Tools({ search, filters, columns, left }: ToolsProps) {
  const t = useTranslations("widgets.table");
  const [searching, setSearching] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  const open = searching || (search !== null && search.value !== "");
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    (searching ? field.current : opener.current)?.focus();
  }, [searching]);
  const turn = (to: boolean) => {
    moved.current = true;
    setSearching(to);
    if (!to) search?.onChange("");
  };
  if (search === null && filters === null && columns === null && left === null) return null;
  return (
    <div
      data-tools="" // As tall as its buttons, it would push the rows down: the title keeps the height of its line.
      className="-my-1.5 pointer-coarse:-my-3 ml-auto flex shrink-0 items-center gap-0.5"
    >
      {left === null ? null : (
        <span aria-hidden="true" className="numeric mr-1 text-caption text-muted-foreground">
          {left}
        </span>
      )}
      {search === null ? null : open ? (
        <span className="flex h-control-small min-w-0 items-center gap-1.5 rounded-theme border-(length:--mx-border-thin) border-input-border bg-background pl-2 text-muted-foreground has-focus-visible:border-ring">
          <Icon name="search" className="size-3.5" />
          <input
            ref={field}
            type="search"
            aria-label={t("search")}
            placeholder={t("searchHint")}
            value={search.value}
            onChange={(event) => search.onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") turn(false);
            }}
            className="w-32 min-w-0 appearance-none border-0 bg-transparent p-0 text-support text-foreground outline-none placeholder:text-muted-foreground md:w-40 [&::-webkit-search-cancel-button]:hidden"
          />
          <button
            type="button"
            aria-label={t("closeSearch")}
            onClick={() => turn(false)}
            className={BUTTON}
          >
            <Icon name="close" className="size-3.5" />
          </button>
        </span>
      ) : (
        <button
          ref={opener}
          type="button"
          data-tool="search"
          aria-label={t("search")}
          title={t("search")}
          onClick={() => turn(true)}
          className={BUTTON}
        >
          <Icon name="search" className="size-4" />
        </button>
      )}
      {filters === null ? null : (
        <button
          type="button"
          aria-label={filters.on > 0 ? t("filtersOn", { count: filters.on }) : t("filters")}
          title={t("filters")}
          aria-expanded={filters.open}
          aria-controls={filters.open ? filters.id : undefined}
          onClick={filters.onToggle}
          className={`${BUTTON} ${filters.on > 0 || filters.open ? "bg-primary/8 text-primary" : ""}`}
        >
          <Icon name="filter" className="size-4" />
        </button>
      )}
      {columns === null ? null : (
        <CheckMenu
          label={t("columns")}
          trigger={{
            className: BUTTON,
            content: (
              <>
                <svg
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                  className="size-4 fill-none stroke-current stroke-(length:--mx-stroke-icon)"
                >
                  <path d="M2.5 3.5h11v9h-11zM6.2 3.5v9M9.9 3.5v9" strokeLinejoin="round" />
                </svg>
                <span className="sr-only">{t("columns")}</span>
              </>
            ),
          }}
          items={columns.items}
          onCheckedChange={columns.onChange}
        />
      )}
    </div>
  );
}
