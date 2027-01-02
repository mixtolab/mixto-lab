"use client";

import { roundAsWritten } from "@mixto/core/format";
import type { ReactNode } from "react";
import type {
  BadgeTone,
  CardVariant,
  DeltaDirection,
  DeltaGoodWhen,
  NoticeTone,
  SkeletonShape,
} from "./catalog";
import { badgeClass, iconButtonClass } from "./classes";
import { cn } from "./cn";
import { Icon, type IconName } from "./icons";

/** A percentage with `d` decimals is its fraction with `d + 2`. */
const PERCENT_SHIFT = 2;

const notice: Record<NoticeTone, { icon: IconName; border: string; mark: string }> = {
  info: { icon: "info", border: "border-primary", mark: "text-primary" },
  success: { icon: "success", border: "border-success", mark: "text-success" },
  warning: { icon: "alert", border: "border-warning", mark: "text-warning" },
  danger: { icon: "danger", border: "border-danger", mark: "text-danger" },
};

/**
 * A notice inside the screen. `toneLabel` says the tone with words, for whoever does not see the
 * color or the icon. The danger one is announced as an alert.
 */
export function Notice({
  tone = "info",
  toneLabel,
  title,
  children,
  action,
  dismissLabel,
  onDismiss,
}: {
  tone?: NoticeTone;
  toneLabel: string;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  dismissLabel?: string;
  onDismiss?: () => void;
}) {
  const look = notice[tone];
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn(
        "flex w-full items-start gap-3 rounded-theme border bg-surface p-3 text-body text-surface-foreground",
        look.border,
      )}
    >
      <span className={cn("flex h-[1lh] items-center", look.mark)}>
        <Icon name={look.icon} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="font-strong">
          <span className="sr-only">{toneLabel}: </span>
          {title}
        </p>
        {children ? <div className="text-muted-foreground">{children}</div> : null}
        {action ? <div className="mt-1">{action}</div> : null}
      </div>
      {onDismiss && dismissLabel ? (
        <button
          type="button"
          aria-label={dismissLabel}
          onClick={onDismiss}
          className={iconButtonClass("ghost")}
        >
          <Icon name="close" />
        </button>
      ) : null}
    </div>
  );
}

export function Badge({ tone = "neutral", children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={badgeClass(tone)}>{children}</span>;
}

/**
 * Which way a change goes. Without a number (or with one that is not finite) there is no direction.
 * With `decimals` (the decimals its percentage is written with) it decides with the number as it is
 * read, not with the one the calculation gave: 0.0004 written with one percentage decimal is «0,0
 * %», no change (`roundAsWritten`, ADR 0184). Without `decimals` (`null`) the text brings all its
 * decimals and is not rounded.
 */
export function deltaDirection(change: number | null, decimals: number | null): DeltaDirection {
  if (change === null || !Number.isFinite(change)) return "missing";
  const read = decimals === null ? change : roundAsWritten(change, decimals + PERCENT_SHIFT);
  return read > 0 ? "up" : read < 0 ? "down" : "flat";
}

/** Whether the change is good, bad or neither, according to what is good for that figure. */
export function deltaTone(direction: DeltaDirection, goodWhen: DeltaGoodWhen): BadgeTone {
  if (goodWhen === "neither" || direction === "flat" || direction === "missing") return "neutral";
  return direction === goodWhen ? "success" : "danger";
}

/** Which word says the tone of a change: «mejor» or «peor», in the screen language. */
export interface DeltaToneLabels {
  readonly good: string;
  readonly bad: string;
}

/**
 * The word that fits a tone, or `null` if it is neither good nor bad. Color is not enough to say it
 * (whoever does not tell colors apart, a screen reader): the badge and the widgets' change write
 * this word in sight (ADR 0184).
 */
export function deltaToneWord(tone: BadgeTone): keyof DeltaToneLabels | null {
  return tone === "success" ? "good" : tone === "danger" ? "bad" : null;
}

const deltaIcon: Record<DeltaDirection, IconName> = {
  up: "arrowUp",
  down: "arrowDown",
  flat: "minus",
  missing: "minus",
};

/**
 * Change badge. The number arrives already written (the format is from elsewhere) in `text`, and `change` and
 * `decimals` decide the arrow and color with the percentage as written. `labels` says the direction with
 * words (hidden: the arrow says it in sight) and `tones`, in sight, whether it is good or bad
 * (`deltaToneWord`).
 */
export function DeltaBadge({
  change,
  decimals,
  text,
  goodWhen = "up",
  labels,
  tones,
}: {
  change: number | null;
  /** The decimals `text` writes the percentage with, or `null` if it brings all its own. */
  decimals: number | null;
  text: string;
  goodWhen?: DeltaGoodWhen;
  labels: Record<DeltaDirection, string>;
  tones: DeltaToneLabels;
}) {
  const direction = deltaDirection(change, decimals);
  const tone = deltaTone(direction, goodWhen);
  const word = deltaToneWord(tone);
  return (
    <span data-direction={direction} data-tone={tone} className={cn(badgeClass(tone), "numeric")}>
      <Icon name={deltaIcon[direction]} />
      <span className="sr-only">{labels[direction]} </span>
      {direction === "missing" ? null : text}
      {word === null ? null : <span className="font-regular"> {tones[word]}</span>}
    </span>
  );
}

export function Card({
  variant = "flat",
  title,
  actions,
  children,
}: {
  variant?: CardVariant;
  title?: string;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex w-full min-w-0 flex-col gap-3 rounded-theme border bg-card p-card text-card-foreground",
        variant === "raised" && "shadow-raised",
      )}
    >
      {title || actions ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {title ? <p className="text-body-large font-strong">{title}</p> : <span />}
          {actions}
        </div>
      ) : null}
      {children}
    </div>
  );
}

const shapes: Record<SkeletonShape, string> = {
  line: "h-4 w-full rounded-theme-small",
  block: "h-24 w-full rounded-theme",
  circle: "size-10 rounded-pill",
  // A filter still loading: as tall as the control it stands for (ADR 0296).
  chip: "h-control w-full max-w-48 rounded-theme",
};

/**
 * The silhouette of what is coming. It says nothing: whoever uses it announces the wait with text.
 */
export function Skeleton({
  shape = "line",
  className,
}: {
  shape?: SkeletonShape;
  className?: string;
}) {
  return (
    <span aria-hidden className={cn("block animate-pulse bg-muted", shapes[shape], className)} />
  );
}
