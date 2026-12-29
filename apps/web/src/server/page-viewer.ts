/**
 * El lado del servidor del visor (ADR 0166): qué página publicada se dibuja y qué se le entrega a
 * quien mira. La puerta de los datos (`openPageData`) es por donde la ruta de datos en lote
 * (tarea 8) tiene que pasar: solo entrega la versión publicada, a quien puede ver la página.
 */
import {
  type Actor,
  AppError,
  PAGE_SLUG_PATTERN,
  type Page,
  type PageVariableValues,
  type PageWidget,
  pageComparisonRuleNames,
  parseVariableValue,
  variableValuesFrom,
  widgetDataVariables,
} from "@mixto/core";
import { type Database, page, workspace } from "@mixto/db";
import { calendarDateIn } from "@mixto/query";
import { type PreparedWidget, preparePageWidgets } from "@mixto/widgets";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type {
  ViewFrame,
  ViewInteraction,
  ViewPage,
  ViewVariable,
  ViewWidget,
} from "@/lib/viewer/model";
import type { WidgetDataPart } from "@/lib/viewer/protocol";
import { resolveVariables, type VariableResolution } from "@/lib/viewer/variables-resolve";
import { defaultValues, visibleWidgets } from "@/lib/viewer/visibility";
import { pagePeriodDates } from "./page-data";
import { getPage, getPageVersion, type PageDeps, type PageTarget } from "./pages";

const notFound = () => new AppError("not_found", "Page not found");

export interface PublishedPage {
  readonly name: string;
  readonly view: ViewPage;
  /** Los datasets y las variables del documento publicado: de aquí lee la ruta de datos. */
  readonly document: Pick<Page, "datasets" | "models" | "variables">;
  /** Los widgets que quien mira puede ver y que piden datos, ya convertidos. */
  readonly dataWidgets: readonly PageWidget[];
  /**
   * Todos los widgets que quien mira puede ver y que se dibujan, con datos o sin ellos. De aquí
   * lee la ruta de imágenes la dirección que escribió el autor (ADR 0212).
   */
  readonly shownWidgets: readonly PageWidget[];
  /** El valor de cada variable de la página con que se dibuja, ya revisado contra su tipo. */
  readonly variables: PageVariableValues;
  /** Lo que lanzó la revisión de algún widget, para el registro. */
  readonly errors: readonly { readonly widget: string; readonly error: unknown }[];
}

export type ViewerResult =
  | ({ readonly kind: "published" } & PublishedPage)
  /** Solo la ve quien edita páginas: para los demás, una sin publicar no existe. */
  | { readonly kind: "unpublished"; readonly name: string }
  /** El documento publicado ya no valida: no hay qué dibujar. */
  | { readonly kind: "broken"; readonly name: string };

/**
 * Las interacciones de un widget como las recibe el navegador (ADR 0195). Una navegación lleva el
 * nombre en la dirección de su destino en vez del id: el navegador no puede armar esa dirección
 * solo. Un destino que no está en `slugs` queda en `null`.
 */
function viewInteractions(
  widget: PageWidget,
  slugs: ReadonlyMap<string, string>,
): ViewInteraction[] {
  return (widget.interactions ?? []).map((action): ViewInteraction => {
    if (action.action === "set_variable") {
      return {
        on: action.on,
        action: action.action,
        variable: action.variable,
        from: action.from?.field ?? null,
      };
    }
    if (action.action === "clear_variables") {
      return { on: action.on, action: action.action, variables: [...action.variables] };
    }
    return {
      on: action.on,
      action: action.action,
      slug: slugs.get(action.page) ?? null,
      pass: action.pass,
    };
  });
}

/**
 * Los nombres en la dirección de las páginas que estos widgets abren: solo las de este espacio y
 * ya publicadas. Una sola consulta, de a lo más tantas páginas como interacciones tiene la página
 * (200 widgets por su tope de interacciones); la corta el plazo de sentencia de la conexión, como
 * a las demás de este archivo.
 */
async function targetSlugs(
  db: Database,
  workspaceId: string,
  widgets: readonly PageWidget[],
): Promise<ReadonlyMap<string, string>> {
  const ids = new Set(
    widgets.flatMap((w) =>
      (w.interactions ?? []).flatMap((a) => (a.action === "open_page" ? [a.page] : [])),
    ),
  );
  if (ids.size === 0) return new Map();
  const rows = await db
    .select({ id: page.id, slug: page.slug })
    .from(page)
    .where(
      and(
        eq(page.workspaceId, workspaceId),
        isNull(page.deletedAt),
        inArray(page.id, [...ids]),
        isNotNull(page.publishedVersionId),
      ),
    );
  return new Map(rows.map((row) => [row.id, row.slug]));
}

