"use client";

/**
 * The bar of a list (ADR 0241 and 0243): the light search box and its selectors on a single line,
 * each one a button that says what is chosen. It filters while typing and on choosing, without a
 * button: what is chosen goes in the address, which the server reads to build the list and which
 * can be shared or reloaded. Without JavaScript it is a normal form and Enter submits it.
 */
import { ChoiceMenu, SearchField } from "@mixto/ui";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";

export interface ToolbarSelect {
  /** The address parameter. */
  readonly name: string;
  readonly label: string;
  readonly value: string;
  /** The first one is usually the one that does not filter, with an empty value. */
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

export interface ToolbarSearch {
  readonly name: string;
  readonly label: string;
  /** What is read inside the empty field, short: the whole label does not always fit. */
  readonly placeholder?: string;
  readonly value: string;
  readonly maxLength?: number;
}

/** The address query with what filters; the empty is not written. */
export function filterQuery(values: Readonly<Record<string, string>>): string {
  const query = new URLSearchParams(
    Object.entries(values).filter(([, value]) => value.trim() !== ""),
  ).toString();
  return query === "" ? "" : `?${query}`;
}

export function ListToolbar({
  search,
  selects = [],
}: {
  search: ToolbarSearch;
  selects?: readonly ToolbarSelect[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const applied: Readonly<Record<string, string>> = {
    [search.name]: search.value,
    ...Object.fromEntries(selects.map((select) => [select.name, select.value])),
  };
  /**
   * What there is in the controls. The address goes behind: it does not overwrite what is being
   * typed.
   */
  const [values, setValues] = useState(applied);
  /**
   * The address also changes without going through here (the sidebar link leads to the whole list):
   * there the controls follow it. It is looked at when there is no longer a navigation of one's own
   * on the way.
   */
  const address = filterQuery(applied);
  const [seen, setSeen] = useState(address);
  if (!pending && address !== seen) {
    setSeen(address);
    if (address !== filterQuery(values)) setValues(applied);
  }
  const apply = (name: string, value: string) => {
    const next = { ...values, [name]: value };
    setValues(next);
    // The last navigation wins: a late response does not replace what was typed afterwards.
    startTransition(() => router.replace(`${pathname}${filterQuery(next)}`, { scroll: false }));
  };

  return (
    <form
      method="get"
      data-enter="panel"
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        apply(search.name, values[search.name] ?? "");
      }}
    >
      <SearchField
        className="grow basis-40"
        label={search.label}
        placeholder={search.placeholder ?? search.label}
        name={search.name}
        maxLength={search.maxLength}
        value={values[search.name] ?? ""}
        onChange={(event) => apply(search.name, event.target.value)}
      />
      {selects.map((select) => (
        <div key={select.name} className="max-w-full">
          <ChoiceMenu
            label={select.label}
            value={values[select.name] ?? ""}
            options={select.options}
            onChange={(value) => apply(select.name, value)}
          />
          {/* Enter in the search box, without JavaScript, does not lose what was already chosen. */}
          <input type="hidden" name={select.name} value={values[select.name] ?? ""} />
        </div>
      ))}
    </form>
  );
}
