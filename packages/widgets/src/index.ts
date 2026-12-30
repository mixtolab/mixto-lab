/**
 * The widget contract (ADR 0157): manifest and declaration of each version of a type, the registry,
 * the check of a page document against the types and the contract suite.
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
export * from "./panel";
export * from "./registry";
export * from "./suite";
export * from "./view";

/** Package name, used by the smoke test. */
export const PACKAGE_NAME = "@mixto/widgets";
