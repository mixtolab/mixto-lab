"use client";

/**
 * What opens beside the page: the look of a chart, the gallery, the formulas or the versions (ADR
 * 0388). With room it goes at the right; with less, over the data, which are not what is being
 * looked at then; and on a phone it comes up from below.
 */
import { iconButtonClass } from "@mixto/ui";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useRef } from "react";
import { takeFocus } from "@/lib/take-focus";

export function SidePanel({
  label,
  title,
  icon,
  hidden = false,
  wide = false,
  onClose,
  children,
}: {
  /** What the region is called, if the title does not tell it alone. */
  label?: string;
  title: string;
  icon?: ReactNode;
  /** It stays there with what was being filled in, without being seen. */
  hidden?: boolean;
  /** What it shows does not fit in the usual width: a history, a form with several fields. */
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const t = useTranslations("pages.panel");
  // Whoever opens it with the keyboard goes on from here.
  const heading = useRef<HTMLHeadingElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another title is another panel
  useEffect(() => {
    if (!hidden) takeFocus(heading.current);
  }, [title, hidden]);
  return (
    <section
      hidden={hidden}
      aria-label={label ?? title}
      className={`flex min-h-0 min-w-0 flex-col bg-background text-foreground [&[hidden]]:hidden max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:h-[52dvh] max-lg:layer-overlay max-lg:rounded-t-theme-large max-lg:border-t max-lg:shadow-floating md:max-lg:left-13 lg:max-xl:layer-sticky lg:max-xl:col-start-1 lg:max-xl:row-span-2 lg:max-xl:row-start-1 lg:max-xl:border-r xl:col-start-3 xl:row-start-2 xl:border-l ${wide ? "lg:max-xl:w-108 lg:max-xl:shadow-floating xl:w-108" : "xl:w-80"}`}
    >
      <div className="flex h-12 shrink-0 items-center gap-2 border-b md:h-10 pr-2 pl-4">
        {icon}
        <h2
          ref={heading}
          tabIndex={-1}
          className="min-w-0 flex-1 truncate text-body font-strong outline-none"
        >
          {title}
        </h2>
        <button
          type="button"
          aria-label={t("close")}
          title={t("close")}
          className={iconButtonClass("ghost", "small")}
          onClick={onClose}
        >
          <X aria-hidden className="size-4" />
        </button>
      </div>
      <div className="@container relative min-h-0 flex-1 overflow-y-auto overscroll-contain text-body [scrollbar-width:thin]">
        {children}
      </div>
    </section>
  );
}
