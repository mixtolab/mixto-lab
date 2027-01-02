"use client";

/**
 * What the frame of the app offers on every screen: the search box, a newer version and «Nuevo».
 * They go in its header, and a screen that brings a bar of its own puts them there (`ShellTools`),
 * so that there is one line over what is read and not two (ADR 0421).
 */
import { ChevronDown, Plus, Search as SearchIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ComponentType, createContext, type ReactNode, useContext } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import { createComponentLoader } from "@/lib/component-loader";
import { AppUpdate } from "./app-update";
import { LazyMenu, type MenuTriggerProps } from "./lazy-menu";
import type { CreateAction, CreateMenuPanelProps } from "./shell-menus";

const panels = createComponentLoader<
  ComponentType<CreateMenuPanelProps & { trigger: MenuTriggerProps }>
>({ "create-menu": async () => (await import("./shell-menus")).CreateMenuPanel });
const loadCreateMenu = () => panels.load("create-menu");

export interface ShellOffer {
  /** Where the logo leads. */
  readonly home: string;
  readonly actions: readonly CreateAction[];
  /** Opens «Buscar o ir a…». */
  readonly onSearch: () => void;
  readonly mac: boolean;
}

const ShellOfferContext = createContext<ShellOffer | null>(null);

export function ShellOfferProvider({
  offer,
  children,
}: {
  offer: ShellOffer;
  children: ReactNode;
}) {
  return <ShellOfferContext value={offer}>{children}</ShellOfferContext>;
}

/** `null` outside a workspace. */
export const useShellOffer = (): ShellOffer | null => useContext(ShellOfferContext);

/** The search box: a field where there is room, and a button where there is not. */
function SearchButton({ onSearch, mac }: Pick<ShellOffer, "onSearch" | "mac">) {
  const t = useTranslations("shell.search");
  return (
    <button
      type="button"
      onClick={onSearch}
      aria-haspopup="dialog"
      aria-label={t("open")}
      className="flex h-control shrink-0 items-center justify-center gap-2 rounded-theme text-body text-muted-foreground hover:bg-accent max-xl:w-control xl:w-52 xl:border xl:border-border-strong xl:bg-card xl:px-2"
    >
      <SearchIcon aria-hidden className="size-4 shrink-0" />
      <span aria-hidden className="min-w-0 flex-1 truncate text-left max-xl:hidden">
        {t("open")}
      </span>
      <kbd aria-hidden className="font-sans text-caption max-xl:hidden">
        {mac ? t("shortcutMac") : t("shortcut")}
      </kbd>
    </button>
  );
}

/** They read the frame around them: outside a workspace there is nothing to offer. */
export function ShellTools() {
  const t = useTranslations("shell");
  const offer = useShellOffer();
  if (offer === null) return null;
  return (
    <>
      <SearchButton onSearch={offer.onSearch} mac={offer.mac} />
      <div className="contents max-md:hidden">
        <AppUpdate />
        {offer.actions.length === 0 ? null : (
          <LazyMenu
            load={loadCreateMenu}
            panelProps={{ actions: offer.actions }}
            noticePosition="top-full right-0 mt-2"
            trigger={{
              // The same text that is seen: whoever uses voice asks for it by what they read.
              "aria-label": t("create.label"),
              className: `${buttonSecondary} gap-1.5`,
              children: (
                <>
                  <Plus aria-hidden className="size-4" />
                  <span>{t("create.label")}</span>
                  <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
                </>
              ),
            }}
          />
        )}
      </div>
    </>
  );
}
