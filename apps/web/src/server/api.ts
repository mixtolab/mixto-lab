/**
 * What the app's JSON routes have in common: who asks, reading and validating the body, and
 * answering. A route never returns more than its output schema says, and every error comes out with
 * its stable code (`toPublicError`): the interface and the agent react to the code, not to the
 * text.
 *
 * Whoever is not a member of the workspace gets 404, not 403, the same as on the screens.
 */
import { ByteCollector, toSourceErrorData } from "@mixto/connectors";
import { type Actor, AppError, createLogger, isAppError, toPublicError } from "@mixto/core";
import { NextResponse } from "next/server";
import { ZodError, type z } from "zod";
import { MAX_BODY_BYTES } from "@/lib/dataset-api";
import { findMembership } from "./access";
import { getSession } from "./auth";
import { addressOfRequest, getSecurityLog } from "./auth/instance";
import { requestInfoFrom } from "./auth/security-log";
import { getConfig } from "./config";
import { REQUEST_ID_HEADER } from "./request-guard";

/** Unofficial code used for "whoever asked cut the request". */
const CLIENT_CLOSED_REQUEST = 499;

export interface ApiContext {
  actor: Actor;
  workspaceId: string;
}

/** The request identifier, to follow it in the log. */
export function requestIdOf(request: Request): string | undefined {
  return request.headers.get(REQUEST_ID_HEADER) ?? undefined;
}

/** Who asks and in which workspace. Throws `unauthenticated` or `not_found`. */
export async function apiContext(slug: string): Promise<ApiContext> {
  const session = await getSession();
  if (!session) throw new AppError("unauthenticated", "Sign in required");
  const membership = await findMembership(slug, session.user.id);
  if (!membership) throw new AppError("not_found", "Workspace not found");
  return { actor: membership.actor, workspaceId: membership.workspace.id };
}

/** The problems of a schema, with the field and the problem, never the value. */
/**
 * How many problems a rejection says at most, and the longest it repeats of each part of their path.
 */
export const PROBLEMS_MAX = 20;
export const PROBLEM_PATH_PART_MAX = 64;

/**
 * The problems of a body that does not fit its schema. The path of a problem may carry something
 * sent by whoever asks (the key of a free object): at most a piece of each part is repeated, and at
 * most `PROBLEMS_MAX` problems. A rejection never returns whole what arrived (review of F2 task 8,
 * K10).
 */
export function zodProblems(error: ZodError): { field: string; problem: string }[] {
  return error.issues.slice(0, PROBLEMS_MAX).map((issue) => ({
    field: issue.path.map((part) => String(part).slice(0, PROBLEM_PATH_PART_MAX)).join("."),
    problem: issue.code,
  }));
}

export function invalidBody(reason: string, problems: unknown[] = []): AppError {
  return new AppError("validation_failed", "The request is not valid", {
    details: { reason, problems },
  });
}

/**
 * The request body as text, without going past the cap. The cap is measured in bytes and cut as
 * soon as it is exceeded: a huge body is not read to the end nor kept in memory.
 */
async function readText(request: Request, maxBytes: number): Promise<string> {
  return new TextDecoder().decode(await readBytes(request, maxBytes));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw invalidBody("invalid_json");
  }
}

/**
 * The request body as bytes, without going past `maxBytes`. It is cut as soon as it is exceeded: a
 * huge body is not read to the end nor kept in memory. Each chunk is copied on arriving, see
 * `ByteCollector`. For the chunks of a file.
 */
export async function readBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw invalidBody("body_too_large");
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const collected = new ByteCollector(maxBytes);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!collected.add(value)) {
      await reader.cancel();
      throw invalidBody("body_too_large");
    }
  }
  return collected.bytes();
}

/**
 * Reads the JSON body of the request and validates it against its schema. `maxBytes` is for a route
 * whose document admits more than the common cap (a page, ADR 0159).
 */
export async function readBody<S extends z.ZodType>(
  request: Request,
  schema: S,
  maxBytes: number = MAX_BODY_BYTES,
): Promise<z.output<S>> {
  const parsed = schema.safeParse(parseJson(await readText(request, maxBytes)));
  if (!parsed.success) throw invalidBody("invalid_fields", zodProblems(parsed.error));
  return parsed.data;
}

