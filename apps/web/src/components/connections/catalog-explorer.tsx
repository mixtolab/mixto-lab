"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { inputClass } from "@/components/forms/classes";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import { callApi } from "@/lib/api-client";
import {
  appendPage,
  type CatalogPageView,
  type CatalogResourceView,
  catalogListUrl,
  catalogRefreshUrl,
  catalogResourceUrl,
  pathKey,
  pathLabel,
  readCatalogPage,
  readCatalogResource,
  readCatalogSummary,
  SEARCH_DEBOUNCE_MS,
} from "@/lib/catalog-client";
import type { ApiProblem } from "@/lib/connector-form";
import type { SourceHelp } from "@/lib/source-help";
import { useAppFormat } from "@/lib/use-format";
import { SourceHelpBlock } from "./source-help";
import { useSourceErrorText } from "./test-result";

type Item = CatalogPageView["resources"][number];
type ErrorKey = "forbidden" | "notFound" | "unexpected" | "noCatalog" | "timeout";

/** Qué clave de error muestra un problema de la API. Las fallas de la fuente van aparte. */
function errorKeyOf(problem: ApiProblem): ErrorKey | null {
  switch (problem.kind) {
    case "forbidden":
      return "forbidden";
    case "not_found":
      return "notFound";
    case "no_catalog":
      return "noCatalog";
    case "source":
      return problem.errorClass === "timeout" ? "timeout" : null;
    default:
      return "unexpected";
  }
}

/** Lo que no salió bien: un texto de la app, o qué hacer según el conector. */
type Failure = string | SourceHelp;

type ColumnsState =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; resource: CatalogResourceView };

/**
 * Explorador del catálogo de una conexión: lista con búsqueda de lo que la fuente tiene, por
 * páginas, y las columnas de cada recurso al abrirlo. Habla con la API como cualquier otro
 * cliente (`GET catalog`, `GET catalog/resource`, `POST catalog/refresh`) y nunca con la fuente.
 */
