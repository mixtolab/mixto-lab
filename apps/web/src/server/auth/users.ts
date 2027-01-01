/**
 * Additions and removals authentication offers the rest of the app. They receive the database or an
 * open transaction, so that creating the account and making it a member of a workspace is a single
 * step that is done whole or not at all.
 */
import { AppError, isAppError } from "@mixto/core";
import { account, type DatabaseExecutor, session, user } from "@mixto/db";
import { and, asc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { hashPassword } from "./password-hash";
import { type PasswordContext, passwordProblem } from "./password-rules";
import { normalizeEmail, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./policy";

/** Name the library saves the email and password account with. */
export const CREDENTIAL_PROVIDER = "credential";

/** Start of the name an identity of an identity provider is saved with. */
export const OIDC_PROVIDER_PREFIX = "oidc:";

const EMAIL_MAX_LENGTH = 320;
const NAME_MAX_LENGTH = 200;
const emailSchema = z.email().max(EMAIL_MAX_LENGTH);

export interface NewUserInput {
  email: string;
  name: string;
  password: string;
  /** Preferred language, if the person already chose it. */
  locale?: string;
  /** True if the email is already checked, for example on accepting an invitation. */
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

/** The name of a person, without spaces around. Throws `validation_failed` if it cannot be one. */
export function assertNameAllowed(value: string): string {
  const name = value.trim();
  if (name === "") throw invalid("name", "empty");
  if (name.length > NAME_MAX_LENGTH) throw invalid("name", "too_long", { max: NAME_MAX_LENGTH });
  return name;
}

/**
 * Checks a new password with the rules of `./password-rules`: the length, that it is not one of the
 * common ones and, with `context`, that it is not built from the person's email or name. Throws
 * `validation_failed` with the reason in `details.problem` if it does not comply.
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

/** The language key (`forms.errors`) of the error of a password that does not comply. */
export type PasswordErrorKey = "passwordShort" | "tooLong" | "passwordCommon" | "passwordContext";

/**
 * If the error is that of a password that does not comply (`assertPasswordAllowed`), the key the
 * screens explain it with. Null for any other error.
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

const taken = (field: "email" | "identity") =>
  new AppError("conflict", `A user with this ${field} already exists`, {
    details: { field, problem: "taken" },
  });

const violated = (error: unknown): string | undefined =>
  (error as { cause?: { constraint?: string } }).cause?.constraint;

/** The email as it is stored, if it can be that of a new person. */
async function freeEmail(executor: DatabaseExecutor, value: string): Promise<string> {
  const email = normalizeEmail(value);
  if (!emailSchema.safeParse(email).success) throw invalid("email", "not_an_email");
  const [existing] = await executor.select({ id: user.id }).from(user).where(eq(user.email, email));
  if (existing) throw taken("email");
  return email;
}

async function insertPerson(
  executor: DatabaseExecutor,
  person: { email: string; name: string; locale?: string; emailVerified?: boolean },
): Promise<NewUser> {
  let created: NewUser | undefined;
  try {
    [created] = await executor
      .insert(user)
      .values({
        email: person.email,
        name: person.name,
        emailVerified: person.emailVerified ?? false,
        ...(person.locale === undefined ? {} : { locale: person.locale }),
      })
      .returning({ id: user.id, email: user.email, name: user.name });
  } catch (error) {
    // Two additions at once with the same email: the database lets only one through.
    if (violated(error) === "user_email_unique") throw taken("email");
    throw error;
  }
  if (!created) throw new Error("user insert returned no row");
  return created;
}

/**
 * Creates a person with their password. It does not open a session or make them a member of
 * anything: the caller does that, inside the same transaction. Throws `validation_failed` or
 * `conflict`.
 */
export async function createUserWithPassword(
  executor: DatabaseExecutor,
  input: NewUserInput,
): Promise<NewUser> {
  // The name and the password are looked at with the email as it will be stored.
  const email = normalizeEmail(input.email);
  if (!emailSchema.safeParse(email).success) throw invalid("email", "not_an_email");
  const name = assertNameAllowed(input.name);
  assertPasswordAllowed(input.password, { email, name });
  await freeEmail(executor, email);

  // It is created from first-time setup or a valid invitation: with the queue full it waits its
  // turn (ADR 0133).
  const password = await hashPassword(input.password, { whenFull: "wait" });
  const created = await insertPerson(executor, { ...input, email, name });
  await executor.insert(account).values({
    userId: created.id,
    providerId: CREDENTIAL_PROVIDER,
    accountId: created.id,
    password,
  });
  return created;
}

/** An account of an identity provider, as it is linked: under what name and who it is there. */
export interface LinkedIdentity {
  providerId: string;
  sub: string;
}

/**
 * The name of whoever arrives with a provider. Without one from it, what goes before the at sign:
 * the person changes it later in their account.
 */
export const nameFromEmail = (name: string | null, email: string): string =>
  (name?.trim() || email.split("@")[0] || email).slice(0, NAME_MAX_LENGTH);

/**
 * Creates a person who signs in with an identity provider and has no password (ADR 0383). The same
 * as with a password, it is for whoever already decided that this person gets in: the first run or
 * a valid invitation. Throws `conflict` if the email or the identity already belong to someone.
 */
export async function createUserWithIdentity(
  executor: DatabaseExecutor,
  input: Omit<NewUserInput, "password"> & { identity: LinkedIdentity },
): Promise<NewUser> {
  const email = await freeEmail(executor, input.email);
  const created = await insertPerson(executor, {
    ...input,
    email,
    name: assertNameAllowed(input.name),
  });
  const linked = await executor
    .insert(account)
    .values({
      userId: created.id,
      providerId: input.identity.providerId,
      accountId: input.identity.sub,
    })
    .onConflictDoNothing({ target: [account.providerId, account.accountId] })
    .returning({ id: account.id });
  // The caller undoes the whole transaction: the person is not left without a way in.
  if (linked.length === 0) throw taken("identity");
  return created;
}

/**
 * Locks the sessions of a person, in the order of their identifier, and returns their identifiers.
 * Everyone who closes several sessions of a person takes them this way, in the same order: two
 * closings at once go in line, instead of deadlocking by taking them in different orders. It serves
 * inside a transaction; outside one, the lock is released at the end.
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
 * Closes the sessions of a person, except the one `keep` says, and returns how many it closed. It
 * takes effect on the next request of each one: the session is read from the database on each
 * request.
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

/** Closes all the sessions of a person and says how many. It takes effect on their next request. */
export async function revokeUserSessions(
  executor: DatabaseExecutor,
  userId: string,
): Promise<number> {
  return closeSessions(executor, userId);
}
