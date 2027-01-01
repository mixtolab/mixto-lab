"use server";

import { createLogger, isAppError } from "@mixto/core";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { workspaceHref } from "@/lib/nav";
import { fieldErrors, settingsFromForm, workspaceSettingsSchema } from "@/lib/workspace-settings";
import {
  assertPasswordAllowed,
  createUserWithIdentity,
  createUserWithPassword,
  normalizeEmail,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  passwordErrorKey,
  startSession,
} from "@/server/auth";
import { getPasses, usesSecureCookies } from "@/server/auth/instance";
import {
  LAST_WAY_ATTRIBUTES,
  LAST_WAY_COOKIE,
  LAST_WAY_PASSWORD,
  passCookieName,
} from "@/server/auth/pass-cookies";
import { nameFromEmail } from "@/server/auth/users";
import { getDb } from "@/server/db";
import { isUniqueViolation } from "@/server/db-errors";
import { createFirstOwner, type FirstOwnerInput, hasAnyUser } from "@/server/setup";
import type { SetupState } from "./types";

const ownerSchema = z.object({
  ownerName: z.string().trim().min(1, "required").max(120, "tooLong"),
  email: z.string().trim().max(254, "tooLong").email("email"),
  password: z
    .string()
    .min(PASSWORD_MIN_LENGTH, "passwordShort")
    .max(PASSWORD_MAX_LENGTH, "tooLong"),
});
type Owner = z.infer<typeof ownerSchema>;

function text(form: FormData, key: string): string {
  const v = form.get(key);
  return typeof v === "string" ? v : "";
}

/** What is wrong with the account that was typed, or the account. */
function readOwner(form: FormData): { owner: Owner } | { errors: SetupState["errors"] } {
  const parsed = ownerSchema.safeParse({
    ownerName: text(form, "ownerName"),
    email: text(form, "email"),
    password: text(form, "password"),
  });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const { ownerName, email, password } = parsed.data;
  try {
    assertPasswordAllowed(password, { email: normalizeEmail(email), name: ownerName });
  } catch (error) {
    // The password is one of the common ones or is built with the email or the name: which is said.
    const key = passwordErrorKey(error);
    if (key === null) throw error;
    return { errors: { password: key } };
  }
  return { owner: parsed.data };
}

/**
 * First run, in its two steps (ADR 0383). The first one only looks at the account. The second one
 * creates the owner person, with their password or with the identity their provider confirmed, and
 * their workspace; it leaves them signed in and takes them to their home. With an existing user it
 * answers 404, the same as the page.
 */
export async function setupAction(prev: SetupState, form: FormData): Promise<SetupState> {
  if (await hasAnyUser(getDb())) notFound();
  const withProvider = text(form, "with") === "provider";
  const settingsInput = settingsFromForm(form);
  // What was typed goes back to the form if there are errors; the password does not.
  const values =
    text(form, "step") === "space"
      ? Object.fromEntries(Object.entries(settingsInput).map(([k, v]) => [k, String(v ?? "")]))
      : prev.values;

  const jar = await cookies();
  const passes = getPasses();
  const secure = usesSecureCookies();
  let createOwner: FirstOwnerInput["createOwner"];
  let way: string;
  if (withProvider) {
    const pass = await passes.read("setup", jar.get(passCookieName("setup", secure))?.value);
    if (!pass) return { step: "account", values, errors: { form: "providerExpired" } };
    const { providerId, sub, email, name } = pass;
    way = pass.provider;
    createOwner = (tx) =>
      createUserWithIdentity(tx, {
        email,
        name: nameFromEmail(name, email),
        emailVerified: true,
        identity: { providerId, sub },
      });
  } else {
    const read = readOwner(form);
    if ("errors" in read) return { step: "account", values, errors: read.errors };
    if (text(form, "step") !== "space") return { step: "space", values, errors: {} };
    const { ownerName, email, password } = read.owner;
    way = LAST_WAY_PASSWORD;
    createOwner = (tx) =>
      createUserWithPassword(tx, { name: ownerName, email: normalizeEmail(email), password });
  }

  const settings = workspaceSettingsSchema.safeParse(settingsInput);
  if (!settings.success) return { step: "space", values, errors: fieldErrors(settings.error) };

  let created: { workspaceSlug: string; userId: string };
  try {
    created = await createFirstOwner(getDb(), { workspace: settings.data, createOwner });
  } catch (error) {
    if (isUniqueViolation(error, "workspace_slug_unique")) {
      return { step: "space", values, errors: { slug: "slugTaken" } };
    }
    // There is already a user: the first run no longer exists, not even for whoever had the screen
    // open or arrived an instant after another.
    if (isAppError(error) && error.details.reason === "setupClosed") notFound();
    createLogger().error("setup.failed", { error });
    return { step: "space", values, errors: { form: "unexpected" } };
  }

  await startSession(created.userId);
  const used = passes.erase("setup");
  jar.set(used.name, used.value, used.attributes);
  jar.set(LAST_WAY_COOKIE, way, { ...LAST_WAY_ATTRIBUTES, secure });
  redirect(workspaceHref(created.workspaceSlug));
}