export function CatalogExplorer({ slug, connectionId }: { slug: string; connectionId: string }) {
  const t = useTranslations("connections.catalog");
  const format = useAppFormat();
  const sourceError = useSourceErrorText();
  const searchId = useId();
  const groupId = useId();

  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<string | null>(null);
  const [page, setPage] = useState<CatalogPageView | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  // `null`: todavía no se sabe. `false`: la foto no se ha leído.
  const [known, setKnown] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [reading, setReading] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [open, setOpen] = useState<ReadonlyMap<string, ColumnsState>>(new Map());
  const abort = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const urlBase = useRef({ slug, connectionId });
  urlBase.current = { slug, connectionId };

  const explain = (problem: ApiProblem): Failure => {
    if (problem.kind === "source" && problem.help) return problem.help;
    const key = errorKeyOf(problem);
    if (key) return t(`errors.${key}`);
    return problem.kind === "source" ? sourceError(problem.errorClass) : t("errors.unexpected");
  };
  // `load` no cambia entre pantallas pintadas: lo que necesita para escribir va por aquí.
  const words = useRef({ explain, unexpected: t("errors.unexpected") });
  words.current = { explain, unexpected: t("errors.unexpected") };

  // La búsqueda espera a que se deje de escribir.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  /** Pide la primera página con la búsqueda y el grupo de ahora, y reemplaza lo mostrado. */
  const load = useCallback(async (q: string, groupName: string | null) => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    const mine = ++generation.current;
    setLoading(true);
    setFailure(null);
    const result = await callApi(
      catalogListUrl(urlBase.current.slug, urlBase.current.connectionId, {
        q,
        group: groupName,
        offset: 0,
      }),
      { method: "GET", signal: controller.signal },
    );
    if (generation.current !== mine) return;
    setLoading(false);
    if (!result.ok) {
      if (!result.aborted) setFailure(words.current.explain(result.problem));
      return;
    }
    const body = readCatalogPage(result.body);
    if (body === undefined) {
      setFailure(words.current.unexpected);
      return;
    }
    setKnown(body !== null);
    setPage(body);
    setItems(body?.resources ?? []);
  }, []);

  useEffect(() => {
    void load(query, group);
  }, [load, query, group]);

  useEffect(
    () => () => {
      generation.current += 1;
      abort.current?.abort();
    },
    [],
  );

  async function showMore() {
    if (!page) return;
    const controller = new AbortController();
    abort.current?.abort();
    abort.current = controller;
    const mine = ++generation.current;
    setMore(true);
    setFailure(null);
    const result = await callApi(
      catalogListUrl(slug, connectionId, { q: query, group, offset: items.length }),
      { method: "GET", signal: controller.signal },
    );
    if (generation.current !== mine) return;
    setMore(false);
    if (!result.ok) {
      if (!result.aborted) setFailure(explain(result.problem));
      return;
    }
    const body = readCatalogPage(result.body);
    if (!body) {
      setFailure(t("errors.unexpected"));
      return;
    }
    setPage(body);
    setItems((shown) => appendPage(shown, body.resources));
  }

  /** Lee el catálogo de la fuente y vuelve a pedir la lista. */
  async function read() {
    setReading(true);
    setFailure(null);
    const result = await callApi(catalogRefreshUrl(slug, connectionId), { method: "POST" });
    setReading(false);
    if (!result.ok) {
      if (!result.aborted) setFailure(explain(result.problem));
      return;
    }
    if (readCatalogSummary(result.body) === undefined) {
      setFailure(t("errors.unexpected"));
      return;
    }
    // Lo abierto puede haber cambiado en la fuente.
    setOpen(new Map());
    setGroup(null);
    await load(query, null);
  }

  async function toggle(path: readonly string[]) {
    const key = pathKey(path);
    if (open.has(key)) {
      setOpen((current) => {
        const next = new Map(current);
        next.delete(key);
        return next;
      });
      return;
    }
    setOpen((current) => new Map(current).set(key, { status: "loading" }));
    const result = await callApi(catalogResourceUrl(slug, connectionId, path), { method: "GET" });
    const resource = result.ok ? readCatalogResource(result.body) : undefined;
    setOpen((current) => {
      // Si la persona lo cerró mientras llegaba, no se vuelve a abrir.
      if (!current.has(key)) return current;
      return new Map(current).set(
        key,
        resource ? { status: "ready", resource } : { status: "failed" },
      );
    });
  }

  const searching = query.trim() !== "" || group !== null;

  return (
    <div className="flex flex-col gap-4" data-testid="catalog-explorer">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 text-body text-muted-foreground">
          {page
            ? t("readAt", {
                date: format.dateTime(page.readAt, "medium", "short"),
              })
            : t("intro")}
        </p>
        {known ? (
          <button
            type="button"
            disabled={reading}
            onClick={() => void read()}
            className={buttonSecondary}
          >
            {reading ? t("reading") : t("refresh")}
          </button>
        ) : null}
      </div>

      {failure ? (
        <div
          role="alert"
          className="rounded-theme border border-danger px-3 py-2 text-body text-danger"
        >
          {typeof failure === "string" ? failure : <SourceHelpBlock help={failure} />}
        </div>
      ) : null}

      {known === false ? (
        <div className="flex flex-col items-start gap-3 rounded-theme border bg-surface p-4 text-surface-foreground">
          <p className="text-body">{t("empty")}</p>
          <button
            type="button"
            disabled={reading}
            onClick={() => void read()}
            className={buttonPrimary}
          >
            {reading ? t("reading") : t("read")}
          </button>
        </div>
      ) : null}

      {known === true && page ? (
        <>
          {page.truncated ? (
            <p
              role="status"
              data-testid="catalog-truncated"
              className="rounded-theme border border-warning px-3 py-2 text-body text-warning"
            >
              {t("truncated", { count: page.resourceCount })}
            </p>
          ) : null}

          <div className="flex flex-col gap-3 sm:flex-row">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <label htmlFor={searchId} className="text-body font-emphasis">
                {t("searchLabel")}
              </label>
              <input
                id={searchId}
                type="search"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                placeholder={t("searchPlaceholder")}
                autoComplete="off"
                maxLength={200}
                className={inputClass}
              />
            </div>
            {page.groups.length > 0 ? (
              <div className="flex flex-col gap-1 sm:w-56">
                <label htmlFor={groupId} className="text-body font-emphasis">
                  {t("groupLabel")}
                </label>
                <select
                  id={groupId}
                  value={group ?? ""}
                  onChange={(event) =>
                    setGroup(event.target.value === "" ? null : event.target.value)
                  }
                  className={inputClass}
                >
                  <option value="">{t("allGroups")}</option>
                  {page.groups.map((entry) => (
                    <option key={entry.name} value={entry.name}>
                      {entry.name} ({entry.count})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </div>

          <p role="status" aria-live="polite" className="text-body text-muted-foreground">
            {loading
              ? t("loading")
              : page.total === 0
                ? searching
                  ? t("noMatches")
                  : t("emptySource")
                : t("showing", { shown: items.length, total: page.total })}
          </p>

          <ul
            aria-busy={loading}
            data-testid="catalog-list"
            className={`flex flex-col divide-y rounded-theme border ${loading ? "opacity-60" : ""}`}
          >
            {items.map((item) => {
              const key = pathKey(item.path);
              const state = open.get(key);
              return (
                <li key={key} data-testid="catalog-item" className="min-w-0">
                  <button
                    type="button"
                    aria-expanded={state !== undefined}
                    onClick={() => void toggle(item.path)}
                    className="flex w-full min-w-0 flex-col gap-1 px-3 py-3 text-left hover:bg-accent hover:text-accent-foreground"
                  >
                    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                      <span className="break-all font-mono text-body font-emphasis">
                        {pathLabel(item.path)}
                      </span>
                      <span className="shrink-0 text-caption text-muted-foreground">
                        {t(`kind.${item.kind}`)}
                      </span>
                    </span>
                    <span className="flex flex-wrap gap-x-3 text-caption text-muted-foreground">
                      <span>{t("columnCount", { count: item.columnCount })}</span>
                      {item.rowCount === null ? null : (
                        <span>{t("rowCount", { count: item.rowCount })}</span>
                      )}
                    </span>
                    {item.description ? (
                      <span className="break-words text-caption text-muted-foreground">
                        {item.description}
                      </span>
                    ) : null}
                    {item.matchedColumns.length > 0 ? (
                      <span className="break-all text-caption text-muted-foreground">
                        {t("matchedColumns", { names: item.matchedColumns.join(", ") })}
                      </span>
                    ) : null}
                  </button>
                  {state ? (
                    <div className="border-t bg-surface px-3 py-3 text-surface-foreground">
                      <Columns state={state} total={item.columnCount} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>

          {items.length < page.total ? (
            <div>
              <button
                type="button"
                disabled={more || loading}
                onClick={() => void showMore()}
                className={buttonSecondary}
              >
                {more ? t("loading") : t("more")}
              </button>
            </div>
          ) : null}
        </>
      ) : null}

      {known === null && loading ? (
        <p role="status" className="text-body text-muted-foreground">
          {t("loading")}
        </p>
      ) : null}
    </div>
  );
}

/** Una columna con su clave: el nombre puede repetirse, así que se cuenta cuántas lo llevan ya. */
function keyedColumns(columns: CatalogResourceView["columns"]) {
  const seen = new Map<string, number>();
  return columns.map((column) => {
    const times = seen.get(column.name) ?? 0;
    seen.set(column.name, times + 1);
    return { key: `${column.name}#${times}`, column };
  });
}

function Columns({ state, total }: { state: ColumnsState; total: number }) {
  const t = useTranslations("connections.catalog");
  const typeName = useTranslations("datasets.grid.types");
  if (state.status === "loading") {
    return <p className="text-body text-muted-foreground">{t("loadingColumns")}</p>;
  }
  if (state.status === "failed") {
    return (
      <p role="alert" className="text-body text-danger">
        {t("errors.columns")}
      </p>
    );
  }
  const { columns } = state.resource;
  if (columns.length === 0) {
    return <p className="text-body text-muted-foreground">{t("noColumns")}</p>;
  }
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col divide-y">
        {keyedColumns(columns).map(({ key, column }) => (
          <li
            key={key}
            className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 py-1.5"
          >
            <span className="min-w-0 break-all font-mono text-body">{column.name}</span>
            <span className="text-caption text-muted-foreground">
              {column.sourceType ?? typeName(column.type)}
              {column.nullable === false ? ` · ${t("notNull")}` : ""}
            </span>
          </li>
        ))}
      </ul>
      {total > columns.length ? (
        <p className="text-caption text-muted-foreground">
          {t("columnsCut", { shown: columns.length, count: total })}
        </p>
      ) : null}
    </div>
  );
}