/** Si el widget pide datos: a un dataset o a un modelo. */
const hasData = (widget: PageWidget): boolean =>
  widget.data !== undefined || widget.modelData !== undefined;

/**
 * A cell's frame comes from what its type declares, never from its name. Controls go bare (ADR
 * 0292) and containers go plain (ADR 0296): a card never sits inside another one. Anything that
 * cannot be drawn keeps its card, so its error can be read.
 */
export function frameOf(prepared: PreparedWidget): ViewFrame {
  if (prepared.status !== "ready") return "card";
  if (prepared.category === "controls") return "bare";
  return prepared.areas ? "plain" : "card";
}

function viewWidget(prepared: PreparedWidget, slugs: ReadonlyMap<string, string>): ViewWidget {
  const { widget } = prepared;
  const { parent, phone, tablet, desktop } = widget.layout;
  const ready = prepared.status === "ready";
  return {
    id: widget.id,
    type: widget.type,
    title: widget.title ?? null,
    layout: { phone, tablet, desktop },
    parent: parent ? { widget: parent.widget, area: parent.area } : null,
    areas: ready ? (prepared.areas ? [...prepared.areas] : null) : null,
    hasData: ready && hasData(widget),
    status: prepared.status,
    frame: frameOf(prepared),
    options: ready ? prepared.options : null,
    uses: ready ? widgetDataVariables(widget) : [],
    interactions: ready ? viewInteractions(widget, slugs) : [],
  };
}

/** The dates the page is showing today in the workspace's time zone (ADR 0297). */
async function periodOf(
  db: Database,
  workspaceId: string,
  declared: Page["variables"],
  values: PageVariableValues,
) {
  if (!Object.values(declared).some((v) => v.type === "date_range")) return null;
  const [space] = await db
    .select({ timezone: workspace.timezone, weekStart: workspace.weekStart })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (space === undefined) return null;
  return pagePeriodDates(declared, values, {
    today: calendarDateIn(space.timezone, new Date()),
    weekStart: space.weekStart,
  });
}

/** De dónde salen los valores de las variables, según lo que dice la versión publicada. */
export type VariableResolver = (published: Page) => VariableResolution;

/**
 * Las variables como las recibe el navegador, ordenadas por nombre: el documento se guarda en un
 * `jsonb`, que no conserva el orden de las claves, y la dirección tiene que escribirse siempre igual.
 */
function viewVariables(declared: Page["variables"], values: PageVariableValues): ViewVariable[] {
  const defaults = defaultValues(declared);
  return Object.entries(declared)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, variable]) => ({
      name,
      label: variable.label ?? name,
      value: values[name] ?? null,
      default: defaults[name] ?? null,
      remember: variable.remember === true,
      type: variable.type,
      itemType: variable.type === "list" ? variable.itemType : null,
      choices:
        variable.type === "field"
          ? variable.choices.map((c) => ({ field: c.field, label: c.label ?? c.field }))
          : [],
    }));
}

/**
 * La página `target` para dibujarla, con los valores que `resolve` saca de la dirección web y la
 * preferencia (sin él, los de la página). `getPage` es quien decide si la persona la puede ver: lanza
 * `not_found` para quien no es del espacio, no tiene `page.view` o pregunta por una sin publicar
 * sin poder editarla.
 */
export async function loadViewerPage(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget,
  resolve: VariableResolver = resolveVariables,
): Promise<ViewerResult> {
  const found = await getPage(deps, actor, target);
  if (!found.published || !found.document) return { kind: "unpublished", name: found.name };
  return drawn(deps, target, {
    name: found.name,
    versionId: found.published.versionId,
    document: found.document,
    resolve,
  });
}

/**
 * Una versión guardada, publicada o no, para la vista previa del editor (tarea 21 de F2, ADR 0236).
 * Pide `page.edit` (`getPageVersion`). Sus datos se piden con el permiso de quien mira: el motor
 * exige `query.edit` sobre cada dataset que la versión publicada de la página no declare.
 */
export async function loadDraftPage(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget & { versionId: string },
  resolve: VariableResolver = resolveVariables,
): Promise<ViewerResult> {
  const version = await getPageVersion(deps, actor, target);
  return drawn(deps, target, {
    // Solo para decir qué página no se pudo dibujar. Pedir la ficha exigiría además `page.view`.
    name: typeof version.document.title === "string" ? version.document.title : "",
    versionId: version.id,
    document: version.document,
    resolve,
  });
}

