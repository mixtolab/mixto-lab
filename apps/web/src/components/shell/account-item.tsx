"use client";

import * as Menu from "@radix-ui/react-dropdown-menu";
import { UserRound } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { menuItem } from "./menu-parts";

/**
 * La cuenta, dentro del menú de la cuenta: contraseña, sesiones abiertas e idioma (ADR 0060).
 * `href` lleva de dónde se viene, para volver al mismo espacio.
 */
export function AccountItem({ href }: { href: string }) {
  const t = useTranslations("shell");
  return (
    <Menu.Item asChild className={menuItem}>
      <Link href={href}>
        <UserRound aria-hidden className="size-4" />
        <span className="flex-1">{t("account")}</span>
      </Link>
    </Menu.Item>
  );
}
