/** The code the browser downloads during a walkthrough. */
import type { Page } from "@playwright/test";

export interface Guion {
  readonly url: string;
  readonly texto: string;
}

/**
 * Saves each JavaScript script the browser receives from now on. The browser discards a body if the
 * page navigates before reading it: each read saves how it came out and the failure reaches whoever
 * asks for the scripts. A read nobody asks for does not bring down the test.
 */
export function anotarGuiones(page: Page): () => Promise<Guion[]> {
  const lecturas: Promise<Guion | Error>[] = [];
  page.on("response", (response) => {
    if (response.request().resourceType() !== "script") return;
    const url = response.url();
    lecturas.push(
      response.text().then(
        (texto) => ({ url, texto }),
        (cause: unknown) => new Error(`No se pudo leer el guion ${url}`, { cause }),
      ),
    );
  });
  return async () =>
    (await Promise.all(lecturas)).map((lectura) => {
      if (lectura instanceof Error) throw lectura;
      return lectura;
    });
}
