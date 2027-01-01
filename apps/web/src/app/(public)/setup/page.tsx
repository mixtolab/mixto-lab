import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PASSWORD_MIN_LENGTH } from "@/server/auth";
import {
  getPasses,
  getSignInProviders,
  inDesktopApp,
  usesSecureCookies,
} from "@/server/auth/instance";
import { isLoginError } from "@/server/auth/oidc-http";
import { passCookieName } from "@/server/auth/pass-cookies";
import { getDb } from "@/server/db";
import { hasAnyUser } from "@/server/setup";
import { setupAction } from "./actions";
import { SetupForm } from "./setup-form";

export async function generateMetadata() {
  const t = await getTranslations("setup");
  return { title: t("title") };
}

/**
 * First run: it only exists while the database has no users. Afterwards, 404. Whoever comes back
 * from a provider already has their account said, and goes on to name their space (ADR 0383).
 */
export default async function SetupPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[]; other?: string | string[] }>;
}) {
  if (await hasAnyUser(getDb())) notFound();
  const [{ error, other }, jar, providers] = await Promise.all([
    searchParams,
    cookies(),
    getSignInProviders(),
  ]);
  // `other`: they want to use another account than the one they came back with.
  const pass = other
    ? null
    : await getPasses().read("setup", jar.get(passCookieName("setup", usesSecureCookies()))?.value);
  const from = providers.find(({ id }) => id === pass?.provider);
  return (
    <SetupForm
      // With another account it starts over from the first step.
      key={pass && from ? "arrived" : "typed"}
      action={setupAction}
      passwordMin={PASSWORD_MIN_LENGTH}
      place={inDesktopApp() ? (process.platform === "darwin" ? "mac" : "computer") : "server"}
      providers={providers.map(({ id, kind, name }) => ({ id, kind, name }))}
      arrived={pass && from ? { kind: from.kind, name: pass.name, email: pass.email } : null}
      failed={isLoginError(error) ? error : null}
    />
  );
}
