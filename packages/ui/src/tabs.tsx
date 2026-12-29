"use client";

/**
 * Our own tabs (ARIA tabs pattern): only one enters the Tab order, the arrows, Home and End change
 * tab and choose it on moving. They do not use the library: its own writes `style` attributes in
 * the server HTML, which the content policy blocks (ADR 0161).
 */
import { type ReactNode, useId, useRef, useState } from "react";
import { tabItemClass } from "./classes";
import { cn } from "./cn";
import { useSlidingMark } from "./sliding-mark";
import { nextTab } from "./tabs-keys";

export interface TabItem {
  id: string;
  label: string;
  content: ReactNode;
  disabled?: boolean;
}

export function Tabs({
  label,
  items,
  value,
  onValueChange,
  sticky = false,
}: {
  /** The name of the bar, for the screen reader. */
  label: string;
  items: readonly TabItem[];
  value?: string;
  onValueChange?: (id: string) => void;
  /** The bar stays fixed at the top when scrolling the page, while its content is seen. */
  sticky?: boolean;
}) {
  const base = useId();
  const [own, setOwn] = useState<string | undefined>(undefined);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const wanted = value ?? own;
  // If the chosen one is no longer there or became disabled, the first one that can be chosen is
  // shown.
  const selected =
    items.find((item) => item.id === wanted && !item.disabled) ??
    items.find((item) => !item.disabled);

  const bar = useSlidingMark<HTMLDivElement>(selected?.id);

  const choose = (id: string) => {
    setOwn(id);
    onValueChange?.(id);
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div
        ref={bar}
        role="tablist"
        aria-label={label}
        className={cn(
          "flex gap-1 overflow-x-auto border-b",
          // Below the fixed header of the app, if there is one (`--mx-sticky-top`).
          sticky && "sticky top-[var(--mx-sticky-top,0px)] layer-sticky bg-background",
        )}
      >
        {items.map((item, index) => (
          <button
            key={item.id}
            ref={(element) => {
              if (element) buttons.current.set(item.id, element);
              else buttons.current.delete(item.id);
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${item.id}`}
            aria-selected={item.id === selected?.id}
            aria-controls={`${base}-panel-${item.id}`}
            tabIndex={item.id === selected?.id ? 0 : -1}
            disabled={item.disabled}
            onClick={() => choose(item.id)}
            onKeyDown={(event) => {
              const to = nextTab(
                event.key,
                index,
                items.map((each) => !each.disabled),
              );
              const target = to === null ? undefined : items[to];
              if (!target) return;
              event.preventDefault();
              choose(target.id);
              buttons.current.get(target.id)?.focus();
            }}
            className={tabItemClass(item.id === selected?.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {items.map((item) => (
        <div
          key={item.id}
          role="tabpanel"
          id={`${base}-panel-${item.id}`}
          aria-labelledby={`${base}-tab-${item.id}`}
          hidden={item.id !== selected?.id}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the tabs pattern asks to reach the panel with Tab
          tabIndex={0}
          className="text-body"
        >
          {item.id === selected?.id ? item.content : null}
        </div>
      ))}
    </div>
  );
}
