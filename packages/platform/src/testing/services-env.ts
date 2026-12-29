/**
 * The real services the tests demand (ADR 0107). The rule lives in
 * `@mixto/connectors/testing/services-env`, which imports neither vitest nor Playwright, so that
 * connectors also use it without depending on this package (ADR 0119). It is re-exported here,
 * because the platform tests and the walkthroughs import it from `@mixto/platform/testing/services`.
 */
export * from "@mixto/connectors/testing/services-env";
