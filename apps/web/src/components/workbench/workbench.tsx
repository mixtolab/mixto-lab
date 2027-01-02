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
import { type ComponentProps, type ReactNode, useState } from "react";
import { FOOT_LOOK, FootPlace } from "./foot";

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
  /** The middle goes edge to edge, and scrolls on its own: it takes all the room that is left. */
  flush?: boolean;
  /** Another one is open over it: it stays as it was, without being seen. */
  hidden?: boolean;
  /** What is done with something dropped anywhere on it. */
  dropping?: Pick<ComponentProps<"div">, "onDragOver" | "onDragLeave" | "onDrop">;
  children: ReactNode;
}) {
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  // Without room for the three parts it is the screen that scrolls, and what is left of it is for the middle.
  const fills = flush ? "max-lg:flex max-lg:flex-1 max-lg:flex-col" : "";
  const below = flush
    ? "max-lg:pb-[calc(var(--spacing)*11+env(safe-area-inset-bottom))]"
    : "max-lg:pb-14";
  return (
    // `data-workbench`: the frame of the app gives it the whole screen.
    <div
      data-workbench
      hidden={hidden}
      className={`flex flex-col lg:h-dvh lg:overflow-hidden [&[hidden]]:hidden ${flush ? "max-md:min-h-[calc(100dvh-var(--spacing)*12)] md:max-lg:min-h-dvh" : ""}`}
      {...dropping}
    >
      {bar}
      <div
        className={`min-w-0 lg:grid lg:min-h-0 lg:flex-1 lg:grid-cols-[16rem_minmax(0,1fr)_auto] lg:grid-rows-[auto_minmax(0,1fr)] ${fills}`}
      >
        <div
          className={`min-h-0 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:border-r ${listed ? "max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:h-[52dvh] max-lg:layer-overlay max-lg:overflow-hidden max-lg:rounded-t-theme-large max-lg:border-t max-lg:shadow-floating md:max-lg:left-13" : "max-lg:hidden"}`}
        >
          {list}
        </div>
        <div className="sticky top-12 layer-sticky min-w-0 md:top-0 lg:relative lg:col-span-2 lg:col-start-2 lg:row-start-1">
          {strip}
          {over}
        </div>
        <div
          className={`min-w-0 [--mx-sticky-top:calc(var(--spacing)*26)] md:[--mx-sticky-top:calc(var(--spacing)*10)] lg:col-start-2 lg:row-start-2 lg:flex lg:min-h-0 lg:flex-col lg:[--mx-sticky-top:0px] lg:[--mx-sticky-bottom:0px] ${covered ? "max-lg:[--mx-sticky-bottom:52dvh]" : "max-lg:[--mx-sticky-bottom:calc(var(--spacing)*11+env(safe-area-inset-bottom))]"} ${fills}`}
        >
          <div
            className={`min-w-0 lg:min-h-0 lg:flex-1 lg:overscroll-contain ${flush ? "" : "lg:overflow-y-auto"} ${covered ? "max-lg:pb-[52dvh]" : below} ${fills}`}
          >
            <FootPlace value={foot}>{children}</FootPlace>
          </div>
          {/* What the screen has to say: it takes its room from below, so nothing above it moves. */}
          <div ref={setFoot} data-mx-foot="" className={`${FOOT_LOOK} lg:static lg:shrink-0`} />
        </div>
        {side}
      </div>
      {listed || covered ? null : (
        <button
          type="button"
          className="fixed inset-x-0 bottom-0 layer-nav flex h-[calc(var(--spacing)*11+env(safe-area-inset-bottom))] items-center justify-center gap-2 border-t bg-surface text-body font-emphasis text-surface-foreground pb-[env(safe-area-inset-bottom)] md:left-13 lg:hidden"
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
  said = null,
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
  /**
   * What was just done and the state already shows: it is only heard. Its place is always there, or
   * a screen reader would not say what arrives in it.
   */
  said?: string | null;
  /** Its small buttons; on a phone they go beside the title, where there is room. */
  tools: ReactNode;
  views: ReactNode;
  /** What is done with it. */
  children: ReactNode;
}) {
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-background px-3 py-2 lg:h-11 lg:flex-nowrap lg:py-0">
      <div className="@container/bar flex min-w-0 grow basis-full items-center gap-1 lg:basis-0">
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
        {/* What it is called goes first: when they do not fit, this is what gives way. */}
        <p className="ml-1.5 flex min-w-0 shrink-[99] items-center gap-1.5 overflow-hidden whitespace-nowrap text-caption text-muted-foreground">
          {state}
        </p>
        <p role="status" className="sr-only">
          {said}
        </p>
        <span className="ml-auto shrink-0 lg:hidden">{tools}</span>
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
