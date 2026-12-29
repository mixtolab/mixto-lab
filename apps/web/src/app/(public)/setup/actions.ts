"use server";

import { createLogger, isAppError } from "@mixto/core";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { workspaceHref } from "@/lib/nav";
import { fieldErrors, settingsFromForm, workspaceSettingsSchema } from "@/lib/workspace-settings";
import {
  createUserWithPassword,
  normalizeEmail,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  passwordErrorKey,
  startSession,
} from "@/server/auth";
import { getDb } from "@/server/db";
import { isUniqueViolation } from "@/server/db-errors";
import { createFirstOwner } from "@/server/setup";
import type { SetupState } from "./types";

const ownerSchema = z
  .object({
    ownerName: z.string().trim().min(1, "required").max(120, "tooLong"),
    email: z.string().trim().max(254, "tooLong").email("email"),
    password: z
      .string()
      .min(PASSWORD_MIN_LENGTH, "passwordShort")
      .max(PASSWORD_MAX_LENGTH, "tooLong"),
    passwordConfirm: z.string(),
  })
  .refine((v) => v.password === v.passwordConfirm, {
    path: ["passwordConfirm"],
    message: "passwordMismatch",
  });

function text(form: FormData, key: string): string {
  const v = form.get(key);
  return typeof v === "string" ? v : "";
}

/**
 * Creates the owner person and their workspace, leaves them signed in and takes them to their home.
 * With an existing user it answers 404, the same as the page.
 */
export async function setupAction(_prev: SetupState, form: FormData): Promise<SetupState> {
  const settingsInput = settingsFromForm(form);
  const ownerInput = {
    ownerName: text(form, "ownerName"),
    email: text(form, "email"),
    password: text(form, "password"),
    passwordConfirm: text(form, "passwordConfirm"),
  };
  // What was typed goes back to the form if there are errors; the passwords do not.
  const values = {
    ownerName: ownerInput.ownerName,
    email: ownerInput.email,
    ...Object.fromEntries(Object.entries(settingsInput).map(([k, v]) => [k, String(v ?? "")])),
  };

  const owner = ownerSchema.safeParse(ownerInput);
  const settings = workspaceSettingsSchema.safeParse(settingsInput);
  if (!owner.success || !settings.success) {
    return {
      values,
      errors: {
        ...(owner.success ? {} : fieldErrors(owner.error)),
        ...(settings.success ? {} : fieldErrors(settings.error)),
      },
    };
  }

  let slug: string;
  let userId: string;
  try {
    const result = await createFirstOwner(getDb(), {
      workspace: settings.data,
      createOwner: (tx) =>
        createUserWithPassword(tx, {
          name: owner.data.ownerName,
          email: normalizeEmail(owner.data.email),
          password: owner.data.password,
        }),
    });
    slug = result.workspaceSlug;
    userId = result.userId;
  } catch (error) {
    if (isUniqueViolation(error, "workspace_slug_unique")) {
      return { values, errors: { slug: "slugTaken" } };
    }
    // The password is one of the common ones or is built with the email or the name: which is said.
    const password = passwordErrorKey(error);
    if (password) return { values, errors: { password } };
    // There is already a user: the first run no longer exists, not even for whoever had the screen
    // open or arrived an instant after another.
    if (isAppError(error) && error.details.reason === "setupClosed") notFound();
    createLogger().error("setup.failed", { error });
    return { values, errors: { form: "unexpected" } };
  }

  await startSession(userId);
  redirect(workspaceHref(slug));
}
