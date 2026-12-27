// Qué cuenta como una marca que salta, aísla o deja pendiente una prueba (ADR 0119). Las marcas se
// arman por partes, como en la regla: este archivo es una prueba y la compuerta lo lee.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { agregaMarcaDeSalto } from "./compuerta/estatica.mjs";

const p = (...partes) => partes.join("");
const AISLA = p("f", "it");
const SALTA_SI = p("s", "kip", "If");

describe("las marcas de salto de la compuerta", () => {
  it("una llamada que aísla o salta una prueba es marca", () => {
    for (const linea of [
      `${AISLA}("suma", () => {});`,
      `  ${AISLA} ("suma", () => {});`,
      `${AISLA}.each([1, 2])("suma %d", () => {});`,
      `it.${SALTA_SI}(lento)("suma", () => {});`,
      `${p("x", "it")}("suma", () => {});`,
      `${p("f", "describe")}("suma", () => {});`,
      `describe.${p("run", "If")}(rapido)("suma", () => {});`,
      `it.${SALTA_SI}?.(lento)("suma", () => {});`,
      `it.${SALTA_SI}!(lento)("suma", () => {});`,
      `${AISLA}<Contexto>("suma", () => {});`,
      `${AISLA}.each\`a\`("suma", () => {});`,
      `${AISLA}\`suma\`;`,
      `it["${SALTA_SI}"](lento)("suma", () => {});`,
      `describe['${p("run", "If")}'](rapido)("suma", () => {});`,
    ]) {
      assert.equal(agregaMarcaDeSalto(linea), true, linea);
    }
  });

  it("la misma palabra dentro de un nombre con guiones o de una frase no es marca", () => {
    for (const linea of [
      `const grilla = "grid-cols-[repeat(auto-${AISLA},minmax(10rem,1fr))]";`,
      `expect(clase).toContain("auto-${AISLA}");`,
      `const ancho = "w-${AISLA}";`,
      `const alto = "${AISLA}-content";`,
      `it("la cifra hace ${AISLA} en su celda", () => {});`,
      `const ${AISLA}s = medir(celda);`,
      `const pro${AISLA}able = 1;`,
      `const ajuste = re${AISLA}(datos);`,
      `const talla = out${AISLA}.talla;`,
      `const selector = ".w-${AISLA}.hidden";`,
    ]) {
      assert.equal(agregaMarcaDeSalto(linea), false, linea);
    }
  });

  it("las otras formas siguen siendo marca", () => {
    for (const linea of [
      `it.${p("s", "kip")}("suma", () => {});`,
      `it.${p("on", "ly")}("suma", () => {});`,
      `it.${p("to", "do")}("suma");`,
      `it["${p("s", "kip")}"]("suma", () => {});`,
      `it("suma", { ${p("s", "kip")}: true }, () => {});`,
    ]) {
      assert.equal(agregaMarcaDeSalto(linea), true, linea);
    }
  });

  it("un título o un texto entre comillas que nombra una marca no lo es", () => {
    const PENDIENTE = p("to", "do");
    const SOLO = p("on", "ly");
    for (const linea of [
      `it("tiene de ${PENDIENTE}: aceptados y rechazados", () => {});`,
      `  const texto = 'de ${PENDIENTE}: un poco';`,
      `it("usa it.${SOLO} en el texto", () => {});`,
      `const codigo = 'it["${SALTA_SI}"](lento)';`,
      `const nota = "{ ${p("s", "kip")}: true } / y </p>";`,
      `it("con \\"comillas\\" y ${PENDIENTE}: algo", () => {});`,
    ]) {
      assert.equal(agregaMarcaDeSalto(linea), false, linea);
    }
  });

  it("ante la duda de dónde empieza un texto, la marca se sigue viendo", () => {
    const PENDIENTE = p("to", "do");
    const SALTO = p("s", "kip");
    for (const [linea, donde] of [
      [`it("suma", { ${PENDIENTE}: true }, () => {});`],
      [`it("de ${PENDIENTE}: un poco", { ${PENDIENTE}: "falta" }, () => {});`],
      [`if (x) /'/.test(x); it.${SALTO}("a'")`],
      [`const p = <p>don't</p>; it.${SALTO}("it's", f);`, { ruta: "a.test.tsx" }],
      [`x(); //\u2028it.${SALTO}("b", f);`],
      [`don't \${it.${SALTO}("a")} won't`],
      [`' + it.${SALTO}("a") + '`, { previa: "const s = 'sigue \\" }],
      [`' */ it.${SALTO}("a"); /* '`],
      // Lo que no es una cadena entre comillas queda como estaba: plantillas, regex, comentarios.
      [`const t = \`de ${PENDIENTE}: un poco\`;`],
      [`sumar(); // falta ${PENDIENTE}: revisar`],
    ]) {
      assert.equal(agregaMarcaDeSalto(linea, donde), true, linea);
    }
  });
});
