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
import { useAppleKeys } from "@/lib/keyboard";
import { AppUpdate } from "./app-update";
import { LazyMenu, type MenuTriggerProps } from "./lazy-menu";
import type { CreateAction, CreateMenuPanelProps } from "./shell-menus";

const panels = createComponentLoader<
  ComponentType<CreateMenuPanelProps & { trigger: MenuTriggerProps }>
>({ "create-menu": async () => (await import("./shell-menus")).CreateMenuPanel });
const loadCreateMenu = () => panels.load("create-menu");

/**
 * It has to be the same from the first paint on: what arrives in parts from the server is not
 * hydrated yet then, and when what is over it changes, React throws it away and draws it again.
 */
export interface ShellOffer {
  /** Where the logo leads. */
  readonly home: string;
  readonly actions: readonly CreateAction[];
  /** Opens «Buscar o ir a…». */
  readonly onSearch: () => void;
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
function SearchButton({ onSearch, tight }: { onSearch: () => void; tight: boolean }) {
  const t = useTranslations("shell.search");
  const apple = useAppleKeys();
  const narrow = tight ? "max-[90rem]:hidden" : "max-xl:hidden";
  return (
    <button
      type="button"
      onClick={onSearch}
      aria-haspopup="dialog"
      aria-label={t("open")}
      className={`flex h-control shrink-0 items-center justify-center gap-2 rounded-theme text-body text-muted-foreground hover:bg-accent ${
        tight
          ? "max-[90rem]:w-control min-[90rem]:w-52 min-[90rem]:border min-[90rem]:border-border-strong min-[90rem]:bg-card min-[90rem]:px-2"
          : "max-xl:w-control xl:w-52 xl:border xl:border-border-strong xl:bg-card xl:px-2"
      }`}
    >
      <SearchIcon aria-hidden className="size-4 shrink-0" />
      <span aria-hidden className={`min-w-0 flex-1 truncate text-left ${narrow}`}>
        {t("open")}
      </span>
      <kbd aria-hidden className={`font-sans text-caption ${narrow}`}>
        {apple ? t("shortcutMac") : t("shortcut")}
      </kbd>
    </button>
  );
}

/**
 * They read the frame around them: outside a workspace there is nothing to offer. `tight`, in a bar
 * that also says something of its own: they leave it the room first.
 */
export function ShellTools({ tight = false }: { tight?: boolean }) {
  const t = useTranslations("shell");
  const offer = useShellOffer();
  if (offer === null) return null;
  return (
    <>
      <SearchButton onSearch={offer.onSearch} tight={tight} />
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
                  <span className={tight ? "max-lg:hidden" : undefined}>{t("create.label")}</span>
                  <ChevronDown
                    aria-hidden
                    className={`size-3.5 text-muted-foreground ${tight ? "max-lg:hidden" : ""}`}
                  />
                </>
              ),
            }}
          />
        )}
      </div>
    </>
  );
}
