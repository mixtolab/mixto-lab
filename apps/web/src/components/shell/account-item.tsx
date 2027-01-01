"use client";

import * as Menu from "@radix-ui/react-dropdown-menu";
import { UserRound } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { menuItem } from "./menu-parts";

/**
 * «Tu cuenta», inside the account menu. It leads to the same place as Settings: what is each
 * person's lives there and is not repeated in the menu (ADR 0382).
 */
export function AccountItem({ href }: { href: string }) {
  const t = useTranslations("account");
  return (
    <Menu.Item asChild className={menuItem}>
      <Link href={href}>
        <UserRound aria-hidden className="size-4" />
        <span className="flex-1">{t("title")}</span>
      </Link>
    </Menu.Item>
  );
}
