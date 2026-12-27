/**
 * Zod, la primera vez que valida un objeto, prueba si puede armar con `Function` un validador más
 * rápido. La política de contenido no lo deja (ADR 0058). Con `jitless` no lo prueba.
 *
 * Se escribe en la configuración global de Zod sin importarlo: si el armazón lo importara, toda
 * pantalla lo descargaría, también el visor, que no lo usa (ADR 0166, el peso del visor). Zod usa
 * el objeto que ya esté en `globalThis.__zod_globalConfig`, o crea uno. Vale se cargue antes o
 * después. Es un detalle de la librería, en la versión fija del `package.json`:
 * `zod-jitless.test.ts` lo comprueba contra la librería instalada.
 */
export function setZodJitless(scope: object = globalThis): void {
  const holder = scope as { __zod_globalConfig?: { jitless?: boolean } };
  holder.__zod_globalConfig ??= {};
  holder.__zod_globalConfig.jitless = true;
}
