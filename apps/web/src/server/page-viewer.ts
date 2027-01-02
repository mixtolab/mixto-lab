/**
 * The server side of the viewer (ADR 0166): which published page is drawn and what is delivered to
 * whoever looks. The data door (`openPageData`) is where the batch data route (task 8) has to go
 * through: it only delivers the published version, to whoever can see the page.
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
import { lendControls } from "@/lib/viewer/beside-controls";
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
import { dataFingerprint, pagePeriodDates, type WidgetWholes } from "./page-data";
import { getPage, getPageVersion, openPageDraft, type PageDeps, type PageTarget } from "./pages";

const notFound = () => new AppError("not_found", "Page not found");

export interface PublishedPage {
  readonly name: string;
  readonly view: ViewPage;
  /** The datasets and variables of the published document: the data route reads from here. */
  readonly document: Pick<Page, "datasets" | "models" | "measures" | "variables">;
  /** The widgets whoever looks can see and that ask for data, already converted. */
  readonly dataWidgets: readonly PageWidget[];
  /**
   * All the widgets whoever looks can see and that are drawn, with data or without it. From here
   * the image route reads the address the author wrote (ADR 0212).
   */
  readonly shownWidgets: readonly PageWidget[];
  /** The wholes each widget may need from its source, by its id (ADR 0403). */
  readonly wholes?: WidgetWholes | undefined;
  /** The value of each page variable it is drawn with, already checked against its type. */
  readonly variables: PageVariableValues;
  /** What the check of some widget threw, for the log. */
  readonly errors: readonly { readonly widget: string; readonly error: unknown }[];
}

export type ViewerResult =
  | ({ readonly kind: "published" } & PublishedPage)
  /** Only whoever edits pages sees it: for the rest, an unpublished one does not exist. */
  | { readonly kind: "unpublished"; readonly name: string }
  /** The published document no longer validates: there is nothing to draw. */
  | { readonly kind: "broken"; readonly name: string };

/**
 * The interactions of a widget as the browser receives them (ADR 0195). A navigation carries the
 * name in the address of its target instead of the id: the browser cannot build that address on its
 * own. A target not in `slugs` is left `null`.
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
 * The names in the address of the pages these widgets open: only those of this workspace and
 * already published. A single query, of at most as many pages as interactions the page has (200
 * widgets times their cap of interactions); the statement deadline of the connection cuts it, like
 * the others in this file.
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

/** Whether the widget asks for data: to a dataset or to a model. */
const hasData = (widget: PageWidget): boolean =>
  widget.data !== undefined || widget.modelData !== undefined;

/**
 * A cell's frame comes from what its type declares, never from its name. Controls go bare (ADR
 * 0292) and containers go plain (ADR 0296): a card never sits inside another one. A type may ask for
 * the same with one of its options (ADR 0311). Anything that cannot be drawn keeps its card, so its
 * error can be read.
 */
export function frameOf(prepared: PreparedWidget): ViewFrame {
  if (prepared.status !== "ready") return "card";
  if (prepared.category === "controls") return "bare";
  if (prepared.areas) return "plain";
  return prepared.plain ? "text" : "card";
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

/**
 * A widget drawn on its own, outside its page (the home, ADR 0306): nothing of the page changes on
 * touching it, so it carries no interactions.
 */
export const loneWidget = (prepared: PreparedWidget): ViewWidget => ({
  ...viewWidget(prepared, new Map()),
  interactions: [],
});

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

/** Where the values of the variables come from, according to what the published version says. */
export type VariableResolver = (published: Page) => VariableResolution;

/**
 * The variables as the browser receives them, sorted by name: the document is saved in a `jsonb`,
 * which does not keep the order of the keys, and the address has to be written always the same.
 */
export function viewVariables(
  declared: Page["variables"],
  values: PageVariableValues,
): ViewVariable[] {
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
          : variable.type === "choice"
            ? (variable.choices ?? []).map((c) => ({ field: c.value, label: c.label ?? c.value }))
            : [],
    }));
}

/**
 * The page `target` to draw it, with the values `resolve` takes from the web address and the
 * preference (without it, those of the page). `getPage` is what decides whether the person can see
 * it: it throws `not_found` for whoever is not of the workspace, does not have `page.view` or asks
 * for an unpublished one without being able to edit it.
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
 * A saved version, published or not, for the editor preview (F2 task 21, ADR 0236). Asks for
 * `page.edit` (`getPageVersion`). Its data are asked with the permission of whoever looks: the
 * engine demands `query.edit` on each dataset the published version of the page does not declare.
 */
