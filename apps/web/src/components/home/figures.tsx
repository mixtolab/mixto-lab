"use client";

/**
 * The first figures of the pages of the home (ADR 0306). Each page is asked for its own widget
 * through the door of the viewer, with the values it opens with: the permissions, the cache and the
 * limits are those. One that fails leaves its place empty; the page says why when it is opened.
 */
import type { WidgetFormat, WidgetFormatEnvironment } from "@mixto/widgets";
import { type LeadFigure, leadFigures } from "@mixto/widgets-kit/lead-figures";
import { useTranslations } from "next-intl";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { engineLocale } from "@/lib/engine-locale";
import { httpDataSource } from "@/lib/viewer/data-source";
import { DATA_PROTOCOL } from "@/lib/viewer/protocol";

export interface Lead {
  readonly versionId: string;
  readonly widget: string;
  readonly options: unknown;
  readonly count: number;
}

export type PageFigures =
  | { readonly kind: "loading" }
  | { readonly kind: "none" }
  | {
      readonly kind: "ready";
      readonly figures: readonly LeadFigure[];
      /** The other side of the comparison, if it is between dates. */
      readonly against: { readonly from: string; readonly to: string } | null;
      /** When its data were read from their source. */
      readonly asOf: string | null;
    };

const LOADING: PageFigures = { kind: "loading" };
const NONE: PageFigures = { kind: "none" };

const Figures = createContext<{
  of: (pageId: string) => PageFigures;
  ask: (pageIds: readonly string[]) => void;
}>({ of: () => NONE, ask: () => {} });

export function FiguresProvider({
  slug,
  leads,
  environment,
  fallbackLocale,
  children,
}: {
  slug: string;
  leads: Readonly<Record<string, Lead>>;
  environment: WidgetFormatEnvironment;
  fallbackLocale: string;
  children: ReactNode;
}) {
  const reasons = useTranslations("format.reasons");
  const [found, setFound] = useState<Readonly<Record<string, PageFigures>>>({});
  const asked = useRef(new Map<string, AbortController>());
  const { locale, timeZone, currency, weekStart } = environment;
  const format = useMemo<WidgetFormat>(
    () => ({
      environment: {
        locale: engineLocale(locale, fallbackLocale),
        timeZone,
        currency,
        weekStart,
        language: fallbackLocale,
      },
      reasonText: (reason) => reasons(reason),
    }),
    [locale, fallbackLocale, timeZone, currency, weekStart, reasons],
  );

  useEffect(() => {
    const open = asked.current;
    return () => {
      for (const one of open.values()) one.abort();
      open.clear();
    };
  }, []);

  const ask = useCallback(
    (pageIds: readonly string[]) => {
      for (const id of pageIds) {
        const lead = leads[id];
        if (lead === undefined || asked.current.has(id)) continue;
        const abort = new AbortController();
        asked.current.set(id, abort);
        const set = (value: PageFigures) => setFound((now) => ({ ...now, [id]: value }));
        let arrived = false;
        void httpDataSource(
          `/api/w/${encodeURIComponent(slug)}/pages/${encodeURIComponent(id)}/data`,
        )
          .load(
            {
              protocol: DATA_PROTOCOL,
              versionId: lead.versionId,
              variables: {},
              widgets: [lead.widget],
            },
            (part) => {
              if (part.status !== "ok") return;
              const figures = leadFigures(part.data.main, lead.options, format);
              if (figures.length === 0) return;
              arrived = true;
              const comparison = part.data.main.comparison;
              set({
                kind: "ready",
                figures,
                against:
                  comparison === undefined || "failed" in comparison
                    ? null
                    : (comparison.periods?.comparison ?? null),
                asOf: part.asOf ?? null,
              });
            },
            abort.signal,
          )
          .then(() => {
            if (!arrived && !abort.signal.aborted) set(NONE);
          });
      }
    },
    [leads, slug, format],
  );

  const value = useMemo(
    () => ({
      of: (id: string) => (leads[id] === undefined ? NONE : (found[id] ?? LOADING)),
      ask,
    }),
    [leads, found, ask],
  );
  return <Figures.Provider value={value}>{children}</Figures.Provider>;
}

/** The figures of these pages; they are asked for the first time someone needs them. */
export function useFigures(pageIds: readonly string[]): (pageId: string) => PageFigures {
  const { of, ask } = useContext(Figures);
  useEffect(() => ask(pageIds), [ask, pageIds]);
  return of;
}
