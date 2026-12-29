"use client";

/**
 * El visor de una página publicada (ADR 0166): la grilla, los contenedores y, para cada widget,
 * sus datos y su código. Pide los datos de todos los widgets en una sola petición. Al cambiar las
 * variables de la dirección, el servidor vuelve a armar la página y aquí se piden solo los widgets
 * cuyos datos dependen de lo que cambió (ADR 0178).
 */
import type {
  WidgetEventDetail,
  WidgetFormat,
  WidgetFormatEnvironment,
  WidgetResult,
} from "@mixto/widgets";
import { useTranslations } from "next-intl";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageHeader } from "@/components/page-header";
import { AppDataState } from "@/components/states/app-data-state";
import { createComponentLoader } from "@/lib/component-loader";
import { engineLocale } from "@/lib/engine-locale";
import { createDataController, type DataController } from "@/lib/viewer/data-controller";
import { httpDataSource } from "@/lib/viewer/data-source";
import type { PageDataState } from "@/lib/viewer/data-state";
import { resolveEvent } from "@/lib/viewer/interactions";
import type { ViewMaxWidth, ViewPage, ViewWidget } from "@/lib/viewer/model";
import { inReadingOrder } from "@/lib/viewer/reading-order";
import { WIDGET_LOADERS } from "@/widgets-generated/client";
import { usePageStatus } from "./use-page-status";
import { useVariableUrl, VariableBar } from "./variable-bar";
import { type ViewComponent, WidgetCell } from "./widget-cell";

/** El ancho máximo de la página: un tamaño del tema, nunca una medida. */
const MAX_WIDTH: Readonly<Record<ViewMaxWidth, string>> = {
  narrow: "max-w-3xl",
  medium: "max-w-5xl",
  wide: "max-w-7xl",
  full: "max-w-none",
};

/** Cuántos contenedores pueden ir uno dentro de otro antes de dejar de dibujar. */
const MAX_NESTING = 10;

const loader = createComponentLoader<ViewComponent>(WIDGET_LOADERS);

