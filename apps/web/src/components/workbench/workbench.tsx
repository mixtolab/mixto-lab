"use client";

/**
 * A screen where one works with data (ADR 0388): the data at the left, what is chosen over the
 * middle, what is being looked at in the middle and what is asked for beside it. It takes the whole
 * room of the app. With room, what scrolls is each part and not the screen, so the data and the bar
 * stay where they are; on a phone, the data and what is beside come up from below.
 */
import { iconButtonClass } from "@mixto/ui";
import { ArrowLeft, ChevronUp } from "lucide-react";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

export function Workbench({
  bar,
  list,
  listed,
  onList,
  listName,
  covered,
  strip,
  over = null,
  side,
  flush = false,
  hidden = false,
  dropping = {},
  children,
}: {
  bar: ReactNode;
  list: ReactNode;
  /** On a phone, the list is up. */
  listed: boolean;
  onList: () => void;
  /** What the way to the list is called where it is not in sight. */
  listName: string;
  /** On a phone, something from below covers half of what is being looked at. */
  covered: boolean;
  strip: ReactNode;
  /** What is being made with the data: it floats over the strip and what is being looked at. */
  over?: ReactNode;
  side: ReactNode;
  /** The middle goes edge to edge, and scrolls on its own. */
  flush?: boolean;
  /** Another one is open over it: it stays as it was, without being seen. */
  hidden?: boolean;
  /** What is done with something dropped anywhere on it. */
  dropping?: Pick<ComponentProps<"div">, "onDragOver" | "onDragLeave" | "onDrop">;
  children: ReactNode;
}) {
  return (
    // `data-workbench`: the frame of the app gives it the whole screen.
    <div
      data-workbench
      hidden={hidden}
      className="flex flex-col lg:h-dvh lg:overflow-hidden [&[hidden]]:hidden"
      {...dropping}
    >
      {bar}
      <div className="min-w-0 lg:grid lg:min-h-0 lg:flex-1 lg:grid-cols-[19rem_minmax(0,1fr)_auto] lg:grid-rows-[auto_minmax(0,1fr)]">
        <div
          className={`min-h-0 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:border-r ${listed ? "max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:h-[52dvh] max-lg:layer-overlay max-lg:overflow-hidden max-lg:rounded-t-theme-large max-lg:border-t max-lg:shadow-floating md:max-lg:left-16" : "max-lg:hidden"}`}
        >
          {list}
        </div>
        <div className="sticky top-14 layer-sticky min-w-0 md:top-0 lg:relative lg:col-span-2 lg:col-start-2 lg:row-start-1">
          {strip}
          {over}
        </div>
        <div
          className={`min-w-0 [--mx-sticky-top:calc(var(--spacing)*28)] md:[--mx-sticky-top:calc(var(--spacing)*14)] lg:col-start-2 lg:row-start-2 lg:overscroll-contain lg:[--mx-sticky-top:0px] ${flush ? "lg:min-h-0" : "lg:overflow-y-auto"} ${covered ? "max-lg:pb-[52dvh]" : "max-lg:pb-14"}`}
        >
          {children}
        </div>
        {side}
      </div>
      {listed || covered ? null : (
        <button
          type="button"
          className="fixed inset-x-0 bottom-0 layer-nav flex h-[calc(var(--spacing)*11+env(safe-area-inset-bottom))] items-center justify-center gap-2 border-t bg-surface text-body font-emphasis text-surface-foreground pb-[env(safe-area-inset-bottom)] md:left-16 lg:hidden"
          onClick={onList}
        >
          {listName}
          <ChevronUp aria-hidden className="size-4 text-muted-foreground" />
        </button>
      )}
    </div>
  );
}

/** What is being worked on, how it is seen and what is done with it. */
export function WorkbenchBar({
  back,
  backLabel,
  title,
  state,
  tools,
  views,
  children,
}: {
  /** Where it goes back to or, over something that stays open, what closes this. */
  back: string | (() => void);
  backLabel: string;
  title: ReactNode;
  /** In a few words, how what is seen stands. */
  state: ReactNode;
  /** Its small buttons; on a phone they go beside the title, where there is room. */
  tools: ReactNode;
  views: ReactNode;
  /** What is done with it. */
  children: ReactNode;
}) {
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-background px-3 py-2 lg:h-13 lg:flex-nowrap lg:py-0">
      <div className="flex min-w-0 grow basis-full items-center gap-1 lg:basis-0">
        {typeof back === "string" ? (
          <Link
            href={back}
            aria-label={backLabel}
            title={backLabel}
            className={iconButtonClass("ghost")}
          >
            <ArrowLeft aria-hidden className="size-4" />
          </Link>
        ) : (
          <button
            type="button"
            aria-label={backLabel}
            title={backLabel}
            className={iconButtonClass("ghost")}
            onClick={back}
          >
            <ArrowLeft aria-hidden className="size-4" />
          </button>
        )}
        {title}
        <p className="ml-1.5 flex shrink-0 items-center gap-1.5 text-caption text-muted-foreground">
          {state}
        </p>
        <span className="ml-auto lg:hidden">{tools}</span>
      </div>
      {views}
      <div className="flex flex-1 items-center justify-end gap-1.5 lg:basis-0">
        <span className="max-lg:hidden">{tools}</span>
        {children}
      </div>
    </header>
  );
}

/** What is being worked on has changes nobody saved. */
export function UnsavedMark({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-foreground">
      <span aria-hidden className="size-1.5 rounded-pill bg-warning" />
      {children}
    </span>
  );
}
