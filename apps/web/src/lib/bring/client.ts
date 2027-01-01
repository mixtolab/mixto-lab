/** How the screen asks for what there is to bring, and brings it (ADR 0391). */
import { type ApiResult, callJson } from "@/lib/dataset-client";
import { workspaceHref } from "@/lib/nav";
import {
  type BringInput,
  type BringSources,
  type Brought,
  bringSourcesDto,
  broughtDto,
  type Joinable,
  type JoinProposals,
  type JoinProposalsInput,
  joinProposalsDto,
  type SeenTable,
  type SeenTableInput,
  seenTableDto,
} from "./api";

export interface BringClient {
  sources(q: string, signal?: AbortSignal): Promise<ApiResult<BringSources>>;
  see(input: SeenTableInput, signal?: AbortSignal): Promise<ApiResult<SeenTable>>;
  joins(input: JoinProposalsInput, signal?: AbortSignal): Promise<ApiResult<JoinProposals>>;
  bring(input: BringInput): Promise<ApiResult<Brought>>;
}

export function createBringClient(slug: string, fetchImpl: typeof fetch = fetch): BringClient {
  const base = `/api/w/${encodeURIComponent(slug)}/bring`;
  return {
    sources: (q, signal) =>
      callJson(
        fetchImpl,
        q === "" ? base : `${base}?${new URLSearchParams({ q }).toString()}`,
        bringSourcesDto,
        { method: "GET", signal },
      ),
    see: (body, signal) =>
      callJson(fetchImpl, `${base}/table`, seenTableDto, { method: "POST", body, signal }),
    joins: (body, signal) =>
      callJson(fetchImpl, `${base}/joins`, joinProposalsDto, { method: "POST", body, signal }),
    bring: (body) => callJson(fetchImpl, base, broughtDto, { method: "POST", body }),
  };
}

/** With what the screen starts: a table, or only where it comes from. */
export type BringStart = Joinable | { readonly connectionId: string };

/** The address of the screen, where a table can already be chosen, and the model it is for. */
export function bringHref(slug: string, start?: BringStart, modelId?: string): string {
  const from: readonly (readonly [string, string])[] =
    start === undefined
      ? []
      : "datasetId" in start
        ? [["dataset", start.datasetId]]
        : [
            ["connection", start.connectionId],
            ...("path" in start ? start.path.map((part) => ["table", part] as const) : []),
          ];
  const query = new URLSearchParams(
    [...from, ...(modelId === undefined ? [] : [["model", modelId] as const])].map((one) => [
      ...one,
    ]),
  ).toString();
  return workspaceHref(slug, `/data/bring${query === "" ? "" : `?${query}`}`);
}

/** Where the query is written by hand, over that source if one was being looked at. */
export const newQueryHref = (slug: string, connectionId: string | null): string =>
  workspaceHref(
    slug,
    `/datasets/new${connectionId === null ? "" : `?${new URLSearchParams({ connection: connectionId }).toString()}`}`,
  );

/** What an address says. What is not understood is as if it were not there. */
export function bringStart(
  query: Readonly<Record<string, string | readonly string[] | undefined>>,
): BringStart | null {
  const { dataset, connection, table } = query;
  if (typeof dataset === "string" && dataset !== "") return { datasetId: dataset };
  if (typeof connection !== "string" || connection === "") return null;
  const path = typeof table === "string" ? [table] : [...(table ?? [])];
  return path.length === 0 ? { connectionId: connection } : { connectionId: connection, path };
}
