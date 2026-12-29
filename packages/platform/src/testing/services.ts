/**
 * `serviceSuite` for vitest (ADR 0107). The rule and the function live in
 * `@mixto/connectors/testing/services` (ADR 0119); they are re-exported here for the platform tests.
 */
export {
  type ServiceSuiteOptions,
  type ServiceSuiteRunner,
  serviceSuite,
} from "@mixto/connectors/testing/services";
