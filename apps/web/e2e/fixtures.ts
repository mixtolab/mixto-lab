/**
 * El `test` de todos los recorridos: el de Playwright más un vigilante de la política de
 * contenido (ADR 0058). Cada recorrido lo importa de aquí y no de `@playwright/test`; una prueba
 * de `pnpm test` (`src/e2e-rules.test.ts`) falla si alguno no lo hace.
 *
 * El vigilante escucha cada página de cada contexto del navegador, también de los que un
 * recorrido abre aparte con `browser.newContext()`: el evento `securitypolicyviolation`, que el
 * navegador dispara por cada cosa que la política bloquea, y los avisos de la consola que hablan de
 * la política. Al terminar el recorrido, si vio alguno, el recorrido falla y los lista.
 */
import { type BrowserContext, test as base, expect } from "@playwright/test";

export type { APIRequestContext, BrowserContext, Page, Request } from "@playwright/test";
export { expect };

/** Nombre con que la página le avisa al recorrido. No choca con nada de la app. */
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
   * Lo que el vigilante vio en este recorrido. Solo la prueba del propio vigilante lo lee (y lo
   * vacía); en los demás, que no esté vacío al terminar hace fallar el recorrido.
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