export function PageViewer({
  page,
  dataUrl,
  imagesUrl,
  stateUrl,
  environment,
  pagesPath,
  fallbackLocale,
  actions,
}: {
  page: ViewPage;
  dataUrl: string;
  /** La ruta de las imágenes de la página (ADR 0212). Sin ella, los widgets no muestran imágenes. */
  imagesUrl?: string | undefined;
  /** Donde se guarda la preferencia de quien mira; `null` en la vista previa del editor. */
  stateUrl: string | null;
  /** Solo la vista previa del editor: bajo qué ruta abrir, en otra pestaña, las páginas. */
  pagesPath?: string | undefined;
  /** Los ajustes del espacio con que los widgets escriben sus valores (ADR 0164). */
  environment: WidgetFormatEnvironment;
  /** El idioma del espacio: con él se escribe si el navegador no trae el formato elegido. */
  fallbackLocale: string;
  /** Lo que se puede hacer con la página publicada: van en su encabezado. */
  actions?: ReactNode;
}) {
  const t = useTranslations("viewer");
  const reasons = useTranslations("format.reasons");
  const { locale, timeZone, currency, weekStart } = environment;
  // El mismo objeto mientras no cambien: un componente no vuelve a preparar sus formas.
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
  const [data, setData] = useState<PageDataState>({});
  const controller = useRef<DataController | null>(null);
  const variables = useMemo(
    () => Object.fromEntries(page.variables.map((v) => [v.name, v.value])),
    [page.variables],
  );
  const url = useVariableUrl(page, stateUrl, pagesPath);
  // La dirección de una imagen dice qué widget, qué opción y qué fila, nunca la dirección de la
  // imagen: esa la lee el servidor (ADR 0212). Lleva las variables con que se dibuja, como datos.
  const imageSource = useMemo(() => {
    if (imagesUrl === undefined) return undefined;
    const vars = JSON.stringify(variables);
    return (widget: string, image: string, row?: number) => {
      const query = new URLSearchParams({ version: page.versionId, widget, image });
      if (row !== undefined) query.set("row", String(row));
      if (vars !== "{}") query.set("variables", vars);
      return `${imagesUrl}?${query.toString()}`;
    };
  }, [imagesUrl, page.versionId, variables]);

  useEffect(() => {
    const next = createDataController({
      source: httpDataSource(dataUrl),
      versionId: page.versionId,
      variables: {},
      onChange: setData,
    });
    controller.current = next;
    return () => next.stop();
  }, [dataUrl, page.versionId]);

  // Va después del efecto que crea el controlador: React los corre en este orden. Ese efecto solo
  // se repite si cambia la página, y entonces `page.widgets` también cambia.
  useEffect(() => {
    controller.current?.update(
      variables,
      page.widgets.filter((w) => w.hasData),
    );
  }, [variables, page.widgets]);

  const retry = useCallback((id: string) => controller.current?.request([id]), []);

  const status = usePageStatus(page, data, format);
  const subtitle =
    page.description === null && status === null ? null : (
      <>
        {page.description === null ? null : <span className="block">{page.description}</span>}
        {/* On a phone the line takes two, and both are held: the time arrives with the data. */}
        {status === null ? null : (
          <span className="block min-h-[2lh] sm:min-h-[1lh]">{status}</span>
        )}
      </>
    );

  // Qué hace un evento lo dice el documento, no el widget (ADR 0195). Si abre otra página, solo
  // navega allá, con los valores como quedarían: dos navegaciones seguidas dependerían de su orden.
  // Sobre lo último elegido, no sobre lo que se ve: un segundo evento antes de que llegue la página
  // del primero se arma sobre él (`pending-values.ts`).
  const { apply, open, latest } = url;
  const emit = useCallback(
    (widget: ViewWidget, event: string, detail: WidgetEventDetail, result: WidgetResult | null) => {
      const outcome = resolveEvent({
        interactions: widget.interactions,
        event,
        detail,
        result,
        variables: latest(),
      });
      if (outcome.open) open(outcome.open.slug, outcome.open.pass);
      else if (outcome.missingTarget) open(null, new Map());
      else apply(outcome.changes, outcome.reset);
    },
    [latest, apply, open],
  );

  const children = useMemo(() => {
    const out = new Map<string, ViewWidget[]>();
    for (const widget of page.widgets) {
      const key = widget.parent?.widget ?? "";
      const list = out.get(key);
      if (list) list.push(widget);
      else out.set(key, [widget]);
    }
    return out;
  }, [page.widgets]);

  const grid = (widgets: readonly ViewWidget[], depth: number): ReactNode => (
    <div data-mx-grid="">
      {widgets.map((widget) => {
        const inside = depth < MAX_NESTING ? (children.get(widget.id) ?? []) : [];
        const byArea = new Map<string, ViewWidget[]>();
        for (const child of inside) {
          const area = child.parent?.area ?? "";
          byArea.set(area, [...(byArea.get(area) ?? []), child]);
        }
        const names = widget.areas ?? [...byArea.keys()];
        const areas = Object.fromEntries(
          names.map((name) => [name, grid(inReadingOrder(byArea.get(name) ?? []), depth + 1)]),
        );
        return (
          <WidgetCell
            key={widget.id}
            widget={widget}
            data={data[widget.id]}
            loader={loader}
            format={format}
            onRetryData={retry}
            variables={page.variables}
            onEmit={emit}
            imageSource={imageSource}
            period={page.period ?? null}
            areas={areas}
            orphans={
              inside.length === 0
                ? null
                : Object.entries(areas).map(([n, g]) => <div key={n}>{g}</div>)
            }
          />
        );
      })}
    </div>
  );

  return (
    <article className={`mx-auto flex w-full flex-col gap-4 ${MAX_WIDTH[page.maxWidth]}`}>
      {pagesPath === undefined ? (
        <PageHeader title={page.title} subtitle={subtitle} actions={actions} />
      ) : (
        // Dentro del editor, el título de la pantalla es el suyo: este es uno de segundo nivel.
        <header className="flex flex-col gap-1">
          <h2 className="text-subtitle font-strong">{page.title}</h2>
          {subtitle === null ? null : <p className="text-body text-muted-foreground">{subtitle}</p>}
        </header>
      )}
      <VariableBar page={page} url={url} />
      {page.widgets.length === 0 ? (
        <AppDataState kind="empty" body={t("noWidgets")} />
      ) : (
        grid(children.get("") ?? [], 0)
      )}
    </article>
  );
}