export async function loadDraftPage(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget & { versionId: string },
  resolve: VariableResolver = resolveVariables,
): Promise<ViewerResult> {
  const version = await getPageVersion(deps, actor, target);
  return drawn(deps, target, {
    // Only to say which page could not be drawn. Asking for the sheet would also demand
    // `page.view`.
    name: typeof version.document.title === "string" ? version.document.title : "",
    versionId: version.id,
    document: version.document,
    resolve,
    editing: true,
  });
}

/**
 * A document that is not saved, for the editor to draw it as it is written (ADR 0329). It is as
 * open as saving it (`openPageDraft`), and its data are asked for with the permission of whoever
 * looks, like those of a saved version.
 */
export async function loadWrittenPage(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget & { document: unknown },
  resolve: VariableResolver = resolveVariables,
): Promise<ViewerResult> {
  const document = await openPageDraft(deps, actor, target, target.document);
  return drawn(deps, target, {
    name: "",
    // It is no version: what is written names its page.
    versionId: target.pageId,
    document,
    resolve,
    editing: true,
  });
}

/** From an already read and authorized document, what is drawn. */
async function drawn(
  deps: PageDeps,
  target: PageTarget,
  source: {
    name: string;
    versionId: string;
    document: Record<string, unknown>;
    resolve: VariableResolver;
    /** It is for the editor: each widget says when what it asks for changed. */
    editing?: boolean;
  },
): Promise<ViewerResult> {
  const { name, versionId, document, resolve, editing = false } = source;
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
  const written = new Map(editing ? versionsIn(document) : []);
  const fits = new Set(
    shown.flatMap((w) => (w.status === "ready" && w.controlsBeside ? [w.widget.id] : [])),
  );
  return {
    kind: "published",
    name,
    document: {
      datasets: prepared.page.datasets,
      models: prepared.page.models,
      measures: prepared.page.measures,
      variables: prepared.page.variables,
    },
    view: {
      id: target.pageId,
      versionId,
      title: prepared.page.title,
      description: prepared.page.description ?? null,
      maxWidth: prepared.page.settings?.maxWidth ?? "full",
      widgets: lendControls(
        shown.map((w) => {
          const view = viewWidget(w, slugs);
          if (!editing || w.status !== "ready") return view;
          return {
            ...view,
            ...(view.hasData ? { asks: dataFingerprint(prepared.page, w.widget, w.wholes) } : {}),
            ...(written.get(w.widget.id) === w.widget.typeVersion
              ? {}
              : { converted: convertedParts(w.widget) }),
          };
        }),
        fits,
      ),
      variables: viewVariables(declared, values),
      period,
      rejected: [...rejected].sort().map((name) => declared[name]?.label ?? name),
      unknownVariables: unknown,
    },
    dataWidgets: shown.flatMap((w) =>
      w.status === "ready" && hasData(w.widget) ? [w.widget] : [],
    ),
    shownWidgets: shown.flatMap((w) => (w.status === "ready" ? [w.widget] : [])),
    wholes: new Map(
      shown.flatMap((w) =>
        w.status === "ready" && w.wholes ? [[w.widget.id, w.wholes] as const] : [],
      ),
    ),
    variables: values,
    errors: prepared.errors,
  };
}

/** With which version of its type each widget is written. */
const versionsIn = (document: Record<string, unknown>): [unknown, unknown][] =>
  Array.isArray(document.widgets)
    ? document.widgets.map((widget: Partial<PageWidget>) => [widget.id, widget.typeVersion])
    : [];

/** The parts of a widget its type may change on converting it to its latest version. */
const convertedParts = ({
  typeVersion,
  options,
  data,
  modelData,
  interactions,
}: PageWidget): Record<string, unknown> => ({
  typeVersion,
  options,
  ...(data ? { data } : {}),
  ...(modelData ? { modelData } : {}),
  ...(interactions ? { interactions } : {}),
});

/** The workspace page with that short address. It does not say whether whoever asks can see it. */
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

// ── The data door ─────────────────────────────────────────────────────────────

export interface DataAsk {
  readonly versionId: string;
  readonly widgets: readonly string[];
  /** The values the viewer draws with. They arrive from the browser: they are not trusted. */
  readonly variables?: Readonly<Record<string, unknown>>;
  /**
   * Reject, instead of going back to the default value, a variable the published version does not
   * declare or a value that does not fit its type (ADR 0185). The data route asks for it: what the
   * viewer sends already came out checked from this same page, so one that does not fit is a
   * request built by hand or from an old version, and giving it the data of another view without
   * saying so would mislead. A missing variable takes its default value, as always.
   */
  readonly strict?: boolean | undefined;
  /**
   * Also accept a widget that does not ask for data. The image route asks for it: the address the
   * author wrote is in the options, not in the data (ADR 0212). The data route does not set it.
   */
  readonly withoutData?: boolean | undefined;
}

