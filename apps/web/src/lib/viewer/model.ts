/**
 * The page as the browser receives it to draw it (ADR 0166). The server builds it
 * (`server/page-viewer.ts`) from the published version. It brings no dataset ids, parameters or
 * filters: the browser asks for data by the widget id and the server reads its link from the saved
 * document. Nor does it bring what the person cannot see.
 */
import type { PageBreakpoint, PageVariableType } from "@mixto/core";
import type { UrlVariable } from "./variables-url";

export interface ViewBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A loose value of the document or of a cell. */
export type ViewScalar = string | number | boolean | null;

/** What one navigation passes to the other page, with the document's shape. */
export type ViewPass =
  | { readonly kind: "variable"; readonly name: string }
  | { readonly kind: "value"; readonly value: ViewScalar | readonly ViewScalar[] }
  | { readonly kind: "point"; readonly field: string };

/**
 * A document interaction as the browser receives it (ADR 0195). `open_page` brings the name in the
 * address of the destination page, not its id: `null` if it does not exist in the workspace or is
 * not published, and then the click does not navigate.
 */
export type ViewInteraction =
  | {
      readonly on: string;
      readonly action: "set_variable";
      readonly variable: string;
      /** The field of the chosen point, or `null` for the control's value. */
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

export type ViewFrame = "card" | "plain" | "bare" | "text";

export interface ViewWidget {
  readonly id: string;
  readonly type: string;
  readonly title: string | null;
  readonly layout: Readonly<Record<PageBreakpoint, ViewBox>>;
  /** Inside which container and in which of its areas it goes. */
  readonly parent: { readonly widget: string; readonly area: string } | null;
  /** The areas of a container, or `null` if it is not one. */
  readonly areas: readonly string[] | null;
  /** The controls of the page that go on the line of its bar, in order (ADR 0421). */
  readonly beside?: readonly string[] | undefined;
  /** Whether data is asked of the server. */
  readonly hasData: boolean;
  /**
   * `unavailable`: its type is not there or the check does not let it be drawn. Only its error is
   * shown.
   */
  readonly status: "ready" | "unavailable";
  /**
   * The frame of its cell (ADR 0292): `card`, a card with its title; `bare`, without a card and as
   * tall as what it holds, so the page filters go in one row, as in the approved sample. `plain`
   * (ADR 0296): a container, without a card because what it holds already has its own.
   */
  readonly frame: ViewFrame;
  /** The resolved options of a ready widget; `null` if it is not available. */
  readonly options: unknown;
  /** The variables its data depend on: only on changing one are they asked again. */
  readonly uses: readonly string[];
  /**
   * Only in the editor: changes when what it asks for changes, without saying what it is. A page
   * that is being edited asks again only for the data of that widget (ADR 0329).
   */
  readonly asks?: string | undefined;
  /**
   * Only in the editor, and only if the document has it in an earlier version of its type: its parts
   * in today's version, which is what the panel changes (ADR 0329).
   */
  readonly converted?: Readonly<Record<string, unknown>> | undefined;
  /** Its interactions, in document order; empty if it has none or is not available. */
  readonly interactions: readonly ViewInteraction[];
}

/** A page variable with the value being seen. */
export interface ViewVariable extends UrlVariable {
  /** Its label, or its name. */
  readonly label: string;
  /** Whether its last value is remembered per person. */
  readonly remember: boolean;
  readonly type: PageVariableType;
  /** What the items of a `list` are; `null` in the others. */
  readonly itemType: "text" | "number" | null;
  /**
   * The candidates of a `field` variable, and what a `choice` one offers if the page says it, with their
   * label; empty in the others.
   */
  readonly choices: readonly { readonly field: string; readonly label: string }[];
}

export type ViewMaxWidth = "narrow" | "medium" | "wide" | "full";

export interface ViewPage {
  readonly id: string;
  readonly versionId: string;
  readonly title: string;
  readonly description: string | null;
  readonly maxWidth: ViewMaxWidth;
  /** In document order. */
  readonly widgets: readonly ViewWidget[];
  readonly variables: readonly ViewVariable[];
  /** The dates the page is showing, for the widgets that name them (ADR 0297). */
  readonly period?: { readonly from: string; readonly to: string } | null;
  /** Labels of the variables whose value in the address did not serve. */
  readonly rejected: readonly string[];
  /** The address named variables the page does not have. */
  readonly unknownVariables: boolean;
}
