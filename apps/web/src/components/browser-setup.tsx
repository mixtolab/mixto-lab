"use client";

import { documentNonce } from "@/lib/csp-nonce";
import { setZodJitless } from "@/lib/zod-jitless";

/**
 * Ajustes del lado del navegador que corren al cargar la app, antes de que nada valide datos o
 * abra un menú (ADR 0058).
 *
 * - Zod, la primera vez que valida un objeto, prueba si puede armar con `Function` un validador más
 *   rápido. La política de contenido no lo deja (no abre `'unsafe-eval'`), y el navegador avisa la
 *   violación aunque Zod la atrape. Con `jitless` no lo prueba y valida por el camino de siempre. Se
 *   pone sin importar Zod (`lib/zod-jitless.ts`), para que ninguna pantalla lo cargue por esto.
 * - Los menús y diálogos de Radix, al abrirse, traban el desplazamiento de la página con una
 *   etiqueta `<style>` que agregan a la página. La librería que la escribe le pone el nonce que
 *   encuentra en `__webpack_nonce__`, la variable que también leen otras librerías de estilos.
 *   Aquí esa variable devuelve el nonce del documento, el mismo que usan el tema y el editor, y lo
 *   lee en el momento: no depende de que el documento ya lo tenga al cargar este archivo.
 */
if (typeof document !== "undefined") {
  setZodJitless();
  Object.defineProperty(globalThis, "__webpack_nonce__", {
    get: documentNonce,
    // Quien escriba aquí querría poner el nonce, y el del documento es el que vale: se ignora,
    // en vez de fallar como falla escribir en una propiedad que solo se lee.
    set: () => {},
    configurable: true,
  });
}

export function BrowserSetup(): null {
  return null;
}
