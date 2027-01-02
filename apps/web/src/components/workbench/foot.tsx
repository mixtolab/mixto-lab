"use client";

/**
 * What a screen says on its own (ADR 0427): that something failed, that what is written has a
 * problem, that the page is seen with other values. It goes at the foot of what is being looked at,
 * one line each, and takes its room from below: what was in sight stays where it was. Something
 * that appears over it would push down what the person was about to touch.
 */
import { Icon, type IconName, iconButtonClass, type NoticeTone } from "@mixto/ui";
import { createContext, type ReactNode, useContext } from "react";
import { createPortal } from "react-dom";

/** Where the foot of the screen is; `null` until it is there, and without one, `undefined`. */
const Place = createContext<HTMLElement | null | undefined>(undefined);
export const FootPlace = Place.Provider;

/**
 * It stays over the bottom edge of what scrolls. `--mx-sticky-bottom` is how much of that edge
 * something fixed covers, like `--mx-sticky-top` above.
 */
export const FOOT_LOOK =
  "sticky bottom-[var(--mx-sticky-bottom,0px)] layer-sticky flex max-h-[40dvh] min-w-0 flex-col overflow-y-auto overscroll-contain bg-surface text-surface-foreground *:border-t empty:hidden";

/** Puts what it holds at the foot of the screen, from wherever it is known. */
export function InFoot({ children }: { children: ReactNode }) {
  const place = useContext(Place);
  if (place === undefined) return children;
  return place === null ? null : createPortal(children, place);
}

const TONES: Record<NoticeTone, { icon: IconName; mark: string }> = {
  info: { icon: "info", mark: "text-primary" },
  success: { icon: "success", mark: "text-success" },
  warning: { icon: "alert", mark: "text-warning" },
  danger: { icon: "danger", mark: "text-danger" },
};

/** One line of the foot. What failed goes first, whatever was there before. */
export function FootNotice({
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
  /** What can be done about it, in words. */
  children?: ReactNode;
  action?: ReactNode;
  dismissLabel?: string;
  onDismiss?: () => void;
}) {
  const { icon, mark } = TONES[tone];
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={`flex min-h-control shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1 text-body ${tone === "danger" ? "order-first" : ""}`}
    >
      <p className="flex min-w-0 flex-1 basis-60 items-start gap-2">
        <span className={`flex h-[1lh] shrink-0 items-center ${mark}`}>
          <Icon name={icon} />
        </span>
        <span className="min-w-0">
          <span className="sr-only">{toneLabel}: </span>
          <span className="font-emphasis">{title}</span>
          {children === undefined ? null : (
            <span className="text-muted-foreground"> {children}</span>
          )}
        </span>
      </p>
      {action}
      {onDismiss && dismissLabel ? (
        <button
          type="button"
          aria-label={dismissLabel}
          title={dismissLabel}
          className={iconButtonClass("ghost")}
          onClick={onDismiss}
        >
          <Icon name="close" />
        </button>
      ) : null}
    </div>
  );
}
