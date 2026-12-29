"use client";

import { useLocale } from "next-intl";
import { useEffect, useMemo, useState } from "react";

/**
 * The currencies that can be chosen, with their name in the screen language. The list depends on
 * each engine's language data (the server and the browser can carry different lists), so it is
 * built after mounting. An already saved currency (`saved`) is offered even if it is not there.
 */
export function useCurrencyOptions(
  saved: string | null,
): readonly { code: string; label: string }[] {
  const uiLocale = useLocale();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return useMemo(() => {
    const names = new Intl.DisplayNames([uiLocale], { type: "currency" });
    const list = mounted ? Intl.supportedValuesOf("currency") : [];
    const all = saved && !list.includes(saved) ? [saved, ...list] : list;
    return all.map((code) => ({ code, label: `${code} · ${names.of(code) ?? code}` }));
  }, [uiLocale, mounted, saved]);
}
