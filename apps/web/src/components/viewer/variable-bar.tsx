"use client";

/**
 * The page variables in the web address and what has to be said about them (ADR 0178).
 *
 * On opening, the address is completed with all the variables, without reloading: what is copied
 * from the browser bar reproduces what is seen. Changing a variable is navigating to the address
 * with the new value, so the back button goes back to the previous one. The server builds the page
 * again with what the address says. The controls that choose a value belong to task 17: they use
 * `change`.
 */
import type { PageVariableValue } from "@mixto/core";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import type { ViewPage, ViewVariable } from "@/lib/viewer/model";
import { createPendingValues } from "@/lib/viewer/pending-values";
import { createPreferenceSaver, sendPreference } from "@/lib/viewer/preference-saver";
import {
  changeSearch,
  isVariableParam,
  type PassValue,
  passSearch,
  sameValue,
  variableSearch,
} from "@/lib/viewer/variables-url";

export interface VariableUrl {
  /** The variables whose value does not fit in the address. */
  readonly omitted: readonly string[];
  /** Those that could not be changed because their new value does not fit. */
  readonly blocked: readonly string[];
  /** Whether the last thing chosen could not be remembered. */
  readonly notSaved: boolean;
  /**
   * Whether the last page one wanted to open did not open: it is not there, or its address does not
   * fit.
   */
  readonly notOpened: boolean;
  /**
   * The person chooses these values: it navigates to the page with them and remembers those of the
   * variables that are remembered. It changes nothing if some does not fit in the address.
   */
  change(changes: ReadonlyMap<string, PageVariableValue>): void;
  /**
   * What a widget event does (ADR 0195): it chooses some values and returns other variables to the
   * page value, in a single navigation. Those that return stop being remembered.
   */
  apply(changes: ReadonlyMap<string, PageVariableValue>, back: readonly string[]): void;
  /**
   * Opens another page of the workspace with these values. `slug` is `null` if the page is not
   * there.
   */
  open(slug: string | null, pass: ReadonlyMap<string, PassValue>): void;
  /**
   * The variables with the last thing the person chose, even if the server has not yet drawn the page
   * with it (`pending-values.ts`). An event is resolved over this, not over what is seen.
   */
  latest(): readonly ViewVariable[];
  /** Returns everything to the page value and stops remembering what the person chose. */
  reset(): void;
}

