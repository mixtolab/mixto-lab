/**
 * The fake Google of the walkthroughs (ADR 0383). The app reaches it through `google-de-prueba.ts`;
 * the browser, through the route of `conGoogle`: in both, the address seen is the real one.
 */
import type { BrowserContext } from "@playwright/test";
import {
  type FakeProvider,
  startFakeOidcProvider,
} from "../src/server/auth/testing/fake-oidc-provider";
import { FLOWS_GOOGLE_CLIENT_ID, FLOWS_GOOGLE_CLIENT_SECRET, FLOWS_GOOGLE_PORT } from "./env";

export const startFakeGoogle = (): Promise<FakeProvider> =>
  startFakeOidcProvider({
    brand: "google",
    port: FLOWS_GOOGLE_PORT,
    clientId: FLOWS_GOOGLE_CLIENT_ID,
    clientSecret: FLOWS_GOOGLE_CLIENT_SECRET,
  });

/** The browsers of this context find the fake Google at Google's address. */
export async function conGoogle(context: BrowserContext): Promise<void> {
  await context.route("https://accounts.google.com/**", async (route) => {
    const { pathname, search } = new URL(route.request().url());
    const answer = await fetch(`http://127.0.0.1:${FLOWS_GOOGLE_PORT}${pathname}${search}`, {
      redirect: "manual",
    });
    await route.fulfill({
      status: answer.status,
      headers: Object.fromEntries(answer.headers),
      body: await answer.text(),
    });
  });
}
