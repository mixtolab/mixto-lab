import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

/** Where a detail screen goes back to: the address and the name of what is there. */
export interface BackTo {
  href: string;
  label: string;
}

/**
 * The common header of a screen: title, a line that explains it and its actions. A detail screen
 * also sets where it goes back to (`back`) and, if it has one, its icon (`icon`).
 *
 * If there is width, the actions always go beside and it is the title that breaks into lines: that
 * way they do not move depending on what the line below says.
 */
export function PageHeader({
  title,
  subtitle,
  actions,
  back,
  icon,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  back?: BackTo;
  icon?: ReactNode;
}) {
  return (
    <header data-enter="panel" className="@container flex flex-col gap-2">
      {back ? (
        <Link
          href={back.href}
          className="inline-flex max-w-full items-center gap-1.5 self-start text-caption text-muted-foreground hover:underline"
        >
          <ArrowLeft aria-hidden className="size-3.5 shrink-0" />
          {back.label}
        </Link>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-3 @xl:flex-nowrap">
        <div className="flex min-w-0 items-start gap-3 @xl:flex-1 @xl:shrink-0 @xl:basis-64">
          {icon}
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="break-words text-title font-strong">{title}</h1>
            {subtitle ? <p className="text-body text-muted-foreground">{subtitle}</p> : null}
          </div>
        </div>
        {actions ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2 @xl:justify-end">{actions}</div>
        ) : null}
      </div>
    </header>
  );
}
