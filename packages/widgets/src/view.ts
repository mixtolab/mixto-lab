/**
 * What whoever draws a page needs (the viewer, task 9; ADR 0166).
 *
 * `preparePageWidgets` is the check of `validatePageWidgets` widget by widget. Publishing demands
 * that the page passes whole; drawing it, no: between publishing and reading a type could have been
 * removed or a conversion changed, and a widget with problems is isolated without affecting the
 * others. Here a widget with problems comes out as `unavailable` and the others come out ready.
 *
 * It is also declared what the component of a widget receives (`WidgetViewProps`), without
 * depending on any interface library.
 */

import type { AGGREGATIONS, DatasetColumn } from "@mixto/core";
import {
  type DatasetColumnType,
  type Page,
  type PageFieldRole,
  type PageProblem,
  type PageVariableType,
  type PageVariableValue,
  type PageWidget,
  pageDocument,
  validatePage,
} from "@mixto/core";
import type { FormatEnvironment, FormatReason } from "@mixto/core/format";
import {
  areasOf,
  type NeededWholes,
  type WholesDeclaration,
  type WidgetCategory,
  type WidgetRuleInput,
  type WidgetVersion,
} from "./manifest";
import {
  checkWidgets,
  culprits,
  resolveWidgetOptions,
  upgradeWidget,
  WIDGET_PAGE_PROBLEM_REASONS,
  type WidgetPageProblemReason,
} from "./page";
import { conditionHolds, conditionsOf } from "./panel";
import type { WidgetRegistry } from "./registry";

// ── What the component receives ──────────────────────────────────────────────────────

export interface WidgetColumn {
  readonly name: string;
  readonly type: DatasetColumnType;
  /** `null` for a column of the result when the shape neither groups nor aggregates. */
  readonly role: PageFieldRole | null;
  /** It arrives empty because of the class of the column it comes from (ADR 0032). */
  readonly masked?: true | undefined;
  /**
   * The setting of shape, decimals, currency and unit of the dataset column (ADR 0038 and 0223), if
   * the result column comes from one and keeps its meaning. Without them the type rules
   * (`resolveFormat`).
   */
  readonly format?: DatasetColumn["format"] | undefined;
  readonly decimals?: DatasetColumn["decimals"] | undefined;
  readonly currency?: DatasetColumn["currency"] | undefined;
  readonly unit?: DatasetColumn["unit"] | undefined;
  /**
   * The figure comes from a division: an average, a ratio, a share or the running total of one of
   * them. Without chosen decimals it is written short (`resolveFormat`, ADR 0261).
   */
  readonly divided?: true | undefined;
  /**
   * The label of the dataset column, the name the person gave it for whoever looks. It travels with
   * the same rule as the format. Without it, a widget never draws `name`, which is the technical
   * name: it says a neutral language key or nothing (ADR 0193, «The name of a column»).
   */
  readonly label?: string | undefined;
  /**
   * How the column comes out: `value`, the value of each dataset row as is; or the aggregation of
   * its measure. With this a widget knows whether it can gather some of its rows itself (the total
   * of what is filtered, ADR 0243): sums, counts, minimums and maximums can; averages and
   * distincts, no. Without it (a group key, a calculated one), it is not gathered.
   */
  readonly agg?: "value" | (typeof AGGREGATIONS)[number] | undefined;
  /**
   * In place of `agg`, for what is a photo of each date (a stock, a balance): how each photo is put
   * together. Several rows may be photos of several dates, so they are not gathered here.
   */
  readonly perDate?: (typeof AGGREGATIONS)[number] | undefined;
  /**
   * The values of this column in the order the model says they go (the days of the week, the sizes), each
   * once (ADR 0462). Where a widget puts names «as they come» or by name, this is it. Without the key, no
   * one said an order.
   */
  readonly ordered?: readonly unknown[] | undefined;
}

/**
 * The result of a shape, as the server's shape engine delivers it (`ShapedResult` of
 * `@mixto/query`; an app test checks that the two match). Values arrive as they travel: the
 * component formats them with the product's single function (ADR 0164), never with one of its own.
 */
