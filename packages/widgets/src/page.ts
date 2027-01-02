/**
 * The page document checked against the widget types of the registry (ADR 0157). It is the second
 * pass of `validatePage`: it runs only if the page passed whole, like the crossed rules, and
 * answers in the same format (`{ path, reason, params }`, JSON Pointer over the document as it
 * arrived, cap of 100 problems).
 *
 * For each widget:
 * - the type has to be in the registry, and its version cannot be newer than the type's;
 * - it is checked against the declaration of its own version, with the paths of its shape;
 * - if its version is earlier, it is converted up to the current one and the converted page is
 *   checked whole again. The saved page does not change: whoever saves decides (task 5).
 */
import {
  type DocumentProblem,
  finishProblems,
  jsonPointer,
  MAX_DOCUMENT_PROBLEMS,
  modelDataFieldRoles,
  type Page,
  type PageProblem,
  type PageWidget,
  pageDocument,
  problemsFromZod,
  shapeFieldRoles,
  validatePage,
} from "@mixto/core";
import {
  areasOf,
  type SlotDeclaration,
  WIDGET_RULE_REASONS,
  type WidgetDefinition,
  type WidgetParts,
  type WidgetVersion,
} from "./manifest";
import type { WidgetOptionsParse, WidgetRegistry } from "./registry";

/** Reasons of this check itself. The others are those of the page document. */
export const WIDGET_PAGE_PROBLEM_REASONS = [
  /** The type is not in the registry. `params.type`. */
  "unknown_widget_type",
  /** The widget version is newer than the type's. `params.typeVersion`, `currentVersion`. */
  "newer_type_version",
  /** The type carries no data and the widget brings `data`. */
  "data_not_allowed",
  /** The type does not have that slot. `params.allowed`. */
  "unknown_slot",
  /**
   * The field has another role than the one the slot asks for. `params.expected`, `params.actual`.
   */
  "wrong_role",
  /** The type does not accept that additional shape. `params.allowed`. */
  "unknown_extra",
  /** The type (or that additional shape) does not admit comparison. */
  "compare_not_allowed",
  /** The type does not emit that event. `params.allowed`. */
  "unknown_event",
  /** The chosen point is used in an event that does not bring it. `params.event`. */
  "event_without_point",
  /** `set_variable` without `from` in an event that brings no value. `params.event`. */
  "event_without_value",
  /** The widget of `layout.parent` is not a container. `params.type`. */
  "not_a_container",
  /** The container does not have that area. `params.allowed`. */
  "unknown_area",
  /**
   * The conversion to the current version of the type failed: it is an error of the type, not of
   * the document.
   */
  "type_upgrade_failed",
  /** What the `check` of the type says it could not draw (ADR 0347). */
  ...WIDGET_RULE_REASONS,
] as const;
export type WidgetPageProblemReason = (typeof WIDGET_PAGE_PROBLEM_REASONS)[number];
export type WidgetPageProblem = DocumentProblem<string>;

