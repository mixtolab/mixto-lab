"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { tabItemClass, useSlidingMark } from "@/components/tabs";

/** Settings tabs. On a phone they slide sideways instead of stacking. */
export function SettingsTabs({
  tabs,
}: {
  tabs: { id: "general" | "members" | "appearance" | "agents" | "audit"; href: string }[];
}) {
  const t = useTranslations("settings");
  const pathname = usePathname();
  const isActive = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  const bar = useSlidingMark<HTMLUListElement>(tabs.find((tab) => isActive(tab.href))?.id);
  return (
    <nav aria-label={t("tabs")} className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
      <ul ref={bar} className="flex min-w-max gap-1 border-b">
        {tabs.map((tab) => {
          const active = isActive(tab.href);
          return (
            <li key={tab.id}>
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={tabItemClass(active)}
              >
                {t(`${tab.id}.title`)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