export interface WidgetResult {
  readonly columns: readonly WidgetColumn[];
  readonly rows: readonly (readonly unknown[])[];
  /** Slot → the fields that take it. */
  readonly slots: Readonly<Record<string, readonly string[]>>;
  /** Which row is that of the «rest», or `null`. */
  readonly restRow: number | null;
  readonly rowsBeforeLimit: number;
  /** The result came cut: these rows are not all. The viewer says so. */
  readonly truncated: boolean;
  /**
   * The period comparison or against another measure (ADR 0162), if the shape asked for it.
   * `failed` if it could not be calculated: the current data arrives all the same and the widget
   * says so, with its cause. Without the key, it was not compared.
   */
  readonly comparison?: WidgetComparison | FailedComparison | undefined;
  /**
   * If the widget also looks before the period chosen (ADR 0457): which days were chosen, and since when
   * it looks. Without the key, every row is of the days chosen.
   */
  readonly before?:
    | {
        readonly current: { readonly from: string; readonly to: string };
        readonly from: string;
      }
    | undefined;
}

/**
 * Why a comparison could not be calculated, for whoever looks at the page (ADR 0312): what they can
 * do about it or whom to tell, without naming columns, parameters or datasets.
 */
export const COMPARISON_FAILURES = [
  /** The rows of a period, or its groups, are more than can be read. */
  "too_much_data",
  /** Whoever looks cannot read the calendar of the rule, or a column it needs. */
  "no_access",
  /** The own calendar does not say what to compare these dates with. */
  "calendar",
  /** The rows of the result cannot be told to belong to one date of the other period. */
  "dates",
  /** The dataset cannot be asked for with other dates. */
  "no_range",
  "range_not_chosen",
  /** The dates chosen on the page are not those the figures are followed by. */
  "another_date",
  /** The dataset does not admit the dates of the other period. */
  "range_rejected",
  /** The comparison chosen no longer exists, or the page does not offer it. */
  "rule",
  "nothing_to_compare",
  /** Up to the same point, and the figure counts, or may count, dates that have not arrived. */
  "after_today",
  /** The dataset or the access changed between the two queries. */
  "changed",
  /** The source failed while answering for the other period. */
  "source",
  /** Too many requests at once, or it took too long. */
  "busy",
] as const;
export type ComparisonFailure = (typeof COMPARISON_FAILURES)[number];

export interface FailedComparison {
  readonly failed: true;
  /** Without it, nothing more is known: the general text. */
  readonly cause?: ComparisonFailure | undefined;
}

/** The comparison of a shape: with which value each cell is compared (ADR 0162 and 0264). */
export interface WidgetComparison {
  /**
   * The dates of each side, so that the screen says against what it compares. `null` on comparing
   * against another measure: there are no periods.
   */
  readonly periods: {
    readonly current: { readonly from: string; readonly to: string };
    /** The range compared with, or `null` if no date has anything to compare with. */
    readonly comparison: { readonly from: string; readonly to: string } | null;
    /** The current period is not over yet: the comparison is against whole periods. */
    readonly inProgress: boolean;
    /**
     * It is not over, and it is compared only up to the day that corresponds to today (ADR 0312).
     */
    readonly samePoint?: boolean | undefined;
  } | null;
  /**
   * What it is compared against, to name it: the previous period, the previous year, another
   * measure…
   */
  readonly against: {
    readonly kind: "previous_period" | "previous_year" | "shift" | "calendar" | "measure";
    /** With `measure`, the dataset column compared with. */
    readonly field?: string | undefined;
    /**
     * With `shift`, how long before: «52 weeks before». Without it, it can only be told by its dates.
     */
    readonly shift?:
      | { readonly amount: number; readonly unit: "day" | "week" | "month" | "year" }
      | undefined;
  };
  /** The compared fields. */
  readonly measures: readonly string[];
  /**
   * For each row of `rows`, in its order, the value each field of `measures` is compared with, as it
   * travels. `null`: there is none.
   */
  readonly values: readonly (readonly unknown[])[];
  /**
   * Whether all that the other period had is in some row (ADR 0471): one without its figure of then had
   * nothing then, and the rows add up to what there was. `false`: a part of it is in none, like a day
   * without its pair in this period or a group that is only there. Without it, it is not known.
   */
  readonly complete?: boolean | undefined;
}

export interface WidgetData {
  /** The main shape (`data`). */
  readonly main: WidgetResult;
  /** The additional shapes (`data.extra`), by their name. */
  readonly extra: Readonly<Record<string, WidgetResult>>;
  /**
   * What the source says of the wholes the type declares (`DataDeclaration.wholes`, ADR 0403), by
   * their name. Only those that adding up the rows may not give. `null`: it was asked and could not be
   * known, and no figure goes in its place.
   */
  readonly wholes?: Readonly<Record<string, WidgetResult | null>> | undefined;
}

