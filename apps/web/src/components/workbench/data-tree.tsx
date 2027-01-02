"use client";

/**
 * The data at the left of a screen where one works with it (ADR 0388): the measures of a model and
 * each table with its columns, with a search over all of it. What touching a row does belongs to
 * each screen.
 */
import { iconButtonClass, Menu, type MenuEntry, SearchField } from "@mixto/ui";
import {
  Boxes,
  ChevronDown,
  ChevronRight,
  Cloud,
  Database,
  FileSpreadsheet,
  Layers,
  type LucideIcon,
  Table2,
  X,
} from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import {
  type ReactNode,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { type DataGroup, type DataRow, searchGroups } from "@/lib/page-editor/data-list";
import { DataGlyph } from "./data-glyph";

const FAMILIES: Readonly<Record<string, LucideIcon>> = {
  sql: Database,
  tabular: FileSpreadsheet,
  api: Cloud,
};
/** A table that is made from others has no source of its own. */
export const sourceIcon = (source: DataGroup["source"]): LucideIcon =>
  source === null ? Layers : (FAMILIES[source.family ?? ""] ?? Table2);

/** What the tree can show: a model with its tables, or every table on its own. */
export interface TreeSpace {
  readonly key: string;
  readonly name: string;
  readonly model: boolean;
}

export interface GroupLook {
  /** None of it goes in what is waiting. */
  readonly dim?: boolean;
  /** It is the one being worked on. */
  readonly current?: boolean;
  readonly action?: ReactNode;
  /** What is said of it beside its name; without it, how many columns it has. */
  readonly note?: string | undefined;
}

export function DataTree({
  spaces,
  space,
  onSpace,
  groups,
  isOpen,
  onToggle,
  groupLook,
  row,
  where = null,
  search: wantsSearch = null,
  follow,
  empty,
  bring,
  said = "",
  onClose,
}: {
  spaces: readonly TreeSpace[];
  space: TreeSpace;
  onSpace: (key: string) => void;
  groups: readonly DataGroup[];
  isOpen: (group: string) => boolean;
  onToggle: (group: string) => void;
  groupLook: (group: DataGroup) => GroupLook;
  row: (group: DataGroup, row: DataRow) => ReactNode;
  /** One line under the search: where what is touched goes. */
  where?: ReactNode;
  /** When it changes to something else, the search takes the focus. */
  search?: string | null;
  /** When it changes, what is pressed comes into sight. */
  follow: unknown;
  /** What it says when there is no data at all. */
  empty: ReactNode;
  /** The way to bring more. */
  bring: ReactNode;
  /** What was just done, for whoever only hears it. */
  said?: string;
  onClose: () => void;
}) {
  const t = useTranslations("pages.data");
  const [text, setText] = useState("");
  const wanted = useDeferredValue(text);
  const searching = wanted.trim() !== "";
  const found = useMemo(() => searchGroups(groups, wanted), [groups, wanted]);
  const search = useRef<HTMLDivElement>(null);
  // Whoever asked for something to put in a place goes on from here with the keyboard.
  useEffect(() => {
    if (wantsSearch === null) return;
    search.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [wantsSearch]);
  const rows = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on choosing something else or changing data
  useEffect(() => {
    const box = rows.current;
    if (box === null) return;
    const inUse = [...box.querySelectorAll<HTMLElement>('[aria-pressed="true"]')];
    const { top, bottom } = box.getBoundingClientRect();
    const seen = inUse.some((one) => {
      const at = one.getBoundingClientRect();
      return at.top >= top && at.bottom <= bottom;
    });
    if (seen) return;
    const target =
      inUse[0]?.closest("section") ??
      box.querySelector("[data-current]") ??
      box.querySelector('[aria-expanded="true"]')?.closest("section");
    if (target) box.scrollTop += target.getBoundingClientRect().top - top;
  }, [follow, space.key]);
  const nothing = groups.every((group) => group.rows.length === 0) && spaces.length < 2;
  return (
    <section
      aria-label={t("label")}
      className="flex h-full min-h-0 flex-col bg-background text-body text-foreground"
    >
      <div className="flex flex-col gap-1.5 px-2 pt-2 pb-1.5">
        <div className="flex items-center gap-1">
          <SpaceMenu
            spaces={spaces}
            space={space}
            count={groups.filter((group) => group.kind === "table").length}
            onSpace={onSpace}
          />
          <button
            type="button"
            aria-label={t("close")}
            title={t("close")}
            className={`lg:hidden ${iconButtonClass("ghost", "small")}`}
            onClick={onClose}
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
        <div ref={search}>
          <SearchField
            label={t("search")}
            value={text}
            className="max-w-none"
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        {where}
      </div>
      <div
        ref={rows}
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-3 [scrollbar-width:thin]"
      >
        {nothing ? (
          <div className="px-2 py-2">{empty}</div>
        ) : found.length === 0 ? (
          <p className="px-2 py-2 text-muted-foreground">
            {t("nothingFound", { text: wanted.trim() })}
          </p>
        ) : (
          found.map((group) => (
            <Group
              key={group.key}
              group={group}
              open={searching || isOpen(group.key)}
              fixed={searching}
              look={groupLook(group)}
              onToggle={() => onToggle(group.key)}
            >
              {group.rows.map((one) => row(group, one))}
            </Group>
          ))
        )}
      </div>
      <div className="border-t p-2 empty:hidden">{bring}</div>
      <p role="status" className="sr-only">
        {said}
      </p>
    </section>
  );
}

/** Which data are being seen, and the way to others. */
function SpaceMenu({
  spaces,
  space,
  count,
  onSpace,
}: {
  spaces: readonly TreeSpace[];
  space: TreeSpace;
  count: number;
  onSpace: (key: string) => void;
}) {
  const t = useTranslations("pages.data");
  const Icon = space.model ? Boxes : Table2;
  const inside = (
    <>
      <Icon aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-left font-strong">{space.name}</span>
      <span className="shrink-0 text-caption text-muted-foreground">{t("tables", { count })}</span>
    </>
  );
  const shape = "flex h-control min-w-0 flex-1 items-center gap-2 rounded-theme px-2";
  if (spaces.length < 2) return <p className={shape}>{inside}</p>;
  const items: MenuEntry[] = [
    ...(spaces.some((one) => one.model)
      ? [{ kind: "label" as const, id: "models", label: t("models") }]
      : []),
    ...spaces.flatMap(({ key, name, model }): MenuEntry[] => [
      ...(model ? [] : [{ kind: "separator" as const, id: "line" }]),
      { id: key, label: name, onSelect: () => onSpace(key) },
    ]),
  ];
  return (
    <Menu
      items={items}
      trigger={
        <button
          type="button"
          aria-label={t("space", { name: space.name })}
          className={`${shape} hover:bg-accent hover:text-accent-foreground`}
        >
          {inside}
          <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      }
    />
  );
}

function Group({
  group,
  open,
  fixed,
  look,
  onToggle,
  children,
}: {
  group: DataGroup;
  open: boolean;
  /** While searching, what was found is all there is to see. */
  fixed: boolean;
  look: GroupLook;
  onToggle: () => void;
  children: ReactNode;
}) {
  const t = useTranslations("pages.data");
  const id = useId();
  // What the model says, and not a table of it.
  const own = group.kind !== "table";
  const Icon = sourceIcon(group.source);
  const name = group.label ?? t(group.kind === "sets" ? "sets" : "measures");
  return (
    <section
      aria-labelledby={id}
      data-current={look.current || undefined}
      className={look.dim ? "opacity-40" : ""}
    >
      <div className="sticky top-0 layer-sticky flex h-9 items-center gap-1 bg-background md:h-7">
        <h3 id={id} className="flex min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={open}
            disabled={fixed}
            title={group.description ?? name}
            className={`flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-theme px-1.5 md:h-7 enabled:hover:bg-accent enabled:hover:text-accent-foreground ${look.current ? "text-primary" : ""}`}
            onClick={onToggle}
          >
            <ChevronRight
              aria-hidden
              className={`size-3.5 shrink-0 text-muted-foreground motion-colors ${open ? "rotate-90" : ""}`}
            />
            {own ? null : (
              <Icon
                aria-hidden
                className={`size-4 shrink-0 ${look.current ? "" : "text-muted-foreground"}`}
              />
            )}
            {/* Without room for both, the count goes to a line that is not seen, and the name stays. */}
            <span className="flex h-5 min-w-0 flex-1 flex-wrap content-start items-baseline justify-between gap-x-2 overflow-hidden text-left">
              <span className="max-w-full truncate font-strong">{name}</span>
              <span className="numeric text-caption font-regular text-muted-foreground">
                {look.note ??
                  (own || group.rows.length === 0
                    ? ""
                    : t("columns", { count: group.rows.filter((row) => !row.counts).length }))}
              </span>
            </span>
          </button>
        </h3>
        {look.action}
      </div>
      {!open ? null : group.rows.length === 0 ? (
        <p className="px-2 pb-2 text-caption text-muted-foreground">
          {t(
            group.kind === "measures"
              ? "noMeasures"
              : group.kind === "sets"
                ? "noSets"
                : group.datasetId === null
                  ? "unseen"
                  : "unread",
          )}
        </p>
      ) : (
        <ul className="pb-1">{children}</ul>
      )}
    </section>
  );
}

/** A piece of data: what it is, how it is called and one more thing about it. */
export function TreeRow({
  row,
  measure,
  set = false,
  pressed,
  lit = false,
  beside,
  quiet = false,
  disabled = false,
  dim = false,
  href,
  onTouch,
  onPoint,
  drag,
  children = null,
}: {
  row: DataRow;
  measure: boolean;
  set?: boolean;
  /** `undefined`: it is not something that is chosen. */
  pressed: boolean | undefined;
  /** It is on the way of what is chosen. */
  lit?: boolean;
  beside: string | null;
  quiet?: boolean;
  disabled?: boolean;
  dim?: boolean;
  /** Touching it goes to another screen. */
  href?: string;
  onTouch?: () => void;
  /** It is being looked at, or no longer. */
  onPoint?: ((here: boolean) => void) | undefined;
  drag?: { readonly onStart: (event: React.DragEvent) => void; readonly onEnd: () => void };
  /** What goes over its end. */
  children?: ReactNode;
}) {
  const inUse = pressed === true || lit;
  const shape = `flex h-touch min-w-0 flex-1 items-center gap-2 rounded-theme px-2 text-left md:h-6.5 ${quiet ? "text-muted-foreground" : ""}`;
  const inside = (
    <>
      <DataGlyph
        type={row.type}
        measure={measure}
        set={set}
        note={row.note}
        calculated={row.calculated === true}
        className={inUse ? "text-primary" : "text-muted-foreground"}
      />
      <span className="min-w-0 flex-1 truncate">{row.label}</span>
      {beside === null ? null : (
        <span
          className={`numeric max-w-5/9 shrink-0 truncate text-caption ${children === null ? "" : "pointer-coarse:pr-8 md:group-focus-within/row:pr-6 md:group-hover/row:pr-6"} ${inUse ? "text-primary" : "text-muted-foreground"}`}
        >
          {beside}
        </span>
      )}
    </>
  );
  return (
    <li
      className={`group/row relative flex items-center rounded-theme ${inUse ? "bg-primary/10" : "hover:bg-accent"} ${lit && pressed === true ? "ring-1 ring-primary ring-inset" : ""} ${dim ? "opacity-40" : ""}`}
      draggable={drag !== undefined}
      onPointerEnter={onPoint && (({ pointerType }) => pointerType === "mouse" && onPoint(true))}
      onPointerLeave={onPoint && (() => onPoint(false))}
      onFocus={onPoint && (() => onPoint(true))}
      onBlur={onPoint && (() => onPoint(false))}
      onDragStart={drag?.onStart}
      onDragEnd={drag?.onEnd}
    >
      {href === undefined ? (
        <button
          type="button"
          aria-pressed={pressed}
          disabled={disabled}
          className={shape}
          onClick={onTouch}
        >
          {inside}
        </button>
      ) : (
        <Link href={href} className={shape}>
          {inside}
        </Link>
      )}
      {children}
    </li>
  );
}
