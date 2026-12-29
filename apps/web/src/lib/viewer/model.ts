/**
 * La página como la recibe el navegador para dibujarla (ADR 0166). La arma el servidor
 * (`server/page-viewer.ts`) desde la versión publicada. No trae ids de datasets, parámetros ni
 * filtros: el navegador pide los datos por el id del widget y el servidor lee su enlace del
 * documento guardado. Tampoco trae lo que la persona no puede ver.
 */
import type { PageBreakpoint, PageVariableType } from "@mixto/core";
import type { UrlVariable } from "./variables-url";

export interface ViewBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Un valor suelto del documento o de una celda. */
export type ViewScalar = string | number | boolean | null;

/** Qué pasa una navegación a la otra página, con la forma del documento. */
export type ViewPass =
  | { readonly kind: "variable"; readonly name: string }
  | { readonly kind: "value"; readonly value: ViewScalar | readonly ViewScalar[] }
  | { readonly kind: "point"; readonly field: string };

/**
 * Una interacción del documento como la recibe el navegador (ADR 0195). `open_page` trae el nombre
 * en la dirección de la página de destino, no su id: `null` si no existe en el espacio o no está
 * publicada, y entonces el clic no navega.
 */
export type ViewInteraction =
  | {
      readonly on: string;
      readonly action: "set_variable";
      readonly variable: string;
      /** El campo del punto elegido, o `null` para el valor del control. */
      readonly from: string | null;
    }
  | {
      readonly on: string;
      readonly action: "clear_variables";
      readonly variables: readonly string[];
    }
  | {
      readonly on: string;
      readonly action: "open_page";
      readonly slug: string | null;
      readonly pass: Readonly<Record<string, ViewPass>>;
    };

export type ViewFrame = "card" | "plain" | "bare";

export interface ViewWidget {
  readonly id: string;
  readonly type: string;
  readonly title: string | null;
  readonly layout: Readonly<Record<PageBreakpoint, ViewBox>>;
  /** Dentro de qué contenedor y en cuál de sus áreas va. */
  readonly parent: { readonly widget: string; readonly area: string } | null;
  /** Las áreas de un contenedor, o `null` si no lo es. */
  readonly areas: readonly string[] | null;
  /** Si se le piden datos al servidor. */
  readonly hasData: boolean;
  /** `unavailable`: su tipo no está o la revisión no lo deja dibujar. Se muestra solo su error. */
  readonly status: "ready" | "unavailable";
  /**
   * El marco de su celda (ADR 0292): `card`, una tarjeta con su título; `bare`, sin tarjeta y del
   * alto de lo que tiene, para que los filtros de la página vayan en una fila, como en la muestra
   * aprobada. `plain` (ADR 0296): a container, without a card because what it holds already has its
   * own.
   */
  readonly frame: ViewFrame;
  /** Las opciones resueltas de un widget listo; `null` si no está disponible. */
  readonly options: unknown;
  /** Las variables de las que dependen sus datos: solo al cambiar una se vuelven a pedir. */
  readonly uses: readonly string[];
  /** Sus interacciones, en el orden del documento; vacío si no tiene o no está disponible. */
  readonly interactions: readonly ViewInteraction[];
}

/** Una variable de la página con el valor que se está viendo. */
export interface ViewVariable extends UrlVariable {
  /** Su etiqueta, o su nombre. */
  readonly label: string;
  /** Si su último valor se recuerda por persona. */
  readonly remember: boolean;
  readonly type: PageVariableType;
  /** De qué son los elementos de una `list`; `null` en las demás. */
  readonly itemType: "text" | "number" | null;
  /** Los candidatos de una variable `field`, con su etiqueta; vacío en las demás. */
  readonly choices: readonly { readonly field: string; readonly label: string }[];
}

export type ViewMaxWidth = "narrow" | "medium" | "wide" | "full";

export interface ViewPage {
  readonly id: string;
  readonly versionId: string;
  readonly title: string;
  readonly description: string | null;
  readonly maxWidth: ViewMaxWidth;
  /** En el orden del documento. */
  readonly widgets: readonly ViewWidget[];
  readonly variables: readonly ViewVariable[];
  /** The dates the page is showing, for the widgets that name them (ADR 0297). */
  readonly period?: { readonly from: string; readonly to: string } | null;
  /** Etiquetas de las variables cuyo valor en la dirección no sirvió. */
  readonly rejected: readonly string[];
  /** La dirección nombraba variables que la página no tiene. */
  readonly unknownVariables: boolean;
}