/**
 * The `validation_failed` that applies if `given` names a variable the page does not declare
 * (`unknown_variable`) or gives one a value that does not fit (`invalid_variable_value`), with the
 * name of the first in alphabetical order; `null` if everything fits. The check is the same as that
 * of `variableValuesFrom` (`parseVariableValue`, with the rules the page names): there is no second
 * list of what is valid. It returns the error instead of throwing it so that the caller throws it in
 * its turn: after the version `409` (review, ADR 0185).
 */
/** The longest a rejection repeats of the name of a variable the page does not declare. */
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
      // Only a piece of the name: the one the page does not declare may come of any length.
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
  /** The widgets asked for, with their link read from the published document. */
  readonly widgets: readonly PageWidget[];
}

/**
 * What the data route can answer to a request. Before reading a piece of data:
 * - the person can see the page and it is published, or `not_found` (also whoever edits it asks for
 *   the data of the published one, never of a draft);
 * - `versionId` is the one published now, or `conflict` with `stale_page_version`;
 * - each widget asked for is of that version, carries data and the person sees it with those
 *   values, or `validation_failed` with `unknown_widget` (one that does not exist and one they do
 *   not see are not told apart).
 *
 * From `ask.variables` only the variables the published version declares come out, each checked
 * against its type; the one missing or not fitting takes its default value (ADR 0178). With
 * `ask.strict`, the one not declared or not fitting is rejected (ADR 0185). Whoever calculates the
 * data uses `page.variables`, never what arrived.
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
 * The preview door (ADR 0236): the same as `openPageData`, over the saved version
 * `target.versionId` and only for whoever edits pages. The links come from that version, never from
 * what the browser sends.
 */
export function openDraftData(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget & { versionId: string },
  ask: DataAsk,
): Promise<OpenPageData> {
  return openData((resolve) => loadDraftPage(deps, actor, target, resolve), ask);
}

/** The door of what is written and not saved (ADR 0329): the links come from that document. */
export function openWrittenData(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget & { document: unknown },
  ask: Omit<DataAsk, "versionId">,
): Promise<OpenPageData> {
  return openData((resolve) => loadWrittenPage(deps, actor, target, resolve), {
    ...ask,
    versionId: target.pageId,
  });
}

async function openData(
  load: (resolve: VariableResolver) => Promise<ViewerResult>,
  ask: DataAsk,
): Promise<OpenPageData> {
  // The strict check is done with the version that was read, but it is thrown after looking at the
  // version: a request from an old version brings the variables of that version, and what
  // corresponds to it is the `409` (the viewer reloads the page), not a rejection of the variable
  // (review, ADR 0185).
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

/** Who calculates the data of the widgets of an already opened page (task 8). */
export type PageDataProvider = (open: OpenPageData) => AsyncIterable<WidgetDataPart>;

/**
 * The parts of a data request: it goes through the door and only lets out those of the widgets
 * asked for. The task 8 route writes them with `encodePart`.
 */
export async function servePageData(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget,
  ask: DataAsk,
  provide: PageDataProvider,
): Promise<AsyncIterable<WidgetDataPart>> {
  // Outside the generator: what the door rejects is thrown before starting to respond.
  return partsOf(await openPageData(deps, actor, target, ask), provide);
}

/** Like `servePageData`, for the preview of a saved version. */
export async function serveDraftData(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget & { versionId: string },
  ask: DataAsk,
  provide: PageDataProvider,
): Promise<AsyncIterable<WidgetDataPart>> {
  return partsOf(await openDraftData(deps, actor, target, ask), provide);
}

/** Like `servePageData`, for a document that is not saved. */
export async function serveWrittenData(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget & { document: unknown },
  ask: Omit<DataAsk, "versionId">,
  provide: PageDataProvider,
): Promise<AsyncIterable<WidgetDataPart>> {
  return partsOf(await openWrittenData(deps, actor, target, ask), provide);
}

/** Only the parts of the widgets asked for come out. */
function partsOf(open: OpenPageData, provide: PageDataProvider): AsyncIterable<WidgetDataPart> {
  const asked = new Set(open.widgets.map((w) => w.id));
  return (async function* () {
    for await (const part of provide(open)) if (asked.has(part.widget)) yield part;
  })();
}
