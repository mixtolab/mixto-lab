"use client";

import { useLocale } from "next-intl";
import { useEffect, useMemo, useState } from "react";

/**
 * Las monedas que se pueden elegir, con su nombre en el idioma de la pantalla. La lista depende de
 * los datos de idioma de cada motor (el servidor y el navegador pueden traer listas distintas), así
 * que se arma después de montar. Una moneda ya guardada (`saved`) se ofrece aunque no esté.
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
