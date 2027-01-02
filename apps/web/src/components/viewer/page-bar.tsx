"use client";

/**
 * The bar of a published page (ADR 0421): which one it is, what its figures are of and what can be
 * done, in one line that also carries the tools of the app. It takes the place of the header of the
 * frame (`data-own-bar`), which said the same name a second time.
 */
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Logo } from "@/components/logo";
import { ShellTools, useShellOffer } from "@/components/shell/shell-tools";

export function PageBar({
  title,
  mark,
  status,
  reset,
  actions,
}: {
  title: string;
  /** What goes right after the name: whether it is one of the favorites. */
  mark?: ReactNode;
  /** The period and how fresh the data are. */
  status: string | null;
  /** The way back to the values of the page, when someone changed them. */
  reset: ReactNode;
  actions?: ReactNode;
}) {
  const t = useTranslations("shell.groups");
  const home = useShellOffer()?.home;
  return (
    <header className="sticky top-0 layer-nav flex flex-wrap items-center gap-x-2 border-b bg-background px-4 md:flex-nowrap md:px-5">
      {home === undefined ? null : (
        <Link href={home} className="flex h-touch items-center rounded-theme md:hidden">
          <Logo variant="symbol" className="h-6" />
        </Link>
      )}
      <span className="flex shrink-0 items-center gap-1.5 text-body text-muted-foreground max-xl:hidden">
        {t("pages")}
        <ChevronRight aria-hidden className="size-3.5" />
      </span>
      <h1
        title={title}
        className="flex h-12 min-w-0 items-center text-body-large font-strong max-md:flex-1 md:h-11"
      >
        <span className="truncate">{title}</span>
      </h1>
      {mark}
      {status === null ? null : (
        // Its line is there from the first paint: the time arrives with the data. On a phone it goes
        // under the name.
        <div className="flex h-6 min-w-0 items-center gap-2 text-caption max-md:order-last max-md:basis-full md:flex-1">
          <p
            className="numeric min-w-0 truncate text-muted-foreground first-letter:uppercase"
            title={status.trim()}
          >
            {status}
          </p>
          {reset}
        </div>
      )}
      <div className="flex shrink-0 items-center gap-2 md:ml-auto">
        <ShellTools tight />
        {actions}
      </div>
    </header>
  );
}
