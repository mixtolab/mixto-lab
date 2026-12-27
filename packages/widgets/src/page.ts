/**
 * El documento de página revisado contra los tipos de widget del registro (ADR 0157). Es la
 * segunda vuelta de `validatePage`: corre solo si la página pasó entera, igual que las reglas
 * cruzadas, y responde en el mismo formato (`{ path, reason, params }`, JSON Pointer sobre el
 * documento como llegó, tope de 100 problemas).
 *
 * Por cada widget:
 * - el tipo tiene que estar en el registro, y su versión no puede ser más nueva que la del tipo;
 * - se revisa contra la declaración de su propia versión, con las rutas de su forma;
 * - si su versión es anterior, se convierte hasta la actual y la página convertida se revisa de
 *   nuevo entera. La página guardada no cambia: quien guarda decide (tarea 5).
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
  type WidgetDefinition,
  type WidgetParts,
  type WidgetVersion,
} from "./manifest";
import type { WidgetOptionsParse, WidgetRegistry } from "./registry";

/** Razones propias de esta revisión. Las demás son las del documento de página. */
export const WIDGET_PAGE_PROBLEM_REASONS = [
  /** El tipo no está en el registro. `params.type`. */
  "unknown_widget_type",
  /** La versión del widget es más nueva que la del tipo. `params.typeVersion`, `currentVersion`. */
  "newer_type_version",
  /** El tipo no lleva datos y el widget trae `data`. */
  "data_not_allowed",
  /** El tipo no tiene esa ranura. `params.allowed`. */
  "unknown_slot",
  /** El campo tiene otro papel que el que pide la ranura. `params.expected`, `params.actual`. */
  "wrong_role",
  /** El tipo no acepta esa forma adicional. `params.allowed`. */
  "unknown_extra",
  /** El tipo (o esa forma adicional) no admite comparación. */
  "compare_not_allowed",
  /** El tipo no emite ese evento. `params.allowed`. */
  "unknown_event",
  /** El punto elegido se usa en un evento que no lo trae. `params.event`. */
  "event_without_point",
  /** `set_variable` sin `from` en un evento que no trae valor. `params.event`. */
  "event_without_value",
  /** El widget de `layout.parent` no es un contenedor. `params.type`. */
  "not_a_container",
  /** El contenedor no tiene esa área. `params.allowed`. */
  "unknown_area",
  /** La conversión a la versión actual del tipo falló: es un error del tipo, no del documento. */
  "type_upgrade_failed",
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
      /** La página con cada widget en la versión actual de su tipo. */
      readonly page: Page;
      readonly upgradedFrom: number | null;
      /** Los widgets que venían en una versión anterior de su tipo. */
      readonly upgradedWidgets: readonly UpgradedWidget[];
      readonly warnings: readonly PageProblem[];
    }
  | { readonly ok: false; readonly problems: readonly WidgetPageProblem[] };

interface Resolved {
  readonly definition: WidgetDefinition;
  readonly version: WidgetVersion;
  readonly typeVersion: number;
  /** Las opciones ya validadas, con sus valores por defecto; null si no pasaron. */
  options: unknown;
}

/** Tope de problemas de Zod que se traducen por widget: con más, se dice que son demasiados. */
const MAX_OPTION_ISSUES = MAX_DOCUMENT_PROBLEMS + 1;

/**
 * Las opciones de un widget contra el esquema de su versión, el que el registro armó desde la copia
 * congelada. Nunca lanza por demasiados problemas.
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
    // Zod junta los problemas de una parte con `push(...lista)`: con más de unos 125.000 pasa el
    // tope de argumentos (ADR 0151, «Segunda revisión»). El esquema lo escribe el autor del tipo;
    // el contrato no confía en que esté acotado: la página se rechaza y la revisión no cae.
    if (!(error instanceof RangeError)) throw error;
    out.push(problem([...at, "options"], "too_many_problems", { shown: 0 }));
    return { ok: false };
  }
  // El tipo y la versión ya se revisaron: el registro tiene su esquema.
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

/** Las referencias dentro de `options`: `{ kind: "field", field }` y `{ kind: "variable", name }`. */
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
    // Lo de un modelo trae un solo resultado: un tipo que exige otra forma no lo puede usar.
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
    // Con `hasOwn`: un nombre como `constructor` no puede encontrar lo heredado.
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

/** Las áreas: el padre es un contenedor con esa área, y un contenedor no repite un área. */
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
 * Revisa los widgets de una página ya validada. `raw` es el documento como llegó. Con `onError`,
 * lo que lance la revisión de un widget no cae sobre los demás: se le avisa a quien llama, y ese
 * widget queda sin resolver (lo usa el visor, `view.ts`). Sin él, se lanza.
 */
export function checkWidgets(
  page: Page,
  raw: unknown,
  registry: WidgetRegistry,
  onError?: (index: number, error: unknown) => void,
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

/** El enlace de datos de un widget ya convertido, en el lugar de donde salió. */
function boundData(
  widget: PageWidget,
  converted: PageWidget["data"],
): Pick<PageWidget, "data" | "modelData"> {
  const { modelData } = widget;
  if (modelData === undefined) return converted ? { data: converted } : {};
  // Con los dos, la página no vale: se deja como está para que su revisión lo diga.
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

/** Convierte las partes de un widget hasta la versión actual de su tipo. */
export function upgradeWidget(widget: PageWidget, definition: WidgetDefinition): PageWidget {
  // El tipo convierte las ranuras también de un enlace con un modelo: se le presentan como las de
  // un enlace con datos, y de lo que devuelva se toman las ranuras.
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
 * A qué widgets convertidos se le debe cada problema de la página convertida. Una conversión solo
 * cambia las partes de su widget (`options`, `data`, `interactions`), nunca su disposición:
 * - un hijo que pierde su lugar (`layout.parent`) es de la conversión de su padre, que cambió sus
 *   áreas, aunque el hijo también haya subido;
 * - otro problema dentro de un widget convertido es de su conversión;
 * - lo demás no tiene dueño claro (un tope del documento entero, por ejemplo) y se le debe a todos
 *   los convertidos.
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
 * Valida un documento de página contra el documento (`validatePage`) y contra los tipos del
 * registro, cada widget en su propia versión, sin convertir. Lo usa la suite: la conversión se
 * prueba aparte, contra el par de cada ejemplo.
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
 * Valida un documento de página contra el documento (`validatePage`) y contra los tipos del
 * registro. Responde con todos los problemas, o con la página con cada widget en la versión
 * actual de su tipo. No llama a la carga de ningún componente.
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
    // La página convertida se revisa de nuevo entera: una conversión no puede dejarla inválida.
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
    // La disposición no la toca ninguna conversión: la de la página como llegó sirve para saber
    // quién es el padre de quién.
    for (const i of culprits(found, base.page, upgraded)) failedAt(i);
  }
  return { ok: false, problems: finishProblems(failed) };
}

/**
 * Las opciones de un widget ya validado, con los valores por defecto de su tipo. Es lo que recibe
 * el componente. null si el tipo o la versión no están, o si las opciones no pasan.
 */
export function resolveWidgetOptions(registry: WidgetRegistry, widget: PageWidget): unknown {
  try {
    const parsed = registry.parseOptions(widget.type, widget.typeVersion, widget.options);
    return parsed?.success ? parsed.data : null;
  } catch {
    return null;
  }
}