/** Like `readBody`, but an empty body is worth what `empty` says. */
export async function readOptionalBody<S extends z.ZodType>(
  request: Request,
  schema: S,
  empty: z.input<S>,
): Promise<z.output<S>> {
  const text = await readText(request, MAX_BODY_BYTES);
  if (text.trim() === "") return schema.parse(empty);
  const parsed = schema.safeParse(parseJson(text));
  if (!parsed.success) throw invalidBody("invalid_fields", zodProblems(parsed.error));
  return parsed.data;
}

/** Validates the parts of the address (`?a=b`) against a schema. */
export function readQuery<S extends z.ZodType>(request: Request, schema: S): z.output<S> {
  const raw: Record<string, string> = {};
  for (const [key, value] of new URL(request.url).searchParams) raw[key] = value;
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw invalidBody("invalid_fields", zodProblems(parsed.error));
  return parsed.data;
}

/** What comes out of these routes belongs to a single person: nobody on the way keeps it. */
export const NO_STORE = { "cache-control": "no-store" } as const;

/** Answers with a value that already went through the output schema. */
export function respond<S extends z.ZodType>(schema: S, value: z.input<S>, status = 200): Response {
  return NextResponse.json(schema.parse(value), { status, headers: NO_STORE });
}

export function errorResponse(error: unknown, requestId?: string): Response {
  const headers: Record<string, string> = {
    ...NO_STORE,
    ...(requestId ? { [REQUEST_ID_HEADER]: requestId } : {}),
  };
  if (isAppError(error)) {
    // A limit that says when there is room again also says it in the standard header (ADR 0125).
    const wait = error.details.retryAfterSeconds;
    if (error.code === "rate_limited" && typeof wait === "number" && wait > 0) {
      headers["retry-after"] = String(Math.ceil(wait));
    }
    return NextResponse.json({ error: toPublicError(error) }, { status: error.status, headers });
  }
  if (error instanceof ZodError) {
    // A response that does not fit its schema is a defect of the app, not of whoever asks.
    const logger = createLogger({ level: getConfig().LOG_LEVEL });
    logger.error("api.output_invalid", { problems: zodProblems(error), requestId });
    return NextResponse.json({ error: toPublicError(error) }, { status: 500, headers });
  }
  const logger = createLogger({ level: getConfig().LOG_LEVEL });
  logger.error("api.failed", { error, requestId });
  return NextResponse.json({ error: toPublicError(error) }, { status: 500, headers });
}

/**
 * For a preview: a source error carries, besides the code, what the connector said (in which line or
 * column the failure is), like the last line of a load. Only routes that already asked to administer
 * the connection and see all its rows use it, and the connector comes out of the vault, which removes
 * the secrets. Any other error goes on as always.
 */
export async function withSourceDetail(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    const source = toSourceErrorData(error);
    if (source === null || !isAppError(error)) throw error;
    return NextResponse.json(
      { error: toPublicError(error), source },
      { status: error.status, headers: NO_STORE },
    );
  }
}

/** Runs a route: builds the context of whoever asks and turns any error into its response. */
export async function handleApi(
  request: Request,
  slug: string,
  run: (ctx: ApiContext) => Promise<Response>,
): Promise<Response> {
  const requestId = request.headers.get(REQUEST_ID_HEADER) ?? undefined;
  let context: ApiContext | null = null;
  try {
    context = await apiContext(slug);
    return await run(context);
  } catch (error) {
    // Whoever asked left (closed the screen halfway through a test): what cuts the route is not a
    // failure of ours. It is noted as a warning and nobody receives the response.
    if ((!isAppError(error) || error.status >= 500) && request.signal.aborted) {
      createLogger({ level: getConfig().LOG_LEVEL }).info("api.cancelled", { requestId });
      return new NextResponse(null, { status: CLIENT_CLOSED_REQUEST, headers: NO_STORE });
    }
    // A 403 is noted here, where it becomes a response: it is the only point of the routes (ADR
    // 0122).
    getSecurityLog().registerDenied(error, {
      via: "api",
      userId: context?.actor.userId,
      workspaceId: context?.workspaceId,
      slug: context ? slug : undefined,
      ...requestInfoFrom(request, addressOfRequest),
    });
    return errorResponse(error, requestId);
  }
}
