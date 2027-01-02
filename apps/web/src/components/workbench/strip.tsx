"use client";

/**
 * The line over what is being looked at (ADR 0359): what is chosen, and what can be changed of it.
 * It is one line high: what does not fit goes sideways.
 */
import type { ReactNode } from "react";

/** A part of the line that opens something. */
export const stripChip =
  "inline-flex h-control shrink-0 items-center gap-1.5 rounded-theme border bg-surface px-2.5 text-support text-surface-foreground motion-colors hover:bg-accent hover:text-accent-foreground aria-expanded:border-primary aria-pressed:border-primary md:h-8";

export function Strip({
  label,
  whole = false,
  children,
}: {
  label: string;
  /** On a phone each part has its line: all of it has to be seen before going on. */
  whole?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      data-whole={whole || undefined}
      className="group/strip sticky top-(--mx-sticky-top) layer-sticky flex h-14 min-w-0 md:h-10 items-center gap-2 border-b bg-background px-3 text-body max-md:data-whole:h-auto max-md:data-whole:items-start max-md:data-whole:py-1.5"
    >
      {children}
    </section>
  );
}

/** What does not fit goes sideways, and what is only heard stays inside of it. */
export function StripLine({
  fit = false,
  children,
}: {
  /** It takes only the room it needs: what goes after it is said of it, and is never cut. */
  fit?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`${fit ? "flex-initial max-md:basis-full" : "flex-1"} relative flex h-full min-w-0 items-center gap-5 overflow-x-auto overscroll-x-contain pr-6 pl-1 [mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)] [scrollbar-width:none] max-md:group-data-whole/strip:flex-wrap max-md:group-data-whole/strip:gap-y-1.5 max-md:group-data-whole/strip:overflow-visible max-md:group-data-whole/strip:pr-0 max-md:group-data-whole/strip:[mask-image:none]`}
    >
      {children}
    </div>
  );
}

/**
 * What is said in a sentence, after what it is said of. On a phone that is already over the strip: the
 * sentence goes alone, in the lines it needs, because one that is cut says nothing.
 */
export function StripSaid({ of, children }: { of?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex h-full min-w-0 flex-1 items-center gap-5 pl-1">
      {of === undefined ? null : (
        <div className="flex shrink-0 items-center gap-5 max-md:hidden">{of}</div>
      )}
      <p className="min-w-0 truncate text-muted-foreground max-md:whitespace-normal max-md:text-caption">
        {children}
      </p>
    </div>
  );
}

export function StripPart({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex shrink-0 items-center gap-2 max-md:group-data-whole/strip:min-h-control max-md:group-data-whole/strip:flex-wrap max-md:group-data-whole/strip:max-w-full max-md:group-data-whole/strip:basis-full">
      <span className="shrink-0 whitespace-nowrap text-caption text-muted-foreground">{name}</span>
      {children}
    </div>
  );
}
