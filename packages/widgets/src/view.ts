/**
 * Lo que necesita quien dibuja una página (el visor, tarea 9; ADR 0166).
 *
 * `preparePageWidgets` es la revisión de `validatePageWidgets` widget por widget. Publicar exige
 * que la página pase entera; dibujarla, no: entre la publicación y la lectura se pudo quitar un
 * tipo o cambiar una conversión, y un widget con problemas queda aislado sin afectar a los demás.
 * Aquí un widget con problemas sale como `unavailable` y los otros salen listos.
 *
 * También se declara qué recibe el componente de un widget (`WidgetViewProps`), sin depender de
 * ninguna librería de interfaz.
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
import { areasOf, type WidgetCategory } from "./manifest";
import {
  checkWidgets,
  culprits,
  resolveWidgetOptions,
  upgradeWidget,
  WIDGET_PAGE_PROBLEM_REASONS,
  type WidgetPageProblemReason,
} from "./page";
import type { WidgetRegistry } from "./registry";

// ── Lo que recibe el componente ──────────────────────────────────────────────────────

export interface WidgetColumn {
  readonly name: string;
  readonly type: DatasetColumnType;
  /** `null` para una columna del resultado cuando la forma no agrupa ni agrega. */
  readonly role: PageFieldRole | null;
  /** Llega vacía por la clase de la columna de la que sale (ADR 0032). */
  readonly masked?: true | undefined;
  /**
   * El ajuste de forma, de decimales, de moneda y de unidad de la columna del dataset (ADR 0038
   * y 0223), si la columna del resultado sale de una y conserva su significado. Sin ellos manda el
   * tipo (`resolveFormat`).
   */
  readonly format?: DatasetColumn["format"] | undefined;
  readonly decimals?: DatasetColumn["decimals"] | undefined;
  readonly currency?: DatasetColumn["currency"] | undefined;
  readonly unit?: DatasetColumn["unit"] | undefined;
  /**
   * La cifra sale de una división: un promedio, una razón, una participación o el acumulado de una
   * de ellas. Sin decimales elegidos se escribe corta (`resolveFormat`, ADR 0261).
   */
  readonly divided?: true | undefined;
  /**
   * El rótulo de la columna del dataset, el nombre que la persona le dio para quien mira. Viaja
   * con la misma regla que el formato. Sin él, un widget nunca dibuja `name`, que es el nombre
   * técnico: dice una clave de idioma neutra o nada (ADR 0193, «El nombre de una columna»).
   */
  readonly label?: string | undefined;
  /**
   * Cómo sale la columna: `value`, el valor de cada fila del dataset tal cual; o la agregación de
   * su medida. Con esto un widget sabe si puede juntar él algunas de sus filas (el total de lo
   * filtrado, ADR 0243): sumas, conteos, mínimos y máximos se pueden; promedios y distintos, no.
   * Sin él (una llave de grupo, un calculado), no se junta.
   */
  readonly agg?: "value" | (typeof AGGREGATIONS)[number] | undefined;
}

/**
 * El resultado de una forma, como lo entrega el motor de forma del servidor (`ShapedResult` de
 * `@mixto/query`; una prueba de la app comprueba que los dos calzan). Los valores llegan como
 * viajan: el componente les da formato con la función única del producto (ADR 0164), nunca con
 * uno propio.
 */
export interface WidgetResult {
  readonly columns: readonly WidgetColumn[];
  readonly rows: readonly (readonly unknown[])[];
  /** Ranura → los campos que la ocupan. */
  readonly slots: Readonly<Record<string, readonly string[]>>;
  /** Qué fila es la del «resto», o `null`. */
  readonly restRow: number | null;
  readonly rowsBeforeLimit: number;
  /** El resultado venía cortado: estas filas no son todas. El visor lo dice. */
  readonly truncated: boolean;
  /**
   * La comparación de período o contra otra medida (ADR 0162), si la forma la pidió. `failed` si
   * no se pudo calcular: los datos actuales llegan igual y el widget lo dice. Sin la clave, no se
   * comparó.
   */
  readonly comparison?: WidgetComparison | { readonly failed: true } | undefined;
}

