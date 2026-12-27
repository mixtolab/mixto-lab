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
 * Crea a la persona propietaria y su espacio, la deja dentro y la lleva a su inicio. Con un
 * usuario existente responde 404, igual que la página.
 */
export async function setupAction(_prev: SetupState, form: FormData): Promise<SetupState> {
  const settingsInput = settingsFromForm(form);
  const ownerInput = {
    ownerName: text(form, "ownerName"),
    email: text(form, "email"),
    password: text(form, "password"),
    passwordConfirm: text(form, "passwordConfirm"),
  };
  // Lo escrito vuelve al formulario si hay errores; las contraseñas no.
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
    // La contraseña es de las comunes o se arma con el correo o el nombre: se dice cuál.
    const password = passwordErrorKey(error);
    if (password) return { values, errors: { password } };
    // Ya hay un usuario: el primer arranque no existe más, tampoco para quien tenía la pantalla
    // abierta o llegó un instante después que otro.
    if (isAppError(error) && error.details.reason === "setupClosed") notFound();
    createLogger().error("setup.failed", { error });
    return { values, errors: { form: "unexpected" } };
  }

  await startSession(userId);
  redirect(workspaceHref(slug));
}
