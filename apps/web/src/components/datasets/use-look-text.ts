"use client";

import type { DatasetColumn } from "@mixto/core";
import type { FormatEnvironment } from "@mixto/core/format";
import { useLocale, useTranslations } from "next-intl";
import { useCallback } from "react";
import type { Look } from "@/lib/dataset-table/looking";
import { sayLook } from "@/lib/dataset-table/say-look";

/** What was chosen of a column, written: its months go in the language of the screen. */
export function useLookText(
  environment: FormatEnvironment,
): (look: Look, column: DatasetColumn) => string {
  const t = useTranslations("datasets.table.looking");
  const range = useTranslations("datasets.table.sketch");
  const words = useLocale();
  const { locale, timeZone, currency } = environment;
  return useCallback(
    (look, column) => {
      const said = sayLook(look, column, { locale, timeZone, currency, words });
      switch (said.kind) {
        case "text":
          return said.text;
        case "range":
          return range("range", { from: said.from, to: said.to });
        case "either":
          return t("either", { one: said.one, other: said.other });
        case "many":
          return t("many", { count: said.count });
      }
    },
    [locale, timeZone, currency, words, t, range],
  );
}