/** La comparación de una forma: con qué valor se compara cada celda (ADR 0162 y 0264). */
export interface WidgetComparison {
  /**
   * Las fechas de cada lado, para que la pantalla diga contra qué compara. `null` al comparar contra
   * otra medida: no hay períodos.
   */
  readonly periods: {
    readonly current: { readonly from: string; readonly to: string };
    /** El rango con que se compara, o `null` si ninguna fecha tiene con qué. */
    readonly comparison: { readonly from: string; readonly to: string } | null;
    /** El período actual todavía no termina: la comparación es contra períodos enteros. */
    readonly inProgress: boolean;
  } | null;
  /** Contra qué se compara, para nombrarlo: el período anterior, el año anterior, otra medida… */
  readonly against: {
    readonly kind: "previous_period" | "previous_year" | "shift" | "calendar" | "measure";
    /** Con `measure`, la columna del dataset con que se compara. */
    readonly field?: string | undefined;
  };
  /** Los campos comparados. */
  readonly measures: readonly string[];
  /**
   * Por cada fila de `rows`, en su orden, el valor con que se compara cada campo de `measures`, como
   * viaja. `null`: no hay.
   */
  readonly values: readonly (readonly unknown[])[];
}

export interface WidgetData {
  /** La forma principal (`data`). */
  readonly main: WidgetResult;
  /** Las formas adicionales (`data.extra`), por su nombre. */
  readonly extra: Readonly<Record<string, WidgetResult>>;
}

/** Los ajustes del espacio con que se escriben los datos. Son datos planos. */
export interface WidgetFormatEnvironment extends FormatEnvironment {
  /** El día en que empieza la semana del espacio, de 1 (lunes) a 7. */
  readonly weekStart: number;
  /**
   * El idioma del espacio: de él depende el orden del texto, que no es cosa del formato con que se
   * escriben números y fechas. Sin él, se ordena con `locale`.
   */
  readonly language?: string | undefined;
}

/**
 * Cómo escribe un widget sus valores. El visor entrega solo esto: la función de formato
 * (`@mixto/core/format`) la importa el componente, así viaja con el código del tipo y no con la
 * carga inicial. Se arma con `tolerantFormatter(environment)`.
 */
export interface WidgetFormat {
  /** El idioma, la zona horaria y la moneda **del espacio**, no los de quien mira. */
  readonly environment: WidgetFormatEnvironment;
  /** El texto de un valor que no se puede escribir, en el idioma de la pantalla. */
  readonly reasonText: (reason: FormatReason) => string;
}

/**
 * Una variable de la página como la ve un widget que la nombra en sus interacciones (ADR 0195):
 * lo que muestra un control, o un filtro activo. Un widget no ve las demás.
 */
export interface WidgetVariable {
  readonly name: string;
  /** Su etiqueta, o su nombre. */
  readonly label: string;
  readonly type: PageVariableType;
  /** De qué son los elementos de una variable `list`; `null` en las demás. */
  readonly itemType: "text" | "number" | null;
  /** El valor que se está viendo, con la forma del valor por defecto del documento. */
  readonly value: PageVariableValue;
  /** Si ese valor es el de la página. */
  readonly isDefault: boolean;
  /** Los candidatos de una variable `field`; vacío en las demás. */
  readonly choices: readonly { readonly field: string; readonly label: string }[];
}

/** Lo que un evento declarado hace en esta página, según las interacciones del documento. */
export interface WidgetEventUse {
  /** Las variables que escribe con el valor del control (`set_variable` sin `from`). */
  readonly writes: readonly string[];
  /** Las que escribe con un campo del punto elegido (`set_variable` con `from`). */
  readonly selects: readonly string[];
  /** Las que vuelve al valor de la página (`clear_variables`). */
  readonly clears: readonly string[];
  /** Si abre otra página (`open_page`). */
  readonly opens: boolean;
}

/** Lo que acompaña a un evento. Cada acción toma lo suyo; lo que no usa se ignora. */
export interface WidgetEventDetail {
  /** El valor que eligió la persona en un control. Uno que no calza con la variable no se aplica. */
  readonly value?: PageVariableValue;
  /** El punto elegido: el índice de una fila de `data.main.rows`. */
  readonly row?: number;
  /** De las variables que el evento limpia, cuáles; sin esto, todas. */
  readonly only?: readonly string[];
}

/**
 * Cómo un widget lee y cambia el estado de la página. No recibe la página ni la dirección: solo
 * lo que sus propias interacciones nombran, y un `emit` que el visor resuelve con el documento.
 */
export interface WidgetInteractions {
  /** Por nombre de evento. Un evento sin interacciones no está: emitirlo no hace nada. */
  readonly events: Readonly<Record<string, WidgetEventUse>>;
  /** Las variables que nombran sus interacciones, por nombre. */
  readonly variables: Readonly<Record<string, WidgetVariable>>;
  readonly emit: (event: string, detail?: WidgetEventDetail) => void;
}

/**
 * Las propiedades de todo componente de widget. El visor solo lo dibuja con datos que sirven: los
 * estados (cargando, sin datos, error, sin permiso, truncado, atrasado) los pone él (D5), y un
 * componente nunca los dibuja. `Node` es lo que dibuja la librería de interfaz.
 */