/** De un documento ya leído y autorizado, lo que se dibuja. */
async function drawn(
  deps: PageDeps,
  target: PageTarget,
  source: {
    name: string;
    versionId: string;
    document: Record<string, unknown>;
    resolve: VariableResolver;
  },
): Promise<ViewerResult> {
  const { name, versionId, document, resolve } = source;
  const prepared = preparePageWidgets(document, deps.widgets);
  if (!prepared.ok) return { kind: "broken", name };
  const declared = prepared.page.variables;
  const { values, rejected, unknown } = resolve(prepared.page);
  const visible = visibleWidgets(prepared.page.widgets, values);
  const shown = prepared.widgets.filter((w) => visible.has(w.widget.id));
  const slugs = await targetSlugs(
    deps.db,
    target.workspaceId,
    shown.flatMap((w) => (w.status === "ready" ? [w.widget] : [])),
  );
  const period = await periodOf(deps.db, target.workspaceId, declared, values);
  return {
    kind: "published",
    name,
    document: {
      datasets: prepared.page.datasets,
      models: prepared.page.models,
      variables: prepared.page.variables,
    },
    view: {
      id: target.pageId,
      versionId,
      title: prepared.page.title,
      description: prepared.page.description ?? null,
      maxWidth: prepared.page.settings?.maxWidth ?? "full",
      widgets: shown.map((w) => viewWidget(w, slugs)),
      variables: viewVariables(declared, values),
      period,
      rejected: [...rejected].sort().map((name) => declared[name]?.label ?? name),
      unknownVariables: unknown,
    },
    dataWidgets: shown.flatMap((w) =>
      w.status === "ready" && hasData(w.widget) ? [w.widget] : [],
    ),
    shownWidgets: shown.flatMap((w) => (w.status === "ready" ? [w.widget] : [])),
    variables: values,
    errors: prepared.errors,
  };
}

/** La página del espacio con esa dirección corta. No dice si quien pregunta la puede ver. */
export async function findPageIdBySlug(
  db: Database,
  workspaceId: string,
  slug: string,
): Promise<string> {
  if (!PAGE_SLUG_PATTERN.test(slug)) throw notFound();
  const [row] = await db
    .select({ id: page.id })
    .from(page)
    .where(and(eq(page.workspaceId, workspaceId), eq(page.slug, slug), isNull(page.deletedAt)))
    .limit(1);
  if (!row) throw notFound();
  return row.id;
}

// ── La puerta de los datos ─────────────────────────────────────────────────────────────

export interface DataAsk {
  readonly versionId: string;
  readonly widgets: readonly string[];
  /** Los valores con que el visor dibuja. Llegan del navegador: no se confía en ellos. */
  readonly variables?: Readonly<Record<string, unknown>>;
  /**
   * Rechazar, en vez de volver al valor por defecto, una variable que la versión publicada no
   * declara o un valor que no calza con su tipo (ADR 0185). Lo pide la ruta de datos: lo que
   * manda el visor ya salió revisado de esta misma página, así que uno que no calza es un pedido
   * armado a mano o de una versión vieja, y entregarle los datos de otra vista sin decirlo
   * engañaría. Una variable que falta vale su valor por defecto, como siempre.
   */
  readonly strict?: boolean | undefined;
  /**
   * Aceptar también un widget que no pide datos. Lo pide la ruta de imágenes: la dirección que
   * escribió el autor está en las opciones, no en los datos (ADR 0212). La ruta de datos no lo pone.
   */
  readonly withoutData?: boolean | undefined;
}

/**
 * El `validation_failed` que corresponde si `given` nombra una variable que la página no declara
 * (`unknown_variable`) o le da a una un valor que no calza (`invalid_variable_value`), con el nombre
 * de la primera en orden alfabético; `null` si todo calza. La revisión es la misma que la de
 * `variableValuesFrom` (`parseVariableValue`, con las reglas que la página nombra): no hay una
 * segunda lista de lo que vale. Devuelve el error en vez de lanzarlo para que quien la llama lo
 * lance en su turno: después del `409` de versión (revisión, ADR 0185).
 */
/** Lo más largo que un rechazo repite del nombre de una variable que la página no declara. */
const VARIABLE_NAME_SHOWN = 64;

export function variablesMisfit(
  published: Pick<Page, "variables" | "widgets">,
  given: unknown,
): AppError | null {
  if (given === undefined) return null;
  if (given === null || typeof given !== "object" || Array.isArray(given)) {
    return new AppError("validation_failed", "The variables are not an object", {
      details: { reason: "invalid_variables" },
    });
  }
  const rules = new Set(pageComparisonRuleNames(published));
  for (const name of Object.keys(given).sort()) {
    const declared = Object.hasOwn(published.variables, name)
      ? published.variables[name]
      : undefined;
    if (declared === undefined) {
      // Solo un trozo del nombre: el que no declara la página puede venir de cualquier largo.
      return new AppError("validation_failed", "The page does not declare that variable", {
        details: { reason: "unknown_variable", name: name.slice(0, VARIABLE_NAME_SHOWN) },
      });
    }
    const raw: unknown = Reflect.get(given, name);
    if (!parseVariableValue(declared, raw, rules).ok) {
      return new AppError("validation_failed", "The value does not fit the variable", {
        details: { reason: "invalid_variable_value", name },
      });
    }
  }
  return null;
}

