/**
 * The `test` of all the walkthroughs: Playwright's plus a watcher of the content policy (ADR 0058).
 * Each walkthrough imports it from here and not from `@playwright/test`; a test of `pnpm test`
 * (`src/e2e-rules.test.ts`) fails if any does not.
 *
 * The watcher listens to every page of every browser context, also of those a walkthrough opens
 * apart with `browser.newContext()`: the `securitypolicyviolation` event, which the browser fires
 * for each thing the policy blocks, and the console warnings that speak of the policy. When the
 * walkthrough ends, if it saw any, the walkthrough fails and lists them.
 */
import { type BrowserContext, test as base, expect } from "@playwright/test";

export type { APIRequestContext, BrowserContext, Page, Request } from "@playwright/test";
export { expect };

/** Name the page notifies the walkthrough with. It does not clash with anything of the app. */
const BINDING = "__recorridoAvisoDePolitica";

async function vigilar(context: BrowserContext, avisos: string[]): Promise<void> {
  await context.exposeBinding(BINDING, (source, aviso: unknown) => {
    avisos.push(`${source.page.url()}: ${String(aviso)}`);
  });
  await context.addInitScript((binding: string) => {
    window.addEventListener(
      "securitypolicyviolation",
      (event) => {
        const avisar: unknown = Reflect.get(window, binding);
        if (typeof avisar !== "function") return;
        const bloqueado = event.blockedURI || "en línea";
        avisar(
          `${event.effectiveDirective} bloqueó ${bloqueado} (${event.sourceFile}:${event.lineNumber}) ${event.sample}`,
        );
      },
      true,
    );
  }, BINDING);
  context.on("console", (message) => {
    if (/content security policy/i.test(message.text())) {
      avisos.push(`consola de ${message.page()?.url() ?? "?"}: ${message.text()}`);
    }
  });
}

export const test = base.extend<{
  /**
   * What the watcher saw in this walkthrough. Only the watcher's own test reads it (and empties
   * it); in the others, its not being empty at the end makes the walkthrough fail.
   */
  avisosDePolitica: string[];
}>({
  avisosDePolitica: [
    async ({ browser, context }, use) => {
      const avisos: string[] = [];
      await vigilar(context, avisos);
      const original = browser.newContext;
      browser.newContext = async (options) => {
        const created = await original.call(browser, options);
        await vigilar(created, avisos);
        return created;
      };
      try {
        await use(avisos);
      } finally {
        browser.newContext = original;
      }
      expect(avisos, "violaciones de la política de contenido en la consola").toEqual([]);
    },
    { auto: true },
  ],
});
