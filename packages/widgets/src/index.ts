/**
 * El contrato de widget (ADR 0157): manifiesto y declaración de cada versión de un tipo, el
 * registro, la revisión de un documento de página contra los tipos y la suite de contrato.
 */
export * from "./manifest";
export {
  type PageWidgetsValidation,
  resolveWidgetOptions,
  type UpgradedWidget,
  validatePageWidgets,
  WIDGET_PAGE_PROBLEM_REASONS,
  type WidgetPageProblem,
  type WidgetPageProblemReason,
} from "./page";
export * from "./registry";
export * from "./suite";
export * from "./view";

/** Nombre del paquete, usado por la prueba de humo. */
export const PACKAGE_NAME = "@mixto/widgets";