export interface OpenPageData {
  readonly page: PublishedPage;
  /** Los widgets pedidos, con su enlace leído del documento publicado. */
  readonly widgets: readonly PageWidget[];
}

/**
 * Lo que la ruta de datos puede responder a una petición. Antes de leer un dato:
 * - la persona puede ver la página y está publicada, o `not_found` (también quien la edita pide
 *   los datos de la publicada, nunca de un borrador);
 * - `versionId` es la publicada ahora, o `conflict` con `stale_page_version`;
 * - cada widget pedido es de esa versión, lleva datos y la persona lo ve con esos valores, o
 *   `validation_failed` con `unknown_widget` (uno que no existe y uno que no ve no se distinguen).
 *
 * De `ask.variables` solo salen las variables que declara la versión publicada, cada una revisada
 * contra su tipo; la que falta o no calza vale su valor por defecto (ADR 0178). Con `ask.strict`,
 * la que no está declarada o no calza se rechaza (ADR 0185). Quien calcula los datos usa
 * `page.variables`, nunca lo que llegó.
 */
export function openPageData(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget,
  ask: DataAsk,
): Promise<OpenPageData> {
  return openData((resolve) => loadViewerPage(deps, actor, target, resolve), ask);
}

/**
 * La puerta de la vista previa (ADR 0236): lo mismo que `openPageData`, sobre la versión guardada
 * `target.versionId` y solo para quien edita páginas. Los enlaces salen de esa versión, nunca de lo
 * que mande el navegador.
 */
export function openDraftData(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget & { versionId: string },
  ask: DataAsk,
): Promise<OpenPageData> {
  return openData((resolve) => loadDraftPage(deps, actor, target, resolve), ask);
}

async function openData(
  load: (resolve: VariableResolver) => Promise<ViewerResult>,
  ask: DataAsk,
): Promise<OpenPageData> {
  // La revisión estricta se hace con la versión que se leyó, pero se lanza después de mirar la
  // versión: un pedido de una versión vieja trae las variables de esa versión, y lo que le toca es
  // el `409` (el visor recarga la página), no un rechazo de la variable (revisión, ADR 0185).
  let misfit: AppError | null = null;
  const loaded = await load((published) => {
    if (ask.strict === true) misfit = variablesMisfit(published, ask.variables);
    return {
      values: variableValuesFrom(published, ask.variables ?? {}),
      rejected: [],
      unknown: false,
    };
  });
  if (loaded.kind !== "published") throw notFound();
  if (loaded.view.versionId !== ask.versionId) {
    throw new AppError("conflict", "The page has a newer published version", {
      details: { reason: "stale_page_version" },
    });
  }
  if (misfit !== null) throw misfit;
  const pool = ask.withoutData === true ? loaded.shownWidgets : loaded.dataWidgets;
  const byId = new Map(pool.map((w) => [w.id, w]));
  const widgets = ask.widgets.map((id) => byId.get(id));
  if (widgets.some((w) => w === undefined) || new Set(ask.widgets).size !== ask.widgets.length) {
    throw new AppError("validation_failed", "The request names a widget it cannot ask for", {
      details: { reason: "unknown_widget" },
    });
  }
  return { page: loaded, widgets: widgets.filter((w): w is PageWidget => w !== undefined) };
}

/** Quien calcula los datos de los widgets de una página ya abierta (tarea 8). */
export type PageDataProvider = (open: OpenPageData) => AsyncIterable<WidgetDataPart>;

/**
 * Las partes de una petición de datos: pasa por la puerta y solo deja salir las de los widgets que
 * se pidieron. La ruta de la tarea 8 las escribe con `encodePart`.
 */
export async function servePageData(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget,
  ask: DataAsk,
  provide: PageDataProvider,
): Promise<AsyncIterable<WidgetDataPart>> {
  // Fuera del generador: lo que la puerta rechaza se lanza antes de empezar a responder.
  return partsOf(await openPageData(deps, actor, target, ask), provide);
}

/** Como `servePageData`, para la vista previa de una versión guardada. */
export async function serveDraftData(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget & { versionId: string },
  ask: DataAsk,
  provide: PageDataProvider,
): Promise<AsyncIterable<WidgetDataPart>> {
  return partsOf(await openDraftData(deps, actor, target, ask), provide);
}

/** Solo salen las partes de los widgets pedidos. */
function partsOf(open: OpenPageData, provide: PageDataProvider): AsyncIterable<WidgetDataPart> {
  const asked = new Set(open.widgets.map((w) => w.id));
  return (async function* () {
    for await (const part of provide(open)) if (asked.has(part.widget)) yield part;
  })();
}
