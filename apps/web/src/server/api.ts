/**
 * Lo común de las rutas JSON de la app: quién pide, leer y validar el cuerpo, y responder. Una
 * ruta nunca devuelve más de lo que dice su esquema de salida, y todo error sale con su código
 * estable (`toPublicError`): la interfaz y el agente reaccionan al código, no al texto.
 *
 * A quien no es miembro del espacio se le responde 404, no 403, igual que en las pantallas.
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

/** Código no oficial que se usa para "quien pidió cortó la petición". */
const CLIENT_CLOSED_REQUEST = 499;

export interface ApiContext {
  actor: Actor;
  workspaceId: string;
}

/** El identificador de la petición, para seguirla en el registro. */
export function requestIdOf(request: Request): string | undefined {
  return request.headers.get(REQUEST_ID_HEADER) ?? undefined;
}

/** Quién pide y en qué espacio. Lanza `unauthenticated` o `not_found`. */
export async function apiContext(slug: string): Promise<ApiContext> {
  const session = await getSession();
  if (!session) throw new AppError("unauthenticated", "Sign in required");
  const membership = await findMembership(slug, session.user.id);
  if (!membership) throw new AppError("not_found", "Workspace not found");
  return { actor: membership.actor, workspaceId: membership.workspace.id };
}

/** Los problemas de un esquema, con el campo y el problema, nunca el valor. */
/** Cuántos problemas dice a lo más un rechazo, y lo más largo que repite de cada parte de su ruta. */
export const PROBLEMS_MAX = 20;
export const PROBLEM_PATH_PART_MAX = 64;

/**
 * Los problemas de un cuerpo que no calza con su esquema. La ruta de un problema puede llevar algo
 * que mandó quien pide (la clave de un objeto libre): se repite a lo más un trozo de cada parte, y a
 * lo más `PROBLEMS_MAX` problemas. Un rechazo nunca devuelve entero lo que llegó (revisión de la
 * tarea 8 de F2, K10).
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
 * El cuerpo de la petición como texto, sin pasar del tope. El tope se mide en bytes y se corta
 * apenas se supera: un cuerpo enorme no se termina de leer ni queda en memoria.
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
 * El cuerpo de la petición como bytes, sin pasar de `maxBytes`. Se corta apenas se supera: un
 * cuerpo enorme no se termina de leer ni queda en memoria. Cada trozo se copia al llegar, ver
 * `ByteCollector`. Para los trozos de un archivo.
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
 * Lee el cuerpo JSON de la petición y lo valida contra su esquema. `maxBytes` es para una ruta
 * cuyo documento admite más que el tope común (una página, ADR 0159).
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

/** Como `readBody`, pero un cuerpo vacío vale lo que diga `empty`. */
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

/** Valida las partes de la dirección (`?a=b`) contra un esquema. */
export function readQuery<S extends z.ZodType>(request: Request, schema: S): z.output<S> {
  const raw: Record<string, string> = {};
  for (const [key, value] of new URL(request.url).searchParams) raw[key] = value;
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw invalidBody("invalid_fields", zodProblems(parsed.error));
  return parsed.data;
}

/** Lo que sale de estas rutas es de una sola persona: nadie en el camino lo guarda. */
export const NO_STORE = { "cache-control": "no-store" } as const;

/** Responde con un valor que ya pasó por el esquema de salida. */
export function respond<S extends z.ZodType>(schema: S, value: z.input<S>, status = 200): Response {
  return NextResponse.json(schema.parse(value), { status, headers: NO_STORE });
}

export function errorResponse(error: unknown, requestId?: string): Response {
  const headers: Record<string, string> = {
    ...NO_STORE,
    ...(requestId ? { [REQUEST_ID_HEADER]: requestId } : {}),
  };
  if (isAppError(error)) {
    // Un límite que dice cuándo vuelve a caber lo dice también en la cabecera estándar (ADR 0125).
    const wait = error.details.retryAfterSeconds;
    if (error.code === "rate_limited" && typeof wait === "number" && wait > 0) {
      headers["retry-after"] = String(Math.ceil(wait));
    }
    return NextResponse.json({ error: toPublicError(error) }, { status: error.status, headers });
  }
  if (error instanceof ZodError) {
    // Una respuesta que no calza con su esquema es un defecto de la app, no de quien pide.
    const logger = createLogger({ level: getConfig().LOG_LEVEL });
    logger.error("api.output_invalid", { problems: zodProblems(error), requestId });
    return NextResponse.json({ error: toPublicError(error) }, { status: 500, headers });
  }
  const logger = createLogger({ level: getConfig().LOG_LEVEL });
  logger.error("api.failed", { error, requestId });
  return NextResponse.json({ error: toPublicError(error) }, { status: 500, headers });
}

/**
 * Para una vista previa: un error de la fuente lleva, además del código, lo que dijo el conector (en
 * qué línea o en qué columna está la falla), como la última línea de una carga. La usan solo rutas
 * que ya pidieron administrar la conexión y ver todas sus filas, y el conector sale de la bóveda, que
 * quita los secretos. Cualquier otro error sigue como siempre.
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

/** Corre una ruta: arma el contexto de quien pide y convierte cualquier error en su respuesta. */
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
    // Quien pidió se fue (cerró la pantalla a mitad de una prueba): lo que corte la ruta no es
    // una falla nuestra. Se anota como aviso y nadie recibe la respuesta.
    if ((!isAppError(error) || error.status >= 500) && request.signal.aborted) {
      createLogger({ level: getConfig().LOG_LEVEL }).info("api.cancelled", { requestId });
      return new NextResponse(null, { status: CLIENT_CLOSED_REQUEST, headers: NO_STORE });
    }
    // Un 403 se anota aquí, donde se vuelve respuesta: es el único punto de las rutas (ADR 0122).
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
