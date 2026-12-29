/**
 * Zod, the first time it validates an object, tries whether it can build a faster validator with
 * `Function`. The content policy does not let it (ADR 0058). With `jitless` it does not try.
 *
 * It is written in Zod's global configuration without importing it: if the shell imported it, every
 * screen would download it, also the viewer, which does not use it (ADR 0166, the viewer weight).
 * Zod uses the object already in `globalThis.__zod_globalConfig`, or creates one. It works whether
 * it loads before or after. It is a detail of the library, in the fixed version of `package.json`:
 * `zod-jitless.test.ts` checks it against the installed library.
 */
export function setZodJitless(scope: object = globalThis): void {
  const holder = scope as { __zod_globalConfig?: { jitless?: boolean } };
  holder.__zod_globalConfig ??= {};
  holder.__zod_globalConfig.jitless = true;
}
