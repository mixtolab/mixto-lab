"use client";

/**
 * The columns that can go in a place of the sentence: a list that is walked with the arrows, where Enter chooses, and
 * that is searched by typing when they are many.
 */
import type { DatasetColumn } from "@mixto/core";
import { Check, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { type KeyboardEvent, useId, useState } from "react";
import { DataGlyph } from "@/components/workbench/data-glyph";
import { plainText } from "@/lib/plain-text";

/** With fewer, all of them are in sight. */
const SEARCH_FROM = 8;

export function ColumnList({
  label,
  columns,
  chosen,
  onChoose,
}: {
  label: string;
  columns: readonly DatasetColumn[];
  chosen: string | null;
  onChoose: (name: string) => void;
}) {
  const t = useTranslations("datasets.calculated");
  const id = useId();
  const [said, setSaid] = useState("");
  const wanted = plainText(said.trim());
  const found = columns.filter(({ name, label }) =>
    [name, label ?? ""].some((one) => plainText(one).includes(wanted)),
  );
  const [pointed, setPointed] = useState(() =>
    Math.max(
      0,
      columns.findIndex((one) => one.name === chosen),
    ),
  );
  const at = Math.min(pointed, found.length - 1);
  const optionId = (index: number) => `${id}-${index}`;
  const go = (index: number) => {
    const next = Math.min(Math.max(index, 0), found.length - 1);
    setPointed(next);
    document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const moves: Readonly<Record<string, number>> = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      PageDown: at + 8,
      PageUp: at - 8,
    };
    const next = moves[event.key];
    const column = found[at];
    if (next !== undefined) go(next);
    else if (event.key === "Enter" && column !== undefined) onChoose(column.name);
    else return;
    event.preventDefault();
  };
  const active = at < 0 ? undefined : optionId(at);

  if (columns.length === 0) {
    return <p className="w-60 px-2 py-1.5 text-support text-muted-foreground">{t("noneFits")}</p>;
  }
  const searches = columns.length >= SEARCH_FROM;
  return (
    <div className="w-60 text-support">
      {searches ? (
        <div className="relative mb-1 border-b pb-1">
          <Search
            aria-hidden
            className="absolute top-2 left-2 size-4 text-muted-foreground max-md:top-3"
          />
          <input
            type="text"
            role="combobox"
            aria-label={t("search")}
            aria-expanded
            aria-controls={id}
            aria-activedescendant={active}
            autoComplete="off"
            placeholder={t("search")}
            value={said}
            className="h-control w-full bg-transparent pr-2 pl-8 outline-none placeholder:text-muted-foreground md:h-8"
            onChange={({ target }) => {
              setSaid(target.value);
              setPointed(0);
            }}
            onKeyDown={onKeyDown}
          />
        </div>
      ) : null}
      <div
        id={id}
        role="listbox"
        aria-label={label}
        {...(searches
          ? {}
          : { tabIndex: 0, "aria-activedescendant": active, onKeyDown: onKeyDown })}
        className="max-h-72 overflow-y-auto outline-none"
      >
        {found.map((column, index) => (
          // biome-ignore lint/a11y/useFocusableInteractive: the focus stays in the list, or in its search, that says which one it is at
          // biome-ignore lint/a11y/useKeyWithClickEvents: the list handles the keyboard
          <div
            key={column.name}
            id={optionId(index)}
            role="option"
            aria-selected={column.name === chosen}
            data-active={index === at || undefined}
            className="flex min-h-control cursor-pointer select-none items-center gap-2 rounded-theme px-2 aria-selected:font-emphasis data-active:bg-accent data-active:text-accent-foreground md:min-h-8"
            onPointerMove={() => {
              if (index !== at) setPointed(index);
            }}
            onClick={() => onChoose(column.name)}
          >
            <DataGlyph
              type={column.type}
              calculated={column.formula !== undefined}
              className="text-muted-foreground"
            />
            <span className="min-w-0 flex-1 truncate">{column.label ?? column.name}</span>
            {column.name === chosen ? <Check aria-hidden className="size-4 shrink-0" /> : null}
          </div>
        ))}
        {found.length === 0 ? (
          <p className="px-2 py-1.5 text-muted-foreground">{t("noneFound")}</p>
        ) : null}
      </div>
    </div>
  );
}
