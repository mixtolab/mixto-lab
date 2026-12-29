"use client";

/**
 * Una celda de la grilla: el marco de un widget y sus estados. El componente del tipo solo dibuja
 * cuando hay algo que dibujar; todo estado (cargando, sin datos, error, sin permiso, incompleto,
 * atrasado) sale del catálogo común (D5). Aquí no se nombra ningún tipo.
 */
import type { ChartSurface } from "@mixto/core";
import type { DataModelNoticeCode } from "@mixto/core/data-model";
import type {
  WidgetEventDetail,
  WidgetFormat,
  WidgetImages,
  WidgetInteractions,
  WidgetResult,
  WidgetViewProps,
} from "@mixto/widgets";
import { ChartSurfaceProvider } from "@mixto/widgets-kit/chart-tokens";
import { useLocale, useTranslations } from "next-intl";
import {
  type ComponentType,
  type ReactNode,
  Suspense,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { buttonSecondary } from "@/components/forms/classes";
import { AppDataState } from "@/components/states/app-data-state";
import type { ComponentLoader } from "@/lib/component-loader";
import { dataView, type WidgetDataState } from "@/lib/viewer/data-state";
import { widgetInteractionView } from "@/lib/viewer/interactions";
import type { ViewVariable, ViewWidget } from "@/lib/viewer/model";
import { DATA_SHAPE_CAUSES, type WidgetFormula } from "@/lib/viewer/protocol";
import { useNearViewport } from "./use-near-viewport";
import { WidgetBoundary } from "./widget-boundary";

/** Los avisos de las cifras que tienen texto. `truncated` sale como los demás datos. */
const DATA_NOTICES = [
  "restricted",
  "measure_not_available",
  "currency_missing",
  "rate_missing",
  "rate_fallback",
  "unmatched_rows",
  "photo_date",
  "photo_missing",
  "source_freshness",
  "empty_operands",
  // Una fórmula con `COMPARED` o `CHANGE` en un widget que no se compara con nada (ADR 0283).
  "comparison_required",
] as const satisfies readonly (DataModelNoticeCode | "comparison_required")[];

export type ViewComponent = ComponentType<WidgetViewProps<ReactNode>>;

type Loaded =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly component: ViewComponent }
  | { readonly kind: "failed" };

/** El componente del tipo, desde que la celda se acerca. `retry` vuelve a pedirlo. */
function useWidgetComponent(
  loader: ComponentLoader<ViewComponent>,
  type: string,
  wanted: boolean,
): { loaded: Loaded; retry: () => void } {
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  // Se pide mientras esté «cargando»: reintentar es volver a ese estado.
  const pending = wanted && loaded.kind === "loading";
  useEffect(() => {
    if (!pending) return;
    let current = true;
    loader.load(type).then(
      (component) => {
        if (current) setLoaded({ kind: "ready", component });
      },
      (error: unknown) => {
        console.error(error);
        if (current) setLoaded({ kind: "failed" });
      },
    );
    return () => {
      current = false;
    };
  }, [loader, type, pending]);
  return { loaded, retry: () => setLoaded({ kind: "loading" }) };
}

export interface WidgetCellProps {
  readonly widget: ViewWidget;
  /** En qué van sus datos; sin datos, `undefined`. */
  readonly data: WidgetDataState | undefined;
  readonly loader: ComponentLoader<ViewComponent>;
  /** Cómo escribe sus valores: los ajustes del espacio. */
  readonly format: WidgetFormat;
  readonly onRetryData: (id: string) => void;
  /** Las variables de la página: el widget solo ve las que nombran sus interacciones. */
  readonly variables: readonly ViewVariable[];
  /** Un evento del widget, con la forma principal que tenía a la vista (ADR 0195). */
  readonly onEmit: (
    widget: ViewWidget,
    event: string,
    detail: WidgetEventDetail,
    result: WidgetResult | null,
  ) => void;
  /** Lo que va en cada área de un contenedor. */
  readonly areas: Readonly<Record<string, ReactNode>>;
  /** Los hijos de un contenedor que no se puede dibujar: se muestran igual, debajo. */
  readonly orphans: ReactNode;
  /** La dirección del propio origen de una imagen de un widget (ADR 0212). */
  readonly imageSource?: ((widget: string, image: string, row?: number) => string) | undefined;
}

/**
 * El fondo de la celda y la superficie que declara a sus gráficos, juntos: un gráfico se dibuja en
 * lienzo y no ve la clase, así que hay que decirle sobre qué fondo va (ADR 0194). Si la celda
 * cambia de fondo, cambian los dos; `widget-cell.test.tsx` mira que digan lo mismo.
 */
export const CELL_SURFACE = "card" satisfies ChartSurface;
/** `break-words` lo heredan los widgets: una cifra larga sin espacios se parte y no se sale. */
export const CELL_CLASS =
  "flex min-w-0 flex-col gap-3 break-words rounded-theme-large border bg-card p-card text-card-foreground";

export function WidgetCell(props: WidgetCellProps) {
  const { widget } = props;
  const ref = useRef<HTMLElement>(null);
  const heading = useId();
  const near = useNearViewport(ref);
  return (
    <section
      ref={ref}
      data-mx-cell={widget.id}
      aria-labelledby={widget.title === null ? undefined : heading}
      className={CELL_CLASS}
    >
      {widget.title === null ? null : (
        <h2 id={heading} className="text-body font-strong">
          {widget.title}
        </h2>
      )}
      <ChartSurfaceProvider surface={CELL_SURFACE}>
        <WidgetBody {...props} near={near} />
      </ChartSurfaceProvider>
    </section>
  );
}