/** The workspace settings with which data is written. They are plain data. */
export interface WidgetFormatEnvironment extends FormatEnvironment {
  /** The day the workspace week starts, from 1 (Monday) to 7. */
  readonly weekStart: number;
  /**
   * The workspace language: the text order depends on it, which is not a matter of the format
   * numbers and dates are written with. Without it, it is sorted with `locale`.
   */
  readonly language?: string | undefined;
}

/**
 * How a widget writes its values. The viewer delivers only this: the format function
 * (`@mixto/core/format`) is imported by the component, so it travels with the type's code and not
 * with the initial load. It is built with `tolerantFormatter(environment)`.
 */
export interface WidgetFormat {
  /**
   * The format, time zone and currency **of the workspace**, not those of whoever looks. Only the
   * words of a date (`words`) go in the language of the screen (ADR 0372).
   */
  readonly environment: WidgetFormatEnvironment;
  /** The text of a value that cannot be written, in the screen language. */
  readonly reasonText: (reason: FormatReason) => string;
}

/**
 * A page variable as a widget that names it in its interactions sees it (ADR 0195): what a control
 * shows, or an active filter. A widget does not see the others.
 */
export interface WidgetVariable {
  readonly name: string;
  /** Its label, or its name. */
  readonly label: string;
  readonly type: PageVariableType;
  /** What the elements of a `list` variable are; `null` in the others. */
  readonly itemType: "text" | "number" | null;
  /** The value being seen, with the shape of the document's default value. */
  readonly value: PageVariableValue;
  /** Whether that value is that of the page. */
  readonly isDefault: boolean;
  /** The candidates of a `field` variable, and what a `choice` one offers if the page says it. */
  readonly choices: readonly { readonly field: string; readonly label: string }[];
}

/** What a declared event does on this page, according to the document's interactions. */
export interface WidgetEventUse {
  /** The variables it writes with the control's value (`set_variable` without `from`). */
  readonly writes: readonly string[];
  /** Those it writes with a field of the chosen point (`set_variable` with `from`). */
  readonly selects: readonly string[];
  /** Of those, from which field of the point each one is written. */
  readonly fields?: Readonly<Record<string, string>> | undefined;
  /** Those it returns to the page value (`clear_variables`). */
  readonly clears: readonly string[];
  /** Whether it opens another page (`open_page`). */
  readonly opens: boolean;
}

/** What goes with an event. Each action takes its own; what it does not use is ignored. */
export interface WidgetEventDetail {
  /** The value the person chose in a control. One that does not fit the variable is not applied. */
  readonly value?: PageVariableValue;
  /** The chosen point: the index of a row of `data.main.rows`. */
  readonly row?: number;
  /** Of the variables the event clears, which ones; without this, all. */
  readonly only?: readonly string[];
}

/**
 * How a widget reads and changes the page state. It receives neither the page nor the address: only
 * what its own interactions name, and an `emit` the viewer resolves with the document.
 */
export interface WidgetInteractions {
  /** By event name. An event without interactions is not there: emitting it does nothing. */
  readonly events: Readonly<Record<string, WidgetEventUse>>;
  /** The variables its interactions name, by name. */
  readonly variables: Readonly<Record<string, WidgetVariable>>;
  readonly emit: (event: string, detail?: WidgetEventDetail) => void;
}

/**
 * The properties of every widget component. The viewer only draws it with data that serves: the
 * states (loading, no data, error, no permission, truncated, late) are set by it (D5), and a
 * component never draws them. `Node` is what the interface library draws.
 */
/** Calendar dates (`YYYY-MM-DD`), both ends included. */
export interface WidgetPeriod {
  readonly from: string;
  readonly to: string;
}

export interface WidgetViewProps<Node = unknown> {
  /** The identifier of the widget on the page. */
  readonly id: string;
  /** The type name, as in the document. */
  readonly type: string;
  /**
   * The already validated options, with the default values of their type (`resolveWidgetOptions`).
   */
  readonly options: unknown;
  /** `null` if the widget carries no data. */
  readonly data: WidgetData | null;
  /** The screen language: that of the person. Values are not written with it. */
  readonly locale: string;
  readonly format: WidgetFormat;
  /** A container: what goes in each of its areas. Empty in the others. */
  readonly areas: Readonly<Record<string, Node>>;
  /**
   * Its events and the variables they name (ADR 0195). It is optional: a widget that emits no
   * events does not read it, and whoever draws it (the viewer, a test) may not pass it. The viewer
   * always passes it; without interactions in the document it arrives with empty `events` and
   * `variables`.
   */
  readonly interactions?: WidgetInteractions | undefined;
  /**
   * The images its type declares (`images`, ADR 0212), served by the app: the browser never calls
   * the image's origin. Optional, like `interactions`: the viewer always passes it.
   */
  readonly images?: WidgetImages | undefined;
  /**
   * The dates the page is showing, resolved by the server in the workspace's time zone, so a
   * widget can name them (ADR 0297). `null` or absent if the page has no single date range with
   * a value.
   */
  readonly period?: WidgetPeriod | null | undefined;
}

