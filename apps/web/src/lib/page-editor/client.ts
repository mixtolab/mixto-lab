/**
 * What the page screens use to talk to the routes (ADR 0159): the same any other client uses. Every
 * failure comes back as a value with its code and reason, never as an exception.
 */
import type { PageIcon } from "@mixto/core";
import { z } from "zod";
import {
  createdPageDto,
  type pageCheckDto,
  pageDraftDto,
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
  /** What the server tells extra: problems, fields, the last number. */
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
    // A 204 brings no body.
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
    create: (body: {
      name: string;
      slug: string;
      folder: string | null;
      icon?: PageIcon | null;
      document: unknown;
    }) => request(createdPageDto, base, { method: "POST", body }),
    validate: (pageId: string, document: unknown, signal: AbortSignal) =>
      request(pageValidationDto, `${base}/validate`, {
        method: "POST",
        body: { pageId, document },
        signal,
      }),
    /** How what is written looks, without saving it (ADR 0329). */
    draw: (pageId: string, document: unknown, search: string, signal: AbortSignal) =>
      request(pageDraftDto, `${base}/${pageId}/draft`, {
        method: "POST",
        body: { document, search },
        signal,
      }),
    /** Where the data of what is written are asked for, and those of a saved version. */
    dataUrl: (pageId: string, versionId: string | null) =>
      versionId === null
        ? `${base}/${pageId}/draft/data`
        : `${base}/${pageId}/versions/${versionId}/data`,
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
        icon?: PageIcon | null;
        from: { name: string; folder: string | null };
      },
    ) => request(pageRenamedDto, `${base}/${pageId}`, { method: "PATCH", body }),
    remove: (pageId: string) => request(z.null(), `${base}/${pageId}`, { method: "DELETE" }),
    restore: (pageId: string) =>
      request(pageRestoredDto, `${base}/${pageId}/restore`, { method: "POST" }),
    /** From newest to oldest. */
    versions: (pageId: string) =>
      request(z.array(pageVersionSummaryDto), `${base}/${pageId}/versions`, { method: "GET" }),
    version: (pageId: string, versionId: string) =>
      request(pageVersionDto, `${base}/${pageId}/versions/${versionId}`, { method: "GET" }),
  };
}

export type PageClient = ReturnType<typeof createPageClient>;
export type PageCheckValue = z.output<typeof pageCheckDto>;
export type PageVersionValue = z.output<typeof pageVersionSummaryDto>;
