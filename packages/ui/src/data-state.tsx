"use client";

/**
 * The state catalog (D5). They are designed once here and all screens and widgets use them: none
 * draws its own. The texts arrive translated.
 */
import type { ReactNode } from "react";
import { type DataStateKind, INLINE_DATA_STATES } from "./catalog";
import { cn } from "./cn";
import { Skeleton } from "./feedback";
import { Icon, type IconName, Spinner } from "./icons";

const look: Record<Exclude<DataStateKind, "loading">, { icon: IconName; mark: string }> = {
  empty: { icon: "empty", mark: "text-muted-foreground" },
  error: { icon: "danger", mark: "text-danger" },
  truncated: { icon: "cut", mark: "text-warning" },
  forbidden: { icon: "lock", mark: "text-muted-foreground" },
  stale: { icon: "clock", mark: "text-warning" },
};

export type InlineDataState = (typeof INLINE_DATA_STATES)[number];

export function isInlineDataState(kind: DataStateKind): kind is InlineDataState {
  return (INLINE_DATA_STATES as readonly string[]).includes(kind);
}

/**
 * With `fill`, the state takes up the space left to whoever contains it and asks for none of its
 * own: its content does not stretch the cell, and it brings no padding, which the cell already has. It
 * only asks for one line, the same in every state, so that there is always what to read: whatever
 * comes later needs as much. If it does not fit, the panel scrolls inside; while loading, each part of
 * the silhouette is there only if it fits whole. Whoever uses it has to put it in a column
 * (`flex-col`) whose height does not depend on it: a widget's cell, with the height the grid gives it
 * (ADR 0182). Without `fill`, the state asks for its height, as always.
 */
export function DataState({
  kind,
  title,
  body,
  action,
  fill = false,
}: {
  kind: DataStateKind;
  title: string;
  body?: string | undefined;
  action?: ReactNode;
  fill?: boolean;
}) {
  // A notice next to the data (incomplete, late) is not a panel: it takes its line and nothing
  // more.
  const filled = fill && !(kind !== "loading" && isInlineDataState(kind));
  // The slot that asks for no height: without content in the flow, it is worth what is left over,
  // and the panel goes inside.
  const slot = (panel: ReactNode) =>
    filled ? (
      <div
        data-mx-state-slot=""
        className="@container-size relative min-h-[1lh] w-full min-w-0 flex-1 basis-0 text-body"
      >
        {panel}
      </div>
    ) : (
      panel
    );
  if (kind === "loading") {
    return slot(
      <div
        role="status"
        aria-busy
        className={cn(
          "flex w-full min-w-0 flex-col gap-3",
          filled ? "absolute inset-0 overflow-hidden" : "p-4",
        )}
      >
        <p className="flex shrink-0 items-center gap-2 text-caption text-muted-foreground">
          <Spinner />
          {title}
        </p>
        <Skeleton className={cn(filled && "shrink-0 [@container_(height<3lh)]:hidden")} />
        <Skeleton shape="block" className={cn(filled && "[@container_(height<5lh)]:hidden")} />
        {body ? <p className="text-caption text-muted-foreground">{body}</p> : null}
      </div>,
    );
  }
  const { icon, mark } = look[kind];
  const inline = isInlineDataState(kind);
  return slot(
    <div
      role={kind === "error" ? "alert" : "status"}
      data-inline={inline || undefined}
      className={cn(
        "flex w-full min-w-0",
        inline
          ? "flex-wrap items-center gap-2 rounded-theme border border-warning bg-background px-3 py-2 text-caption text-foreground"
          : filled
            ? // Centered while it fits; if not, it starts at the top and scrolls
              // (nothing is left out of reach at the top).
              "absolute inset-0 flex-col items-center justify-center-safe gap-1 overflow-auto text-center text-caption"
            : "flex-col items-center gap-2 px-4 py-8 text-center text-body",
      )}
    >
      {/* A cell of few rows has no spare height: the icon goes next to the title, not above. */}
      <div className={filled ? "flex items-center gap-2 text-body" : "contents"}>
        <span className={mark}>
          <Icon
            name={icon}
            className={cn(
              inline ? "size-4" : filled ? "size-6" : "size-8",
              // With room for the title and no more, it is as tall as the title.
              filled && "[@container_(height<3lh)]:size-4",
            )}
          />
        </span>
        <p className="font-strong">{title}</p>
      </div>
      {body ? <p className="text-muted-foreground">{body}</p> : null}
      {action ? <div className={inline ? "" : filled ? "mt-1" : "mt-2"}>{action}</div> : null}
    </div>,
  );
}