type Params = Record<string, string | number | boolean | null | readonly (string | number)[]>;
const problem = (path: readonly PropertyKey[], reason: string, params: Params = {}) => ({
  path: jsonPointer(path),
  reason,
  params,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const sorted = (keys: Iterable<string>) => [...keys].sort();

export interface UpgradedWidget {
  readonly id: string;
  readonly type: string;
  readonly from: number;
  readonly to: number;
}

export type PageWidgetsValidation =
  | {
      readonly ok: true;
      /** The page with each widget in the current version of its type. */
      readonly page: Page;
      readonly upgradedFrom: number | null;
      /** The widgets that came in an earlier version of their type. */
      readonly upgradedWidgets: readonly UpgradedWidget[];
      readonly warnings: readonly PageProblem[];
    }
  | { readonly ok: false; readonly problems: readonly WidgetPageProblem[] };

interface Resolved {
  readonly definition: WidgetDefinition;
  readonly version: WidgetVersion;
  readonly typeVersion: number;
  /** The already validated options, with their default values; null if they did not pass. */
  options: unknown;
}

/** Cap of Zod problems translated per widget: with more, it is said there are too many. */
const MAX_OPTION_ISSUES = MAX_DOCUMENT_PROBLEMS + 1;

/**
 * The options of a widget against the schema of its version, the one the registry built from the
 * frozen copy. It never throws because of too many problems.
 */
function optionProblems(
  registry: WidgetRegistry,
  widget: PageWidget,
  raw: unknown,
  at: PropertyKey[],
  out: WidgetPageProblem[],
): { ok: true; value: unknown } | { ok: false } {
  let parsed: WidgetOptionsParse | undefined;
  try {
    parsed = registry.parseOptions(widget.type, widget.typeVersion, widget.options);
  } catch (error) {
    // Zod gathers the problems of a part with `push(...list)`: with more than about 125,000 it goes
    // past the argument limit (ADR 0151, «Second review»). The schema is written by the type's
    // author; the contract does not trust it to be bounded: the page is rejected and the check does
    // not crash.
    if (!(error instanceof RangeError)) throw error;
    out.push(problem([...at, "options"], "too_many_problems", { shown: 0 }));
    return { ok: false };
  }
  // The type and the version were already checked: the registry has its schema.
  if (!parsed) throw new Error(`${widget.type} ${widget.typeVersion}: no options schema`);
  if (parsed.success) return { ok: true, value: parsed.data };
  const issues = parsed.error.issues;
  const shown = issues.slice(0, MAX_OPTION_ISSUES);
  for (const found of problemsFromZod(shown, raw, [...at, "options"])) out.push(found);
  if (shown.length < issues.length) {
    out.push(problem([...at, "options"], "too_many_problems", { shown: shown.length }));
  }
  return { ok: false };
}

/** The references inside `options`: `{ kind: "field", field }` and `{ kind: "variable", name }`. */
function optionReferences(
  widget: PageWidget,
  page: Page,
  at: PropertyKey[],
  out: WidgetPageProblem[],
): void {
  const roles = widget.data
    ? shapeFieldRoles(widget.data.shape)
    : widget.modelData
      ? modelDataFieldRoles(widget.modelData)
      : null;
  const visit = (value: unknown, path: PropertyKey[]): void => {
    if (Array.isArray(value)) {
      value.forEach((item, i) => {
        visit(item, [...path, i]);
      });
      return;
    }
    if (!isRecord(value)) return;
    const keys = Object.keys(value);
    if (keys.length === 2 && value.kind === "field" && typeof value.field === "string") {
      if ((!widget.data && !widget.modelData) || (roles && !roles.has(value.field))) {
        out.push(problem([...path, "field"], "unknown_field", { name: value.field }));
      }
      return;
    }
    if (keys.length === 2 && value.kind === "variable" && typeof value.name === "string") {
      if (!Object.hasOwn(page.variables, value.name)) {
        out.push(problem([...path, "name"], "unknown_variable", { name: value.name }));
      }
      return;
    }
    for (const key of keys) visit(value[key], [...path, key]);
  };
  visit(widget.options, [...at, "options"]);
}

type Slots = NonNullable<PageWidget["data"]>["slots"];

function slotProblems(
  declared: Readonly<Record<string, SlotDeclaration>>,
  slots: Slots,
  roles: ReturnType<typeof shapeFieldRoles>,
  page: Page,
  at: PropertyKey[],
  out: WidgetPageProblem[],
): void {
  for (const [name, fields] of Object.entries(slots)) {
    const slot = Object.hasOwn(declared, name) ? declared[name] : undefined;
    if (!slot) {
      out.push(problem([...at, name], "unknown_slot", { allowed: sorted(Object.keys(declared)) }));
      continue;
    }
    if (fields.length < slot.min)
      out.push(problem([...at, name], "too_few", { minimum: slot.min }));
    if (fields.length > slot.max)
      out.push(problem([...at, name], "too_many", { maximum: slot.max }));
    if (!roles) continue;
    fields.forEach((field, i) => {
      const expected = [...slot.roles];
      if (typeof field === "string") {
        const actual = roles.get(field);
        if (actual && !slot.roles.includes(actual)) {
          out.push(problem([...at, name, i], "wrong_role", { expected, actual }));
        }
        return;
      }
      const variable = page.variables[field.name];
      if (variable?.type !== "field") return;
      for (const choice of variable.choices) {
        const actual = roles.get(choice.field);
        if (actual && !slot.roles.includes(actual)) {
          out.push(
            problem([...at, name, i], "wrong_role", {
              expected,
              actual,
              name: choice.field,
              variable: field.name,
            }),
          );
          return;
        }
      }
    });
  }
  for (const [name, slot] of Object.entries(declared)) {
    if (slot.min > 0 && !Object.hasOwn(slots, name)) out.push(problem([...at, name], "required"));
  }
}

function dataProblems(
  version: WidgetVersion,
  widget: PageWidget,
  page: Page,
  at: PropertyKey[],
  out: WidgetPageProblem[],
): void {
  const declared = version.data;
  const { data, modelData } = widget;
  if (!declared) {
    if (data) out.push(problem([...at, "data"], "data_not_allowed"));
    if (modelData) out.push(problem([...at, "modelData"], "data_not_allowed"));
    return;
  }
  if (!data && modelData) {
    const modelAt = [...at, "modelData"];
    slotProblems(
      declared.slots,
      modelData.slots,
      modelDataFieldRoles(modelData),
      page,
      [...modelAt, "slots"],
      out,
    );
    if (modelData.compare && !declared.compare)
      out.push(problem([...modelAt, "compare"], "compare_not_allowed"));
    // That of a model brings a single result: a type that demands another shape cannot use it.
    for (const [name, decl] of Object.entries(declared.extra)) {
      if (decl.required) out.push(problem([...modelAt, "extra", name], "required"));
    }
    return;
  }
  if (!data) {
    if (declared.required) out.push(problem([...at, "data"], "required"));
    return;
  }
  const dataAt = [...at, "data"];
  slotProblems(
    declared.slots,
    data.slots,
    shapeFieldRoles(data.shape),
    page,
    [...dataAt, "slots"],
    out,
  );
  if (data.compare && !declared.compare)
    out.push(problem([...dataAt, "compare"], "compare_not_allowed"));
  const extra = data.extra ?? {};
  for (const [name, result] of Object.entries(extra)) {
    const decl = Object.hasOwn(declared.extra, name) ? declared.extra[name] : undefined;
    const extraAt = [...dataAt, "extra", name];
    if (!decl) {
      out.push(problem(extraAt, "unknown_extra", { allowed: sorted(Object.keys(declared.extra)) }));
      continue;
    }
    slotProblems(
      decl.slots,
      result.slots,
      shapeFieldRoles(result.shape),
      page,
      [...extraAt, "slots"],
      out,
    );
    if (result.compare && !decl.compare)
      out.push(problem([...extraAt, "compare"], "compare_not_allowed"));
  }
  for (const [name, decl] of Object.entries(declared.extra)) {
    if (decl.required && !Object.hasOwn(extra, name)) {
      out.push(problem([...dataAt, "extra", name], "required"));
    }
  }
}

function interactionProblems(
  version: WidgetVersion,
  widget: PageWidget,
  page: Page,
  at: PropertyKey[],
  out: WidgetPageProblem[],
): void {
  widget.interactions?.forEach((action, k) => {
    const actionAt = [...at, "interactions", k];
    // With `hasOwn`: a name like `constructor` cannot find what is inherited.
    const event = Object.hasOwn(version.events, action.on) ? version.events[action.on] : undefined;
    if (!event) {
      out.push(
        problem([...actionAt, "on"], "unknown_event", {
          allowed: sorted(Object.keys(version.events)),
        }),
      );
      return;
    }
    if (action.action === "set_variable") {
      if (action.from) {
        if (!event.point)
          out.push(problem([...actionAt, "from"], "event_without_point", { event: action.on }));
        return;
      }
      if (event.value.length === 0) {
        out.push(problem(actionAt, "event_without_value", { event: action.on }));
        return;
      }
      const variable = page.variables[action.variable];
      if (variable && !event.value.includes(variable.type)) {
        out.push(
          problem([...actionAt, "variable"], "wrong_variable_type", {
            expected: [...event.value],
            actual: variable.type,
          }),
        );
      }
    }
    if (action.action === "open_page" && !event.point) {
      for (const [name, value] of Object.entries(action.pass)) {
        if (value.kind === "point") {
          out.push(
            problem([...actionAt, "pass", name], "event_without_point", { event: action.on }),
          );
        }
      }
    }
  });
}

/** What the type says it could not draw, with the options that passed and the slots as bound. */
function ruleProblems(
  version: WidgetVersion,
  widget: PageWidget,
  options: unknown,
  at: PropertyKey[],
  out: WidgetPageProblem[],
): void {
  if (!version.check) return;
  const slots = widget.data?.slots ?? widget.modelData?.slots ?? {};
  for (const found of version.check({ options, slots })) {
    out.push(problem([...at, ...found.path], found.reason, found.params));
  }
}

/** The areas: the parent is a container with that area, and a container does not repeat an area. */
function areaProblems(
  page: Page,
  resolved: readonly (Resolved | null)[],
  out: WidgetPageProblem[],
): void {
  const index = new Map(page.widgets.map((w, i) => [w.id, i]));
  resolved.forEach((r, i) => {
    if (!r || r.options === null || r.version.areas?.kind !== "option") return;
    const { option, key } = r.version.areas;
    const seen = new Set<string>();
    areasOf(r.version, r.options)?.forEach((name, k) => {
      if (seen.has(name)) {
        out.push(problem(["widgets", i, "options", option, k, key], "duplicate_name", { name }));
      }
      seen.add(name);
    });
  });
  page.widgets.forEach((widget, i) => {
    const parent = widget.layout.parent;
    if (!parent) return;
    const p = index.get(parent.widget);
    const r = p === undefined ? null : resolved[p];
    if (!r) return;
    const at = ["widgets", i, "layout", "parent"];
    if (!r.version.areas) {
      out.push(problem([...at, "widget"], "not_a_container", { type: r.definition.manifest.type }));
      return;
    }
    if (r.options === null) return;
    const areas = areasOf(r.version, r.options) ?? [];
    if (!areas.includes(parent.area)) {
      out.push(problem([...at, "area"], "unknown_area", { allowed: sorted(new Set(areas)) }));
    }
  });
}

/**
 * Checks the widgets of an already validated page. `raw` is the document as it arrived. With
 * `onError`, what the check of a widget throws does not fall on the others: the caller is told, and
 * that widget is left unresolved (the viewer uses it, `view.ts`). Without it, it is thrown.
 */
export function checkWidgets(
  page: Page,
  raw: unknown,
  registry: WidgetRegistry,
  onError?: (index: number, error: unknown) => void,
  { drawingRules = true }: { readonly drawingRules?: boolean } = {},
): { problems: WidgetPageProblem[]; resolved: (Resolved | null)[] } {
  const out: WidgetPageProblem[] = [];
  const check = (widget: PageWidget, i: number): Resolved | null => {
    const at: PropertyKey[] = ["widgets", i];
    const definition = registry.get(widget.type);
    if (!definition) {
      out.push(problem([...at, "type"], "unknown_widget_type", { type: widget.type }));
      return null;
    }
    const current = definition.manifest.version;
    const version = definition.versions[widget.typeVersion];
    if (widget.typeVersion > current || !version) {
      out.push(
        problem([...at, "typeVersion"], "newer_type_version", {
          typeVersion: widget.typeVersion,
          currentVersion: current,
        }),
      );
      return null;
    }
    const options = optionProblems(registry, widget, raw, at, out);
    optionReferences(widget, page, at, out);
    dataProblems(version, widget, page, at, out);
    interactionProblems(version, widget, page, at, out);
    if (drawingRules && options.ok) ruleProblems(version, widget, options.value, at, out);
    return {
      definition,
      version,
      typeVersion: widget.typeVersion,
      options: options.ok ? options.value : null,
    };
  };
  const resolved = page.widgets.map((widget, i): Resolved | null => {
    if (!onError) return check(widget, i);
    try {
      return check(widget, i);
    } catch (error) {
      onError(i, error);
      return null;
    }
  });
  areaProblems(page, resolved, out);
  return { problems: out, resolved };
}

/** The data binding of an already converted widget, in the place it came from. */
function boundData(
  widget: PageWidget,
  converted: PageWidget["data"],
): Pick<PageWidget, "data" | "modelData"> {
  const { modelData } = widget;
  if (modelData === undefined) return converted ? { data: converted } : {};
  // With both, the page is not valid: it is left as it is so that its check says so.
  if (widget.data) return { ...(converted ? { data: converted } : {}), modelData };
  if (converted === undefined) return { modelData };
  const slots = Object.fromEntries(
    Object.entries(converted.slots).map(([slot, fields]) => [
      slot,
      fields.filter((field) => typeof field === "string"),
    ]),
  );
  return { modelData: { ...modelData, slots } };
}

/** Converts the parts of a widget up to the current version of its type. */
export function upgradeWidget(widget: PageWidget, definition: WidgetDefinition): PageWidget {
  // The type converts the slots also of a binding with a model: they are presented to it as those
  // of a binding with data, and from what it returns the slots are taken.
  const { modelData } = widget;
  const data =
    widget.data ??
    (modelData ? { dataset: modelData.model, params: {}, slots: modelData.slots } : undefined);
  let parts: WidgetParts = {
    options: widget.options,
    ...(data ? { data } : {}),
    ...(widget.interactions ? { interactions: widget.interactions } : {}),
  };
  for (let n = widget.typeVersion; n < definition.manifest.version; n += 1) {
    const upgrade = definition.upgrades[n];
    if (!upgrade) throw new Error(`missing upgrade from ${n}`);
    parts = upgrade(parts);
  }
  const { data: _data, modelData: _modelData, interactions: _interactions, ...rest } = widget;
  return {
    ...rest,
    typeVersion: definition.manifest.version,
    options: { ...parts.options },
    ...boundData(widget, parts.data),
    ...(parts.interactions ? { interactions: parts.interactions } : {}),
  };
}

/**
 * To which converted widgets each problem of the converted page is owed. A conversion only changes
 * the parts of its widget (`options`, `data`, `interactions`), never its layout:
 * - a child that loses its place (`layout.parent`) is due to the conversion of its parent, which
 *   changed its areas, even if the child was also upgraded;
 * - another problem inside a converted widget is due to its conversion;
 * - the rest has no clear owner (a cap of the whole document, for example) and is owed to all the
 *   converted ones.
 */
export function culprits(
  problems: readonly { readonly path: string }[],
  page: Page,
  upgraded: ReadonlySet<number>,
): number[] {
  const index = new Map(page.widgets.map((widget, i) => [widget.id, i]));
  const out = new Set<number>();
  for (const { path } of problems) {
    const match = /^\/widgets\/(\d+)(\/.*)?$/.exec(path);
    const i = match ? Number(match[1]) : -1;
    const parent = match?.[2]?.startsWith("/layout/parent") ? page.widgets[i]?.layout.parent : null;
    const p = parent ? index.get(parent.widget) : undefined;
    if (p !== undefined && upgraded.has(p)) out.add(p);
    else if (!parent && upgraded.has(i)) out.add(i);
    else for (const u of upgraded) out.add(u);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * Validates a page document against the document (`validatePage`) and against the types of the
 * registry, each widget in its own version, without converting. The suite uses it: the conversion
 * is tested apart, against the pair of each example.
 */
export function validatePageWidgetsInVersion(
  raw: unknown,
  registry: WidgetRegistry,
): { readonly ok: true } | { readonly ok: false; readonly problems: readonly WidgetPageProblem[] } {
  const base = validatePage(raw);
  if (!base.ok) return base;
  const checked = checkWidgets(base.page, raw, registry);
  return checked.problems.length > 0
    ? { ok: false, problems: finishProblems(checked.problems) }
    : { ok: true };
}

/**
 * Validates a page document against the document (`validatePage`) and against the types of the
 * registry. It answers with all the problems, or with the page with each widget in the current
 * version of its type. It calls the load of no component.
 */
export function validatePageWidgets(raw: unknown, registry: WidgetRegistry): PageWidgetsValidation {
  const base = validatePage(raw);
  if (!base.ok) return base;
  const checked = checkWidgets(base.page, raw, registry);
  if (checked.problems.length > 0) return { ok: false, problems: finishProblems(checked.problems) };

  const upgradedWidgets: UpgradedWidget[] = [];
  const upgraded = new Set<number>();
  const failed: WidgetPageProblem[] = [];
  const failedAt = (i: number) => {
    const r = checked.resolved[i];
    const widget = base.page.widgets[i];
    if (!r || !widget) return;
    failed.push(
      problem(["widgets", i, "typeVersion"], "type_upgrade_failed", {
        type: widget.type,
        typeVersion: r.typeVersion,
      }),
    );
  };
  const widgets = base.page.widgets.map((widget, i) => {
    const r = checked.resolved[i];
    if (!r || r.typeVersion === r.definition.manifest.version) return widget;
    upgradedWidgets.push({
      id: widget.id,
      type: widget.type,
      from: r.typeVersion,
      to: r.definition.manifest.version,
    });
    upgraded.add(i);
    try {
      return upgradeWidget(widget, r.definition);
    } catch {
      failedAt(i);
      return widget;
    }
  });
  if (upgradedWidgets.length === 0) {
    return {
      ok: true,
      page: base.page,
      upgradedFrom: base.upgradedFrom,
      upgradedWidgets,
      warnings: base.warnings,
    };
  }
  if (failed.length === 0) {
    // The converted page is checked whole again: a conversion cannot leave it invalid.
    const converted = { schemaVersion: pageDocument.currentVersion, ...base.page, widgets };
    const again = validatePage(converted);
    let found: readonly { readonly path: string }[] = again.ok ? [] : again.problems;
    if (again.ok) {
      const second = checkWidgets(again.page, converted, registry);
      const stale = second.resolved.flatMap((r, i) =>
        r && r.typeVersion !== r.definition.manifest.version ? [{ path: `/widgets/${i}` }] : [],
      );
      found = [...second.problems, ...stale];
      if (found.length === 0) {
        return {
          ok: true,
          page: again.page,
          upgradedFrom: base.upgradedFrom,
          upgradedWidgets,
          warnings: base.warnings,
        };
      }
    }
    // No conversion touches the layout: that of the page as it arrived serves to know who is whose
    // parent.
    for (const i of culprits(found, base.page, upgraded)) failedAt(i);
  }
  return { ok: false, problems: finishProblems(failed) };
}

/**
 * The options of an already validated widget, with the default values of its type. It is what the
 * component receives. null if the type or the version are not there, or if the options do not pass.
 */
export function resolveWidgetOptions(registry: WidgetRegistry, widget: PageWidget): unknown {
  try {
    const parsed = registry.parseOptions(widget.type, widget.typeVersion, widget.options);
    return parsed?.success ? parsed.data : null;
  } catch {
    return null;
  }
}
