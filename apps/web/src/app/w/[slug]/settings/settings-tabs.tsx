"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { tabItemClass } from "@/components/tabs";

/** Pestañas de ajustes. En teléfono se deslizan de lado en vez de apilarse. */
export function SettingsTabs({
  tabs,
}: {
  tabs: { id: "general" | "members" | "appearance" | "agents" | "audit"; href: string }[];
}) {
  const t = useTranslations("settings");
  const pathname = usePathname();
  return (
    <nav aria-label={t("tabs")} className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
      <ul className="flex min-w-max gap-1 border-b">
        {tabs.map((tab) => {
          const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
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