export interface WidgetImages {
  /**
   * The address of the own origin for the image of the `image` option (its concrete path: `image`,
   * `columns.2.image`) and, if it names a field, of the row `row` of the main shape.
   */
  readonly src: (image: string, row?: number) => string;
}

// ── The page, widget by widget ─────────────────────────────────────────────────────

export type UnavailableReason =
  | WidgetPageProblemReason
  /** It fails with a reason of the page document (structure of `options`, slots…). */
  | "invalid_widget"
  /** The check of this widget threw: it is an error of the type or of the app. */
  | "check_failed";

export type PreparedWidget =
  | {
      readonly status: "ready";
      /** In the current version of its type. */
      readonly widget: PageWidget;
      /** With the default values of its type: what the component receives. */
      readonly options: unknown;
      /** The names of its areas, or `null` if it is not a container. */
      readonly areas: readonly string[] | null;
      /** The category of its type: the frame of its cell comes from it (ADR 0292). */
      readonly category: WidgetCategory;
      /** Its options ask for a cell without a card (`plainWhen`, ADR 0311). */
      readonly plain?: boolean | undefined;
      /** The wholes its type may need from the source (ADR 0403). */
      readonly wholes?: NeededWholes | undefined;
      /** The controls of the page set right over it fit in its bar (`controlsBeside`, ADR 0421). */
      readonly controlsBeside?: true | undefined;
    }
  | {
      readonly status: "unavailable";
      /** As it arrived in the document. */
      readonly widget: PageWidget;
      readonly reason: UnavailableReason;
    };

export type PreparedPage =
  | {
      readonly ok: true;
      readonly page: Page;
      /** In document order. */
      readonly widgets: readonly PreparedWidget[];
      /** What the check of a widget threw, for the server log. */
      readonly errors: readonly { readonly widget: string; readonly error: unknown }[];
    }
  /** The whole document does not validate: there is nothing to draw. */
  | { readonly ok: false; readonly problems: readonly PageProblem[] };

const INDEX_OF = /^\/widgets\/(\d+)(?:\/|$)/;

const indexOf = (path: string): number => Number(INDEX_OF.exec(path)?.[1] ?? -1);

/**
 * Prepares a published page to draw it. It never changes what is saved. A widget comes out
 * `unavailable` when `validatePageWidgets` would have rejected the page because of it, or when the
 * check of that widget throws.
 */
