"use client";

import * as Menu from "@radix-ui/react-dropdown-menu";
import { LogOut } from "lucide-react";
import { useTranslations } from "next-intl";
import { SIGN_OUT_FORM_ID } from "./constants";
import { menuItem } from "./menu-parts";

/**
 * Salir, dentro del menú de la cuenta. Envía el formulario de salir que el armazón deja fuera del
 * menú (`SIGN_OUT_FORM_ID`): es un envío normal, no una acción, porque la respuesta tiene que
 * llevar `Clear-Site-Data` (ADR 0058).
 */
export function SignOutItem() {
  const t = useTranslations("auth");
  return (
    <Menu.Item
      className={menuItem}
      onSelect={() => {
        const form = document.getElementById(SIGN_OUT_FORM_ID);
        if (form instanceof HTMLFormElement) form.requestSubmit();
      }}
    >
      <LogOut aria-hidden className="size-4" />
      <span className="flex-1">{t("signOut")}</span>
    </Menu.Item>
  );
}
