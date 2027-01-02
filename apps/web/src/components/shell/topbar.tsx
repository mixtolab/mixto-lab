"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { isActive, type NavItem } from "@/lib/nav";
import { pageHref } from "@/lib/page-href";
import type { ShellPage } from "./nav-links";
import { ShellTools } from "./shell-tools";

interface Crumb {
  label: string;
  href?: string | undefined;
}

/** Where the person is: the section and, on a published page, its name. */
function useCrumbs(workspaceSlug: string, items: NavItem[], pages: readonly ShellPage[]): Crumb[] {
  const nav = useTranslations("nav");
  const t = useTranslations("shell");
  const pathname = usePathname();
  const page = pages.find((p) => pathname === pageHref(workspaceSlug, p.slug));
  if (page) return [{ label: t("groups.pages") }, { label: page.name }];
  const section = items.find((item) => isActive(item, pathname));
  if (section) {
    return [
      {
        label: nav(section.label),
        href: pathname === section.href ? undefined : section.href,
      },
    ];
  }
  return [];
}

/** The header of desktop and tablet: where you are, the search box and «Nuevo». */
export function Topbar({
  workspaceSlug,
  items,
  pages,
}: {
  workspaceSlug: string;
  items: NavItem[];
  pages: readonly ShellPage[];
}) {
  const t = useTranslations("shell");
  const crumbs = useCrumbs(workspaceSlug, items, pages);
  return (
    <header className="sticky top-0 layer-nav hidden h-11 items-center gap-2 border-b bg-background px-5 md:flex md:group-has-[[data-full]]/app:hidden md:group-has-[[data-workbench]]/app:hidden">
      <nav aria-label={t("breadcrumb")} className="min-w-0 flex-1">
        <ol className="flex min-w-0 items-center gap-1.5 text-body">
          {crumbs.map((crumb, index) => (
            <li
              key={index === 0 ? "section" : "page"}
              className="flex min-w-0 items-center gap-1.5"
            >
              {index === 0 ? null : (
                <ChevronRight aria-hidden className="size-3.5 text-muted-foreground" />
              )}
              {crumb.href ? (
                <Link href={crumb.href} className="truncate text-muted-foreground hover:underline">
                  {crumb.label}
                </Link>
              ) : (
                <span
                  aria-current={index === crumbs.length - 1 ? "page" : undefined}
                  className={`truncate ${
                    index === crumbs.length - 1 ? "font-emphasis" : "text-muted-foreground"
                  }`}
                >
                  {crumb.label}
                </span>
              )}
            </li>
          ))}
        </ol>
      </nav>
      <ShellTools />
    </header>
  );
}