export function preparePageWidgets(raw: unknown, registry: WidgetRegistry): PreparedPage {
  const base = validatePage(raw);
  if (!base.ok) return { ok: false, problems: base.problems };
  const broken = new Map<number, UnavailableReason>();
  const errors: { widget: string; error: unknown }[] = [];
  const idAt = (i: number) => base.page.widgets[i]?.id ?? "";
  const failed = (i: number, error: unknown) => {
    if (!broken.has(i)) errors.push({ widget: idAt(i), error });
    broken.set(i, "check_failed");
  };
  const mark = (path: string, reason: string) => {
    const i = indexOf(path);
    if (i >= 0 && !broken.has(i)) broken.set(i, reasonOf(reason));
  };

  // The rules of what can be drawn stay out: the component says in its cell what fails (ADR 0347).
  const asDrawn = { drawingRules: false };
  const first = checkWidgets(base.page, raw, registry, failed, asDrawn);
  for (const found of first.problems) mark(found.path, found.reason);

  // Convert what is in an earlier version. A conversion that leaves the page invalid is discarded
  // and it is tried again without it: each turn marks at least one more widget, so the cap is one
  // turn per widget and one more.
  let page: Page = base.page;
  let settled = false;
  for (let round = 0; !settled && round <= base.page.widgets.length; round += 1) {
    const upgraded = new Set<number>();
    const widgets = base.page.widgets.map((widget, i) => {
      const r = first.resolved[i];
      if (!r || broken.has(i) || r.typeVersion === r.definition.manifest.version) return widget;
      try {
        const next = upgradeWidget(widget, r.definition);
        upgraded.add(i);
        return next;
      } catch (error) {
        errors.push({ widget: widget.id, error });
        broken.set(i, "type_upgrade_failed");
        return widget;
      }
    });
    if (upgraded.size === 0) {
      settled = true;
      continue;
    }
    const converted = { schemaVersion: pageDocument.currentVersion, ...base.page, widgets };
    const again = validatePage(converted);
    let found: readonly { readonly path: string }[];
    if (again.ok) {
      const second = checkWidgets(again.page, converted, registry, failed, asDrawn);
      const stale = second.resolved.flatMap((r, i) =>
        r && r.typeVersion !== r.definition.manifest.version ? [{ path: `/widgets/${i}` }] : [],
      );
      // What was already wrong is not a conversion's fault.
      found = [...second.problems, ...stale].filter((p) => !broken.has(indexOf(p.path)));
      if (found.length === 0) {
        page = again.page;
        settled = true;
        continue;
      }
    } else {
      found = again.problems;
    }
    const guilty = culprits(found, base.page, upgraded);
    for (const i of guilty) broken.set(i, "type_upgrade_failed");
  }
  // If the cap ran out, what was left unconverted is not drawn with the wrong version.
  if (!settled) {
    first.resolved.forEach((r, i) => {
      if (r && r.typeVersion !== r.definition.manifest.version && !broken.has(i)) {
        broken.set(i, "type_upgrade_failed");
      }
    });
  }

  const prepared = base.page.widgets.map((original, i): PreparedWidget => {
    const widget = page.widgets[i] ?? original;
    const reason = broken.get(i);
    if (reason) return { status: "unavailable", widget: original, reason };
    const definition = registry.get(widget.type);
    const version = definition?.versions[widget.typeVersion];
    const options = resolveWidgetOptions(registry, widget);
    if (!definition || !version || options === null) {
      return { status: "unavailable", widget: original, reason: "check_failed" };
    }
    return {
      status: "ready",
      widget,
      options,
      areas: areasOf(version, options),
      category: definition.manifest.category,
      ...(goesPlain(version, options) ? { plain: true } : {}),
      ...wholesOf(version, widget, options),
      ...(version.controlsBeside ? { controlsBeside: true } : {}),
    };
  });
  return { ok: true, page, widgets: prepared, errors };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** What an option is worth, by its path; with a `*`, what each one of a list is worth. */
function worthIn(options: unknown, path: string): unknown {
  const [name = "", each, key = ""] = path.split(".");
  const worth = isRecord(options) ? options[name] : undefined;
  if (each === undefined) return worth;
  return (Array.isArray(worth) ? worth : []).map((one) => (isRecord(one) ? one[key] : undefined));
}

/** What the title says. If its type could not tell, all of them: a figure too many hides nothing. */
function saidBy(
  says: NonNullable<WidgetVersion["says"]>,
  input: WidgetRuleInput,
  wholes: WholesDeclaration,
): readonly string[] {
  try {
    return says(input);
  } catch {
    return Object.keys(wholes);
  }
}

/**
 * The wholes a widget may need. One called like a shape its panel asks for is that same figure: it is
 * needed while the same holds, and a total that is not shown is not asked for (ADR 0463). Nor is one
 * of the title while the title does not say it (ADR 0426).
 */
function wholesOf(
  { data, panel, says }: WidgetVersion,
  widget: PageWidget,
  options: unknown,
): { wholes?: NeededWholes } {
  const { compare, slots = {} } = widget.modelData ?? widget.data ?? {};
  const said = says && saidBy(says, { options, slots }, data?.wholes ?? {});
  const needed = Object.entries(data?.wholes ?? {}).filter(([name]) => {
    if (said && !said.includes(name)) return false;
    const asks = panel?.asks ?? {};
    return conditionsOf(Object.hasOwn(asks, name) ? asks[name]?.when : undefined).every((one) =>
      conditionHolds(one, (path) => worthIn(options, path), { compared: compare !== undefined }),
    );
  });
  if (needed.length === 0) return {};
  return {
    wholes: Object.fromEntries(
      needed.map(([name, cuts]) => [name, { cuts, ...(said ? { said: true as const } : {}) }]),
    ),
  };
}

/** Whether what was chosen in its options asks for a cell without a card (ADR 0311). */
function goesPlain(version: WidgetVersion, options: unknown): boolean {
  const rule = version.plainWhen;
  if (!rule || options === null || typeof options !== "object") return false;
  return (options as Record<string, unknown>)[rule.option] === rule.is;
}

function reasonOf(reason: string): UnavailableReason {
  return (WIDGET_PAGE_PROBLEM_REASONS as readonly string[]).includes(reason)
    ? (reason as WidgetPageProblemReason)
    : "invalid_widget";
}
