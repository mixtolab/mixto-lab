/**
 * Altas y bajas que la autenticación ofrece al resto de la app. Reciben la base o una
 * transacción abierta, para que crear la cuenta y hacerla miembro de un espacio sea un solo
 * paso que se cumple entero o no se cumple.
 */
import { AppError, isAppError } from "@mixto/core";
import { account, type DatabaseExecutor, session, user } from "@mixto/db";
import { and, asc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { hashPassword } from "./password-hash";
import { type PasswordContext, passwordProblem } from "./password-rules";
import { normalizeEmail, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./policy";

/** Nombre con el que la librería guarda la cuenta de correo y contraseña. */
export const CREDENTIAL_PROVIDER = "credential";

/** Comienzo del nombre con el que se guarda una identidad de un proveedor de identidad. */
export const OIDC_PROVIDER_PREFIX = "oidc:";

const EMAIL_MAX_LENGTH = 320;
const NAME_MAX_LENGTH = 200;
const emailSchema = z.email().max(EMAIL_MAX_LENGTH);

export interface NewUserInput {
  email: string;
  name: string;
  password: string;
  /** Idioma preferido, si la persona ya lo eligió. */
  locale?: string;
  /** Verdadero si el correo ya quedó comprobado, por ejemplo al aceptar una invitación. */
  emailVerified?: boolean;
}

export interface NewUser {
  id: string;
  email: string;
  name: string;
}

function invalid(field: string, problem: string, extra: Record<string, unknown> = {}): AppError {
  return new AppError("validation_failed", `Invalid ${field}: ${problem}`, {
    details: { field, problem, ...extra },
  });
}

/**
 * Revisa una contraseña nueva con las reglas de `./password-rules`: el largo, que no sea de las
 * comunes y, con `context`, que no se arme con el correo o el nombre de la persona. Lanza
 * `validation_failed` con el motivo en `details.problem` si no cumple.
 */
export function assertPasswordAllowed(password: string, context: PasswordContext = {}): void {
  const problem = passwordProblem(password, context);
  if (problem === null) return;
  const extra =
    problem === "too_short"
      ? { min: PASSWORD_MIN_LENGTH }
      : problem === "too_long"
        ? { max: PASSWORD_MAX_LENGTH }
        : {};
  throw invalid("password", problem, extra);
}

/** La clave de idioma (`forms.errors`) del error de una contraseña que no cumple. */
export type PasswordErrorKey = "passwordShort" | "tooLong" | "passwordCommon" | "passwordContext";

/**
 * Si el error es el de una contraseña que no cumple (`assertPasswordAllowed`), la clave con que
 * las pantallas lo explican. Nulo para cualquier otro error.
 */
export function passwordErrorKey(error: unknown): PasswordErrorKey | null {
  if (!isAppError(error) || error.code !== "validation_failed") return null;
  if (error.details.field !== "password") return null;
  switch (error.details.problem) {
    case "too_short":
      return "passwordShort";
    case "too_long":
      return "tooLong";
    case "common":
      return "passwordCommon";
    case "context":
      return "passwordContext";
    default:
      return null;
  }
}

/**
 * Crea una persona con su contraseña. No abre sesión ni la hace miembro de nada: eso lo hace
 * quien llama, dentro de la misma transacción. Lanza `validation_failed` o `conflict`.
 */
export async function createUserWithPassword(
  executor: DatabaseExecutor,
  input: NewUserInput,
): Promise<NewUser> {
  const email = normalizeEmail(input.email);
  const name = input.name.trim();
  if (!emailSchema.safeParse(email).success) throw invalid("email", "not_an_email");
  if (name === "") throw invalid("name", "empty");
  if (name.length > NAME_MAX_LENGTH) throw invalid("name", "too_long", { max: NAME_MAX_LENGTH });
  assertPasswordAllowed(input.password, { email, name });

  const taken = () =>
    new AppError("conflict", "A user with this email already exists", {
      details: { field: "email", problem: "taken" },
    });
  const [existing] = await executor.select({ id: user.id }).from(user).where(eq(user.email, email));
  if (existing) throw taken();

  // Se crea desde la puesta en marcha o una invitación válida: con la fila llena espera su turno
  // (ADR 0133).
  const password = await hashPassword(input.password, { whenFull: "wait" });
  let created: NewUser | undefined;
  try {
    [created] = await executor
      .insert(user)
      .values({
        email,
        name,
        emailVerified: input.emailVerified ?? false,
        ...(input.locale === undefined ? {} : { locale: input.locale }),
      })
      .returning({ id: user.id, email: user.email, name: user.name });
  } catch (error) {
    // Dos altas a la vez con el mismo correo: la base deja pasar una sola.
    const cause = (error as { cause?: { constraint?: string } }).cause;
    if (cause?.constraint === "user_email_unique") throw taken();
    throw error;
  }
  if (!created) throw new Error("user insert returned no row");
  await executor.insert(account).values({
    userId: created.id,
    providerId: CREDENTIAL_PROVIDER,
    accountId: created.id,
    password,
  });
  return created;
}

/**
 * Toma con candado las sesiones de una persona, en el orden de su identificador, y devuelve sus
 * identificadores. Todo el que cierra varias sesiones de una persona las toma así, en el mismo
 * orden: dos cierres a la vez van en fila, en vez de trabarse tomándolas en órdenes distintos.
 * Sirve dentro de una transacción; fuera de una, el candado se suelta al terminar.
 */
export async function lockSessionsOf(
  executor: DatabaseExecutor,
  userId: string,
): Promise<string[]> {
  const rows = await executor
    .select({ id: session.id })
    .from(session)
    .where(eq(session.userId, userId))
    .orderBy(asc(session.id))
    .for("update");
  return rows.map((row) => row.id);
}

/**
 * Cierra las sesiones de una persona, salvo la que diga `keep`, y devuelve cuántas cerró. Tiene
 * efecto en la petición siguiente de cada una: la sesión se lee de la base en cada petición.
 */
export async function closeSessions(
  executor: DatabaseExecutor,
  userId: string,
  options: { keep?: string } = {},
): Promise<number> {
  await lockSessionsOf(executor, userId);
  const closed = await executor
    .delete(session)
    .where(
      options.keep === undefined
        ? eq(session.userId, userId)
        : and(eq(session.userId, userId), ne(session.id, options.keep)),
    )
    .returning({ id: session.id });
  return closed.length;
}

/** Cierra todas las sesiones de una persona y dice cuántas. Tiene efecto en su petición siguiente. */
export async function revokeUserSessions(
  executor: DatabaseExecutor,
  userId: string,
): Promise<number> {
  return closeSessions(executor, userId);
}
