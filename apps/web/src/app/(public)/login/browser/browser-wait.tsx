"use client";

import { Icon } from "@mixto/ui";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import { BROWSER_WAIT_PATH, LOGIN_PATH } from "@/server/auth/paths";

/** How often the window looks whether the person came back. */
const LOOK_EVERY_MS = 1000;

/** Nothing to listen to: whether the code of the screen is running does not change again. */
const never = () => () => {};

export function BrowserWait({
  waiting,
}: {
  /** Null: there is no sign-in under way, or its time ran out. */
  waiting: { target: string; provider: string | null; back: string; callback: string } | null;
}) {
  const t = useTranslations("auth.browser");
  const [gone, setGone] = useState(waiting === null);
  const opened = useRef(false);
  /** The person asked to leave: from then on the screen takes them nowhere else. */
  const leaving = useRef(false);
  const { target, callback } = waiting ?? {};
  /**
   * False in what the server draws. The screen opens the provider by itself, and that cancels a
   * navigation asked for a moment before: its links are offered only once it has.
   */
  const running = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );

  // Before anything can be clicked, also when the screen is not drawn by the server first.
  useLayoutEffect(() => {
    if (target === undefined || callback === undefined || gone) return;
    // The window does not go to other sites: this opens the browser, and the window stays here.
    if (!opened.current) {
      opened.current = true;
      window.location.assign(target);
    }
    let timer: ReturnType<typeof setTimeout>;
    let left = false;
    const look = async () => {
      let status = "waiting";
      try {
        const response = await fetch(BROWSER_WAIT_PATH, { cache: "no-store" });
        if (response.ok) status = (await response.json()).status;
      } catch {
        // The next time.
      }
      if (left || leaving.current) return;
      if (status === "ready") window.location.replace(callback);
      else if (status === "gone") setGone(true);
      else timer = setTimeout(look, LOOK_EVERY_MS);
    };
    timer = setTimeout(look, LOOK_EVERY_MS);
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [target, callback, gone]);

  if (waiting === null || gone) {
    return (
      <div role="alert" className="flex flex-col items-start gap-5">
        <header className="flex flex-col gap-1">
          <h1 className="text-heading font-strong">{t("goneTitle")}</h1>
          <p className="text-body text-muted-foreground">{t("goneBody")}</p>
        </header>
        <Link href={waiting?.back ?? LOGIN_PATH} className={buttonPrimary}>
          {t("startAgain")}
        </Link>
      </div>
    );
  }
  const name = waiting.provider ?? t("generic");
  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-1">
        <h1 className="text-heading font-strong">{t("title")}</h1>
        <p className="text-body text-muted-foreground">{t("body", { name })}</p>
      </header>
      <p role="status" className="flex items-center gap-2.5 text-body">
        <Icon name="spinner" className="size-4 motion-safe:animate-spin" />
        {t("waiting", { name })}
      </p>
      <div className={`flex flex-wrap gap-2${running ? "" : " invisible"}`}>
        <a href={waiting.target} className={buttonSecondary}>
          <span className="min-w-0 truncate">{t("again", { name })}</span>
        </a>
        <Link
          href={waiting.back}
          onClick={() => {
            leaving.current = true;
          }}
          className="inline-flex h-control items-center px-2 text-support text-muted-foreground hover:text-foreground hover:underline"
        >
          {t("leave")}
        </Link>
      </div>
    </div>
  );
}