export function useVariableUrl(
  page: ViewPage,
  /** Where what was chosen is remembered; `null` (the editor preview): it is not remembered. */
  stateUrl: string | null,
  /**
   * The editor preview gives it: the other pages live there, and they open in another tab. Without
   * it, next to the current address and in this same one.
   */
  pagesPath?: string,
): VariableUrl {
  const router = useRouter();
  const pathname = usePathname();
  const shared = stateUrl !== null;
  const [omitted, setOmitted] = useState<readonly string[]>([]);
  const [blocked, setBlocked] = useState<readonly string[]>([]);
  const [notSaved, setNotSaved] = useState(false);
  const [notOpened, setNotOpened] = useState(false);
  const [pending] = useState(createPendingValues);
  const saver = useMemo(
    () =>
      createPreferenceSaver(
        stateUrl === null ? async () => true : sendPreference(stateUrl, page.versionId),
        (saved) => setNotSaved(!saved),
      ),
    [stateUrl, page.versionId],
  );

  // Each new page from the server brings its own `page.variables`: this effect runs once per page
  // that arrives.
  useEffect(() => {
    const current = window.location.search;
    // What is pending is released only if this is the page of the last navigation: that of an
    // earlier one arriving before does not overwrite it. It goes before touching the address, with
    // which the server drew.
    pending.rendered(current);
    // Without variables, neither in the page nor in the address, the address is not touched.
    const named = [...new URLSearchParams(current).keys()].some(isVariableParam);
    if (page.variables.length === 0 && !named) return;
    const canonical = variableSearch(page.variables, current);
    setOmitted(canonical.omitted);
    setBlocked([]);
    if (canonical.search === current) return;
    // The address says every value so that it can be shared, and the editor's is not. There it would
    // also be in the way: Next does not learn what is written here, so the refresh after each save
    // brings another address than the one it remembers. It asks again, and at the second time in a
    // row it loads the whole page and what was being filled in is lost.
    if (!shared) return;
    let stale = false;
    // Next intercepts `history.replaceState` in an effect of the router, which is a parent of this
    // one. If both are mounted in the same paint, this one runs before: the call would erase the
    // state Next saves in that entry, and the back button would do nothing on returning to it.
    // Today the viewer hydrates afterwards, because of the `Suspense` of `loading.tsx`; the
    // microtask makes it not depend on that, because React runs all the effects of a paint in a row
    // (ADR 0178).
    queueMicrotask(() => {
      if (stale || window.location.search !== current) return;
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${canonical.search}${window.location.hash}`,
      );
    });
    return () => {
      stale = true;
    };
  }, [page.variables, pending, shared]);

  // Back and forward are ruled by the history entry, not by what is pending.
  useEffect(() => {
    const forget = () => pending.forget();
    window.addEventListener("popstate", forget);
    return () => window.removeEventListener("popstate", forget);
  }, [pending]);

  const latest = useCallback(() => pending.over(page.variables), [page.variables, pending]);

  /**
   * Navigates to the page with these values; `false` if they do not fit in the address. It does not
   * let it grow: a change that would take another variable out of the address is not applied either
   * (`changeSearch`).
   */
  const go = useCallback(
    (changes: ReadonlyMap<string, PageVariableValue>): boolean => {
      const now = latest();
      const target = changeSearch(now, changes, window.location.search);
      setBlocked(target.ok ? [] : [...changes.keys()].sort());
      setNotOpened(false);
      if (!target.ok) return false;
      const values = new Map(now.map((v) => [v.name, v.value]));
      for (const [name, value] of changes) values.set(name, value);
      pending.navigated(target.search, values);
      router.push(`${pathname}${target.search}`, { scroll: false });
      return true;
    },
    [latest, pending, pathname, router],
  );

  const apply = useCallback(
    (changes: ReadonlyMap<string, PageVariableValue>, back: readonly string[]) => {
      const now = latest();
      const wanted = new Map(changes);
      for (const v of now) if (back.includes(v.name)) wanted.set(v.name, v.default);
      const moved = new Map(
        [...wanted].filter(([name, value]) =>
          now.some((v) => v.name === name && !sameValue(v.value, value)),
        ),
      );
      if (moved.size > 0 && !go(moved)) return;
      const remembered = (name: string) =>
        page.variables.some((v) => v.name === name && v.remember);
      const kept = [...changes].filter(([name]) => remembered(name));
      const forget = back.filter(remembered);
      if (kept.length > 0 || forget.length > 0) {
        saver.save({ changes: Object.fromEntries(kept), forget });
      }
    },
    [go, saver, page.variables, latest],
  );

  const change = useCallback(
    (changes: ReadonlyMap<string, PageVariableValue>) => apply(changes, []),
    [apply],
  );

  const open = useCallback(
    (slug: string | null, pass: ReadonlyMap<string, PassValue>) => {
      const target = slug === null ? null : passSearch(pass);
      setNotOpened(!target?.ok);
      if (slug === null || !target?.ok) return;
      // From the editor preview it opens in another tab: leaving this one would lose what was
      // written.
      if (pagesPath !== undefined) {
        window.open(
          `${pagesPath}${encodeURIComponent(slug)}${target.search}`,
          "_blank",
          "noopener",
        );
        return;
      }
      // The other page lives next to this one: same workspace, another name at the end.
      const base = pathname.slice(0, pathname.lastIndexOf("/") + 1);
      router.push(`${base}${encodeURIComponent(slug)}${target.search}`);
    },
    [pathname, pagesPath, router],
  );

  const reset = useCallback(() => {
    // The page values always fit: in the worst case they travel as «that of the page».
    if (!go(new Map(page.variables.map((v) => [v.name, v.default])))) return;
    saver.save({
      changes: {},
      forget: page.variables.filter((v) => v.remember).map((v) => v.name),
    });
  }, [go, saver, page.variables]);

  return { omitted, blocked, notSaved, notOpened, change, apply, open, reset, latest };
}

/** Whether some variable no longer has the value the page gives it. */
const isChanged = (page: ViewPage) => page.variables.some((v) => !sameValue(v.value, v.default));

/**
 * The return to the page values, at the end of the line that says its period: that line is already
 * there, so choosing something does not push down what was just touched (ADR 0311). On a phone the
 * line holds two, and this is the second.
 */
export function ResetValues({ page, url }: { page: ViewPage; url: VariableUrl }) {
  const t = useTranslations("viewer.variables");
  if (!isChanged(page)) return null;
  return (
    <>
      <span aria-hidden className="max-sm:hidden">
        {" · "}
      </span>
      <button
        type="button"
        onClick={url.reset}
        className="relative font-emphasis text-foreground underline-offset-4 after:absolute after:-inset-1 hover:underline max-sm:block"
      >
        {t("reset")}
      </button>
    </>
  );
}

/**
 * The notices about the variables. `withReset`: also the return to the page values, on a page
 * without the line that carries it.
 */
export function VariableBar({
  page,
  url,
  withReset,
}: {
  page: ViewPage;
  url: VariableUrl;
  withReset: boolean;
}) {
  const t = useTranslations("viewer.variables");
  const labels = (names: readonly string[]) =>
    names.map((name) => page.variables.find((v) => v.name === name)?.label ?? name).join(", ");
  const notices = [
    page.rejected.length > 0 ? t("rejected", { names: page.rejected.join(", ") }) : null,
    page.unknownVariables ? t("unknown") : null,
    url.omitted.length > 0 ? t("omitted", { names: labels(url.omitted) }) : null,
    url.blocked.length > 0 ? t("blocked", { names: labels(url.blocked) }) : null,
    url.notSaved ? t("notSaved") : null,
    url.notOpened ? t("notOpened") : null,
  ].filter((text) => text !== null);
  const back = withReset && isChanged(page);
  if (notices.length === 0 && !back) return null;
  return (
    <div data-mx-variables="" className="flex flex-wrap items-center gap-3">
      {notices.length === 0 ? null : (
        <div
          role="status"
          className="flex w-full flex-col gap-1 rounded-theme border bg-muted p-card"
        >
          {notices.map((text) => (
            <p key={text}>{text}</p>
          ))}
        </div>
      )}
      {back ? (
        <button type="button" className={buttonSecondary} onClick={url.reset}>
          {t("reset")}
        </button>
      ) : null}
    </div>
  );
}
