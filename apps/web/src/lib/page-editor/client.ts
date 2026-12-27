/**
 * Lo que usan las pantallas de páginas para hablar con las rutas (ADR 0159): las mismas que usa
 * cualquier otro cliente. Todo fallo vuelve como un valor con su código y su motivo, nunca como una
 * excepción.
 */
import { z } from "zod";
import {
  createdPageDto,
  type pageCheckDto,
  pageRenamedDto,
  pageRestoredDto,
  pageValidationDto,
  pageVersionDto,
  pageVersionSummaryDto,
  savedPageVersionDto,
} from "@/lib/page-api";
import { isRecord } from "./document";

export interface PageApiFailure {
  readonly ok: false;
  readonly aborted: boolean;
  readonly code: string | null;
  readonly reason: string | null;
  /** Lo que el servidor cuenta de más: problemas, campos, el último número. */
  readonly details: Readonly<Record<string, unknown>>;
}

export type PageApiResult<T> = { readonly ok: true; readonly value: T } | PageApiFailure;

const failure = (partial: Partial<PageApiFailure> = {}): PageApiFailure => ({
  ok: false,
  aborted: false,
  code: null,
  reason: null,
  details: {},
  ...partial,
});

async function request<S extends z.ZodType>(
  schema: S,
  url: string,
  init: {
    method: "GET" | "POST" | "PATCH" | "DELETE";
    body?: unknown;
    signal?: AbortSignal | undefined;
  },
): Promise<PageApiResult<z.output<S>>> {
  let response: Response;
  let body: unknown = null;
  try {
    response = await fetch(url, {
      method: init.method,
      ...(init.body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(init.body) }),
      ...(init.signal ? { signal: init.signal } : {}),
    });
    // Un 204 no trae cuerpo.
    body = response.status === 204 ? null : await response.json().catch(() => null);
  } catch (error) {
    return failure({ aborted: error instanceof DOMException && error.name === "AbortError" });
  }
  if (!response.ok) {
    const error = isRecord(body) && isRecord(body.error) ? body.error : {};
    const details = isRecord(error.details) ? error.details : {};
    return failure({
      code: typeof error.code === "string" ? error.code : null,
      reason: typeof details.reason === "string" ? details.reason : null,
      details,
    });
  }
  const parsed = schema.safeParse(body);
  return parsed.success ? { ok: true, value: parsed.data } : failure();
}

export function createPageClient(slug: string) {
  const base = `/api/w/${encodeURIComponent(slug)}/pages`;
  return {
    create: (body: { name: string; slug: string; folder: string | null; document: unknown }) =>
      request(createdPageDto, base, { method: "POST", body }),
    validate: (pageId: string, document: unknown, signal: AbortSignal) =>
      request(pageValidationDto, `${base}/validate`, {
        method: "POST",
        body: { pageId, document },
        signal,
      }),
    save: (pageId: string, document: unknown, baseNumber: number) =>
      request(savedPageVersionDto, `${base}/${pageId}/versions`, {
        method: "POST",
        body: { document, baseNumber },
      }),
    publish: (pageId: string, versionId: string, baseNumber?: number) =>
      request(pageVersionSummaryDto, `${base}/${pageId}/versions/${versionId}/publish`, {
        method: "POST",
        ...(baseNumber === undefined ? {} : { body: { baseNumber } }),
      }),
    rename: (
      pageId: string,
      body: {
        name: string;
        folder: string | null;
        from: { name: string; folder: string | null };
      },
    ) => request(pageRenamedDto, `${base}/${pageId}`, { method: "PATCH", body }),
    remove: (pageId: string) => request(z.null(), `${base}/${pageId}`, { method: "DELETE" }),
    restore: (pageId: string) =>
      request(pageRestoredDto, `${base}/${pageId}/restore`, { method: "POST" }),
    /** De la más nueva a la más vieja. */
    versions: (pageId: string) =>
      request(z.array(pageVersionSummaryDto), `${base}/${pageId}/versions`, { method: "GET" }),
    version: (pageId: string, versionId: string) =>
      request(pageVersionDto, `${base}/${pageId}/versions/${versionId}`, { method: "GET" }),
  };
}

export type PageClient = ReturnType<typeof createPageClient>;
export type PageCheckValue = z.output<typeof pageCheckDto>;
export type PageVersionValue = z.output<typeof pageVersionSummaryDto>;