/** Calendar dates (`YYYY-MM-DD`), both ends included. */
export interface WidgetPeriod {
  readonly from: string;
  readonly to: string;
}

export interface WidgetViewProps<Node = unknown> {
  /** El identificador del widget en la página. */
  readonly id: string;
  /** El nombre del tipo, como en el documento. */
  readonly type: string;
  /** Las opciones ya validadas, con los valores por defecto de su tipo (`resolveWidgetOptions`). */
  readonly options: unknown;
  /** `null` si el widget no lleva datos. */
  readonly data: WidgetData | null;
  /** El idioma de la pantalla: el de la persona. Los valores no se escriben con él. */
  readonly locale: string;
  readonly format: WidgetFormat;
  /** Un contenedor: lo que va en cada una de sus áreas. Vacío en los demás. */
  readonly areas: Readonly<Record<string, Node>>;
  /**
   * Sus eventos y las variables que nombran (ADR 0195). Es opcional: un widget que no emite
   * eventos no la lee, y quien lo dibuja (el visor, una prueba) puede no pasarla. El visor la pasa
   * siempre; sin interacciones en el documento llega con `events` y `variables` vacíos.
   */
  readonly interactions?: WidgetInteractions | undefined;
  /**
   * Las imágenes que declara su tipo (`images`, ADR 0212), servidas por la app: el navegador nunca
   * llama al origen de la imagen. Opcional, como `interactions`: el visor la pasa siempre.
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
   * La dirección del propio origen para la imagen de la opción `image` (su camino concreto:
   * `image`, `columns.2.image`) y, si nombra un campo, de la fila `row` de la forma principal.
   */
  readonly src: (image: string, row?: number) => string;
}

// ── La página, widget por widget ─────────────────────────────────────────────────────

export type UnavailableReason =
  | WidgetPageProblemReason
  /** Falla con una razón del documento de página (estructura de `options`, ranuras…). */
  | "invalid_widget"
  /** La revisión de este widget lanzó: es un error del tipo o de la app. */
  | "check_failed";

export type PreparedWidget =
  | {
      readonly status: "ready";
      /** En la versión actual de su tipo. */
      readonly widget: PageWidget;
      /** Con los valores por defecto de su tipo: lo que recibe el componente. */
      readonly options: unknown;
      /** Los nombres de sus áreas, o `null` si no es un contenedor. */
      readonly areas: readonly string[] | null;
      /** La categoría de su tipo: de ella sale el marco de su celda (ADR 0292). */
      readonly category: WidgetCategory;
    }
  | {
      readonly status: "unavailable";
      /** Como llegó en el documento. */
      readonly widget: PageWidget;
      readonly reason: UnavailableReason;
    };

export type PreparedPage =
  | {
      readonly ok: true;
      readonly page: Page;
      /** En el orden del documento. */
      readonly widgets: readonly PreparedWidget[];
      /** Lo que lanzó la revisión de un widget, para el registro del servidor. */
      readonly errors: readonly { readonly widget: string; readonly error: unknown }[];
    }
  /** El documento entero no valida: no hay nada que dibujar. */
  | { readonly ok: false; readonly problems: readonly PageProblem[] };

const INDEX_OF = /^\/widgets\/(\d+)(?:\/|$)/;

const indexOf = (path: string): number => Number(INDEX_OF.exec(path)?.[1] ?? -1);

/**
 * Prepara una página publicada para dibujarla. Nunca cambia lo guardado. Un widget sale
 * `unavailable` cuando `validatePageWidgets` habría rechazado la página por él, o cuando la
 * revisión de ese widget lanza.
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

  const first = checkWidgets(base.page, raw, registry, failed);
  for (const found of first.problems) mark(found.path, found.reason);

  // Convertir lo que está en una versión anterior. Una conversión que deja la página inválida
  // se descarta y se prueba de nuevo sin ella: cada vuelta marca al menos un widget más, así que
  // el tope es una vuelta por widget y una más.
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
      const second = checkWidgets(again.page, converted, registry, failed);
      const stale = second.resolved.flatMap((r, i) =>
        r && r.typeVersion !== r.definition.manifest.version ? [{ path: `/widgets/${i}` }] : [],
      );
      // Lo que ya estaba mal no es culpa de una conversión.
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
  // Si el tope se agotara, lo que quedó sin convertir no se dibuja con la versión equivocada.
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
    };
  });
  return { ok: true, page, widgets: prepared, errors };
}

function reasonOf(reason: string): UnavailableReason {
  return (WIDGET_PAGE_PROBLEM_REASONS as readonly string[]).includes(reason)
    ? (reason as WidgetPageProblemReason)
    : "invalid_widget";
}
