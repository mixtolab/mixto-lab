/**
 * The first thing the server runs, before serving any request: Next waits for `register()`.
 *
 * In Node, before anything else, everything printed to the console comes out as a log line, with
 * secrets masked (ADR 0123). An error nobody catches in a page, a route or an action is printed by
 * Next to the console, and that of a query brings the values that were sent, among them the session
 * token. Then the configuration is validated and the app starts (`instrumentation-node`).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { routeConsoleThroughLog } = await import("@mixto/core");
    routeConsoleThroughLog();
    await import("./instrumentation-node");
  }
}
