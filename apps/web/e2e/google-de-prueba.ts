/**
 * Loaded before the app in the walkthroughs installation with an identity provider and in the one of
 * the desktop app (`serve.ts`), and only there: what the app asks Google for goes to the fake Google the walkthrough brings up on this
 * machine (`FLOWS_GOOGLE_PORT`, ADR 0383). Everything else goes where it went.
 *
 * Why this way: Google's address is written in the app, because whoever sets it up does not have to
 * know it, and no setting changes it. This file is not part of the app, the same as
 * `origen-de-imagenes.ts`: its mark makes `scripts/test-widgets-in-build.mjs` fail if a build brings
 * it.
 */
import { FLOWS_GOOGLE_PORT } from "./env";

/** The mark of this harness: if it appears in a build, the build carries test code. */
export const TEST_GOOGLE_MARK = "mx-marca-prueba-google";

const GOOGLE = "https://accounts.google.com";
const real = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin !== GOOGLE) return real(input, init);
  const local = new URL(`${url.pathname}${url.search}`, `http://127.0.0.1:${FLOWS_GOOGLE_PORT}`);
  try {
    return await real(local, init);
  } catch (error) {
    throw new Error(`${TEST_GOOGLE_MARK}: the fake Google does not answer`, { cause: error });
  }
};