function WidgetBody({
  widget,
  data,
  loader,
  format,
  onRetryData,
  variables,
  onEmit,
  areas,
  orphans,
  imageSource,
  near,
}: WidgetCellProps & { near: boolean }) {
  const t = useTranslations("viewer");
  const locale = useLocale();
  const available = widget.status === "ready";
  const view = widget.hasData ? dataView(data) : null;
  const drawable = available && (view === null || view.instead === null);
  const { loaded, retry } = useWidgetComponent(loader, widget.type, available && near);
  const result = view?.data?.main ?? null;
  const interactions = useMemo<WidgetInteractions>(
    () => ({
      ...widgetInteractionView(widget.interactions, variables),
      emit: (event, detail = {}) => onEmit(widget, event, detail, result),
    }),
    [widget, variables, onEmit, result],
  );
  const images = useMemo<WidgetImages | undefined>(
    () =>
      imageSource === undefined
        ? undefined
        : { src: (image, row) => imageSource(widget.id, image, row) },
    [imageSource, widget.id],
  );
  // El estado ocupa la celda que la grilla le da, no su propio alto (ADR 0182). Con los hijos de un
  // contenedor roto debajo, la celda crece con ellos y el estado vuelve a pedir su alto.
  const fill = orphans === null;

  // Lo que falla del widget mismo no es una falla de sus datos: no lleva ese título.
  const broken = (body: string, onRetry?: () => void) => (
    <AppDataState
      kind="error"
      fill={fill}
      title={t("brokenTitle")}
      body={body}
      {...(onRetry ? { onRetry } : {})}
    />
  );

  // Lo que una cifra tiene de particular (ADR 0246 y 0274) se dice junto a ella.
  const notices = DATA_NOTICES.filter((code) => view?.notices?.includes(code));
  const beside = [
    ...(view?.beside.map((kind) => <AppDataState key={kind} kind={kind} />) ?? []),
    ...notices.map((code) => (
      <p key={code} role="note" className="text-caption text-muted-foreground">
        {t(`notices.${code}`)}
      </p>
    )),
    ...(view?.emptyVariables?.length
      ? [
          <p key="empty_variable" role="note" className="text-caption text-muted-foreground">
            {t("emptyVariables", {
              names: view.emptyVariables
                .map((name) => variables.find((one) => one.name === name)?.label ?? name)
                .join(", "),
            })}
          </p>,
        ]
      : []),
  ];

  // Un contenedor que no se puede dibujar no se lleva a sus hijos.
  const withOrphans = (state: ReactNode) => (
    <>
      {state}
      {orphans}
    </>
  );

  if (!available) {
    return withOrphans(broken(t("unavailable")));
  }
  if (view?.instead === "error" && data?.kind === "error") {
    const stale = data.reason === "stale_page";
    // Volver a pedir lo mismo daría lo mismo: se ofrece cambiar lo pedido, no reintentar.
    const tooMuch =
      data.reason === "too_much_data" ||
      // Lo que cambió mientras se leía sí puede salir bien la próxima vez.
      (data.reason !== "source_changed" &&
        DATA_SHAPE_CAUSES.some((cause) => cause === data.reason));
    return withOrphans(
      <AppDataState
        kind="error"
        fill={fill}
        body={
          data.sourceClass ? t(`sourceErrors.${data.sourceClass}`) : t(`dataErrors.${data.reason}`)
        }
        action={
          tooMuch ? undefined : (
            <button
              type="button"
              className={buttonSecondary}
              onClick={() => (stale ? window.location.reload() : onRetryData(widget.id))}
            >
              {stale ? t("reload") : t("retry")}
            </button>
          )
        }
      />,
    );
  }
  if (view?.instead && view.instead !== "error") {
    return withOrphans(
      <>
        {beside}
        <AppDataState kind={view.instead} fill={fill} />
      </>,
    );
  }
  if (loaded.kind === "failed") {
    return withOrphans(broken(t("loadFailed"), retry));
  }
  if (!drawable || loaded.kind === "loading") {
    return <AppDataState kind="loading" fill />;
  }
  const Drawn = loaded.component;
  return (
    <>
      {beside}
      <WidgetBoundary
        resetKey={view?.data ?? null}
        fallback={(again) => withOrphans(broken(t("crashed"), again))}
      >
        {/* Un componente que se suspende (una carga suya, un dato que espera) queda cargando en su
            celda: sin este límite, React busca el de la ruta y la página entera vuelve a cargando. */}
        <Suspense fallback={<AppDataState kind="loading" fill />}>
          <Drawn
            id={widget.id}
            type={widget.type}
            options={widget.options}
            data={view?.data ?? null}
            locale={locale}
            format={format}
            areas={areas}
            interactions={interactions}
            images={images}
          />
        </Suspense>
      </WidgetBoundary>
      {view?.formulas?.length ? <WidgetFormulas formulas={view.formulas} /> : null}
    </>
  );
}

/** Las fórmulas del widget, cerradas hasta que alguien las quiere leer (ADR 0274). */
export function WidgetFormulas({ formulas }: { readonly formulas: readonly WidgetFormula[] }) {
  const t = useTranslations("viewer");
  return (
    <details className="text-caption text-muted-foreground">
      <summary className="cursor-pointer">{t("formulas")}</summary>
      <dl className="mt-1 flex flex-col gap-2">
        {formulas.map(({ field, text }) => (
          <div key={`${field} ${text}`}>
            <dt className="font-emphasis">{field}</dt>
            <dd>
              <code className="whitespace-pre-wrap break-words">{text}</code>
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
