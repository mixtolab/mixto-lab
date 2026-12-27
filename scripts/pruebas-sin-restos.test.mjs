// Las pruebas no dejan nada en el disco de quien las corre (ADR 0235).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const leer = (ruta) => readFileSync(new URL(`../${ruta}`, import.meta.url), "utf8");

describe("las pruebas no dejan restos", () => {
  // El comando `tsx` mata al proceso que corre si no contesta un aviso de cierre en 30 ms: con la
  // máquina cargada, `serve.ts` no alcanzaba a borrar sus carpetas temporales.
  it("nada lanza `serve.ts` con el comando `tsx`", () => {
    for (const ruta of ["apps/web/playwright.config.ts", "apps/web/e2e/medir-vara.ts"]) {
      const fuente = leer(ruta);
      assert.match(fuente, /--import(",\s*"| )tsx(",\s*"| )e2e\/serve\.ts/, ruta);
      assert.doesNotMatch(fuente, /exec(",\s*"| )tsx/, ruta);
    }
  });

  // Sin `-v`, borrar un contenedor de Postgres deja su volumen de datos suelto.
  it("la prueba de la imagen borra sus contenedores con sus volúmenes", () => {
    const fuente = leer("deploy/server/image-connectors.test.mjs");
    const borrados = fuente.match(/\[\s*"rm",[^\]]*\]/g) ?? [];
    assert.ok(borrados.length >= 2);
    for (const borrado of borrados) assert.match(borrado, /"-v"/);
  });
});
