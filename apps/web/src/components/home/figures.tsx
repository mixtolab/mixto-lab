"use client";

/**
 * The first figures of the pages of the home (ADR 0306). Each page is asked for its own widget
 * through the door of the viewer, with the values it opens with: the permissions, the cache and the
 * limits are those. One that fails leaves its place empty; the page says why when it is opened.
 */
import type { WidgetFormat, WidgetFormatEnvironment } from "@mixto/widgets";
import {
  type LeadFigure,
  type LeadPoint,
  leadFigures,
  leadTrends,
} from "@mixto/widgets-kit/lead-figures";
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
import type { ViewVariable, ViewWidget } from "@/lib/viewer/model";
import { DATA_PROTOCOL } from "@/lib/viewer/protocol";

export interface LeadFigures {
  readonly widget: string;
  readonly options: unknown;
  readonly count: number;
  readonly trend: boolean;
  readonly period: string | null;
}

export interface Drawing {
  readonly widget: ViewWidget;
  readonly variables: readonly ViewVariable[];
}

export interface Lead {
  readonly versionId: string;
  readonly figures: LeadFigures | null;
  readonly drawing: Drawing | null;
}

interface Dates {
  readonly from: string;
  readonly to: string;
}

export type PageFigures =
  | { readonly kind: "loading" }
  | { readonly kind: "none" }
  | {
      readonly kind: "ready";
      readonly figures: readonly LeadFigure[];
      /** How each figure is coming along, in the same order. */
      readonly trends: readonly (readonly LeadPoint[])[];
      /** The dates of each side of the comparison, if it is between dates. */
      readonly dates: { readonly current: Dates; readonly against: Dates | null } | null;
    };

const LOADING: PageFigures = { kind: "loading" };
const NONE: PageFigures = { kind: "none" };

const Figures = createContext<{
  of: (pageId: string) => PageFigures;
  ask: (pageIds: readonly string[]) => void;
  /** The same page over the dates it is compared with. */
  before: (pageId: string) => PageFigures;
  askBefore: (pageId: string) => void;
  /** How the workspace writes its values. */
  format: WidgetFormat | null;
}>({ of: () => NONE, ask: () => {}, before: () => NONE, askBefore: () => {}, format: null });

/** The place of a page over the dates it is compared with. */
const past = (pageId: string) => `${pageId} before`;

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

  /** Asks for a page once and leaves its figures under `key`. */
  const load = useCallback(
    (key: string, id: string, variables: Readonly<Record<string, unknown>>) => {
      const { versionId, figures: lead } = leads[id] ?? {};
      if (!versionId || !lead || asked.current.has(key)) return;
      const abort = new AbortController();
      asked.current.set(key, abort);
      const set = (value: PageFigures) => setFound((now) => ({ ...now, [key]: value }));
      let arrived = false;
      void httpDataSource(`/api/w/${encodeURIComponent(slug)}/pages/${encodeURIComponent(id)}/data`)
        .load(
          { protocol: DATA_PROTOCOL, versionId, variables, widgets: [lead.widget] },
          (part) => {
            if (part.status !== "ok") return;
            const { main, extra } = part.data;
            const figures = leadFigures(main, lead.options, format);
            if (figures.length === 0) return;
            arrived = true;
            const periods =
              main.comparison === undefined || "failed" in main.comparison
                ? null
                : main.comparison.periods;
            set({
              kind: "ready",
              figures,
              trends: leadTrends(extra.trend, lead.options, figures.length, format),
              dates:
                periods === null ? null : { current: periods.current, against: periods.comparison },
            });
          },
          abort.signal,
        )
        .then(() => {
          if (!arrived && !abort.signal.aborted) set(NONE);
        });
    },
    [leads, slug, format],
  );

  const ask = useCallback(
    (pageIds: readonly string[]) => {
      for (const id of pageIds) load(id, id, {});
    },
    [load],
  );
  const askBefore = useCallback(
    (id: string) => {
      const now = found[id];
      const lead = leads[id]?.figures;
      if (now?.kind !== "ready" || !now.dates?.against || !lead?.period || !lead.trend) return;
      load(past(id), id, { [lead.period]: { kind: "fixed", ...now.dates.against } });
    },
    [found, leads, load],
  );

  const value = useMemo(
    () => ({
      of: (id: string) => (!leads[id]?.figures ? NONE : (found[id] ?? LOADING)),
      ask,
      before: (id: string) => found[past(id)] ?? NONE,
      askBefore,
      format,
    }),
    [leads, found, ask, askBefore, format],
  );
  return <Figures.Provider value={value}>{children}</Figures.Provider>;
}

/** The figures of these pages; they are asked for the first time someone needs them. */
export function useFigures(pageIds: readonly string[]): (pageId: string) => PageFigures {
  const { of, ask } = useContext(Figures);
  useEffect(() => ask(pageIds), [ask, pageIds]);
  return of;
}

/** The page over the dates it is compared with: asked for only of the one in sight. */
export function useFiguresBefore(pageId: string | null): PageFigures {
  const { before, askBefore } = useContext(Figures);
  useEffect(() => {
    if (pageId !== null) askBefore(pageId);
  }, [askBefore, pageId]);
  return pageId === null ? NONE : before(pageId);
}

export const useFiguresFormat = (): WidgetFormat | null => useContext(Figures).format;
