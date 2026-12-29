"use client";

/**
 * El editor de una página (tarea 21 de F2, ADR 0236): la galería de widgets y las versiones a un
 * lado y la página dibujada al otro; el documento, en la pestaña de código. Guarda y publica por las
 * mismas rutas que cualquier otro cliente; la vista previa la dibuja el servidor con la versión
 * guardada y llega como `preview`.
 */
import { Notice } from "@mixto/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buttonPrimary, buttonSecondary } from "@/components/forms/classes";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { StatusChip } from "@/components/status-chip";
import { leavesPage } from "@/lib/leave-guard";
import { workspaceHref } from "@/lib/nav";
import {
  createPageClient,
  type PageApiFailure,
  type PageCheckValue,
} from "@/lib/page-editor/client";
import type { CompletionSources } from "@/lib/page-editor/complete";
import { parseDocument, sameDocument, writeDocument } from "@/lib/page-editor/document";
import {
  type Draft,
  draftKey,
  newDraftId,
  readDrafts,
  removeDraft,
  removeSavedDrafts,
  writeDraft,
} from "@/lib/page-editor/drafts";
import { addWidget, type WidgetChoice } from "@/lib/page-editor/insert-widget";
import { rangeOfPointer } from "@/lib/page-editor/json-tree";
import type { DocumentObject, EditorModel, EditorWidgetType } from "@/lib/page-editor/model";
import { pageHref } from "@/lib/page-href";
import { type EditorJump, JsonEditor } from "./json-editor";
import { Segmented } from "./segmented";
import { type VersionItem, VersionList } from "./version-list";
import { WidgetFormulasPanel } from "./widget-formulas-panel";
import { WidgetGallery } from "./widget-gallery";

/** La página dibujada va primero: quien la arma no tiene por qué ver su documento. */
const VIEWS = ["preview", "document"] as const;
type View = (typeof VIEWS)[number];

const VIEW_LABELS = { preview: "viewPreview", document: "viewDocument" } as const;

/** Cuánto se espera sin escribir antes de pedir la revisión. */
const CHECK_DELAY_MS = 500;

type Review =
  | { kind: "checking" }
  | { kind: "notJson" }
  | { kind: "failed" }
  | { kind: "checked"; check: PageCheckValue };

interface Message {
  readonly tone: "status" | "alert";
  readonly text: string;
  readonly reload?: boolean;
  /** Quien lo provoca puede estar más abajo en la página: se lleva a la vista. */
  readonly reveal?: boolean;
  /** El documento del que habla un aviso de que algo salió bien: al seguir escribiendo, se va. */
  readonly about?: string;
}

interface Saved {
  readonly text: string;
  readonly number: number;
  readonly versionId: string;
}

export function PageEditor({
  slug,
  owner,
  page,
  initial,
  versions,
  sources,
  models,
  formatLocale,
  previewNumber,
  preview,
}: {
  slug: string;
  /** Quién edita: los borradores del navegador son de cada persona. */
  owner: string;
  page: { id: string; name: string; slug: string };
  /** La última versión guardada cuando se abrió la pantalla. */
  initial: Saved;
  /** De la más nueva a la más vieja; llega de nuevo del servidor después de cada cambio. */
  versions: readonly VersionItem[];
  sources: CompletionSources;
  /** Los modelos de datos publicados que se pueden poner en la página. */
  models: readonly EditorModel[];
  /** El formato regional de los datos del espacio, y el idioma que lo reemplaza si falta. */
  formatLocale: { data: string; space: string };
  previewNumber: number;
  preview: ReactNode;
}) {
  const t = useTranslations("pages.editor");
  const side = useTranslations("pages.side");
  const gallery = useTranslations("pages.gallery");
  const router = useRouter();
  const client = useMemo(() => createPageClient(slug), [slug]);
  const [text, setText] = useState(initial.text);
  const [saved, setSaved] = useState(initial);
  const [review, setReview] = useState<Review>({ kind: "checking" });
  const [view, setView] = useState<View>("preview");
  const [panel, setPanel] = useState<"gallery" | "formulas" | "versions">("gallery");
  const [busy, setBusy] = useState<"save" | "publish" | "open" | null>(null);
  const [notice, setNotice] = useState<Message | null>(null);
  const [jump, setJump] = useState<EditorJump | null>(null);
  /** El borrador que se puso solo en el editor, para poder descartarlo. */
  const [recovered, setRecovered] = useState(false);
  /** Los borradores que no se pusieron solos: la persona decide qué hacer con cada uno. */
  const [others, setOthers] = useState<readonly Draft[]>([]);
  const restored = useRef(false);
  /** Lo que hay escrito ahora, también para lo que termina de guardar mientras se sigue escribiendo. */
  const current = useRef(initial.text);
  /** El widget recién agregado, hasta que la vista previa de esa versión lo muestra. */
  const [reveal, setReveal] = useState<{ widget: string; number: number } | null>(null);
  const previewArea = useRef<HTMLDivElement>(null);
  const noticeArea = useRef<HTMLDivElement>(null);
  /** El borrador de este editor abierto. */
  const draftId = useRef("");
  const ownDraft = useCallback(() => {
    if (draftId.current === "") draftId.current = newDraftId();
    return draftId.current;
  }, []);

  const document = useMemo(() => parseDocument(text), [text]);
  const dirty = useMemo(() => !sameDocument(text, saved.text), [text, saved.text]);
  const published = versions.find((v) => v.published)?.number ?? null;
  const publishable = review.kind === "checked" && review.check.publishable;

  /** Pone un texto en el editor y lo deja como borrador mientras no esté guardado. */
  const keep = useCallback(
    (next: string, against: Saved): boolean => {
      current.current = next;
      setText(next);
      if (sameDocument(next, against.text)) {
        removeDraft(window.localStorage, owner, page.id, ownDraft());
        setRecovered(false);
        return true;
      }
      return writeDraft(window.localStorage, owner, page.id, {
        id: ownDraft(),
        base: against.number,
        text: next,
        at: Date.now(),
      });
    },
    [owner, page.id, ownDraft],
  );
  const edit = useCallback((next: string) => keep(next, saved), [keep, saved]);

  // Al abrir, lo que quedó sin guardar.
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    removeSavedDrafts(window.localStorage, owner, page.id, initial.text);
    const found = readDrafts(window.localStorage, owner, page.id);
    const mine = found.find((draft) => draft.base === initial.number);
    setOthers(found.filter((draft) => draft !== mine));
    if (mine === undefined) return;
    // Pasa a ser el de este editor; el anterior se borra solo si el nuevo quedó escrito.
    if (keep(mine.text, initial)) removeDraft(window.localStorage, owner, page.id, mine.id);
    setRecovered(true);
  }, [owner, page.id, initial, keep]);

  const discardRecovered = () => {
    keep(saved.text, saved);
  };
  const other = others[0];
  const resolveOther = (use: boolean) => {
    if (other === undefined) return;
    let rest = others.slice(1);
    if (use) {
      // Lo que hay escrito y sin guardar no se reemplaza sin más: queda ofrecido como borrador.
      if (dirty) {
        const parked = { id: newDraftId(), base: saved.number, text, at: Date.now() };
        writeDraft(window.localStorage, owner, page.id, parked);
        rest = [parked, ...rest];
      }
      setRecovered(false);
      if (edit(other.text)) removeDraft(window.localStorage, owner, page.id, other.id);
    } else {
      removeDraft(window.localStorage, owner, page.id, other.id);
    }
    setOthers(rest);
  };

  // Otra pestaña puede llevarse o descartar el borrador de este editor. Mientras siga abierto con
  // cambios, lo vuelve a escribir: lo que tiene no queda sin copia.
  useEffect(() => {
    if (!dirty) return;
    const restore = (event: StorageEvent) => {
      if (event.newValue !== null || event.key !== draftKey(owner, page.id, ownDraft())) return;
      keep(current.current, saved);
    };
    window.addEventListener("storage", restore);
    return () => window.removeEventListener("storage", restore);
  }, [dirty, owner, page.id, ownDraft, keep, saved]);

  // La revisión es la del servidor: la misma que decide al guardar y al publicar.
  useEffect(() => {
    if (document === null) {
      setReview({ kind: "notJson" });
      return;
    }
    setReview({ kind: "checking" });
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      const response = await client.validate(page.id, document, abort.signal);
      if (abort.signal.aborted) return;
      setReview(response.ok ? { kind: "checked", check: response.value } : { kind: "failed" });
    }, CHECK_DELAY_MS);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [document, client, page.id]);

  // Con cambios sin guardar, salir pide confirmar: el navegador avisa al cerrar o recargar, y un
  // enlace de la propia app pregunta antes de cambiar de pantalla.
  const leaveQuestion = t("leave");
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    const ask = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const link = {
        href: anchor.href,
        target: anchor.target,
        download: anchor.hasAttribute("download"),
      };
      if (!leavesPage(event, link, window.location.href)) return;
      if (window.confirm(leaveQuestion)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("beforeunload", warn);
    window.document.addEventListener("click", ask, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.document.removeEventListener("click", ask, true);
    };
  }, [dirty, leaveQuestion]);

  const failureNotice = useCallback(
    (failure: PageApiFailure): Message => {
      if (failure.reason === "stale_page") {
        return { tone: "alert", text: t("conflict"), reload: true };
      }
      const key =
        failure.reason === "page_not_publishable"
          ? "notPublishable"
          : failure.reason === "page_references_changed"
            ? "referencesChanged"
            : failure.code === "rate_limited"
              ? "busy"
              : failure.code === "unauthenticated"
                ? "sessionEnded"
                : failure.code === "forbidden"
                  ? "forbidden"
                  : failure.code === "not_found"
                    ? "gone"
                    : failure.code === "validation_failed"
                      ? "invalid"
                      : "failed";
      return { tone: "alert", text: t(key) };
    },
    [t],
  );

  // Dos guardados seguidos con el mismo número chocarían entre sí: solo uno a la vez.
  const working = useRef(false);
  const run = useCallback(async (what: "save" | "publish" | "open", task: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(what);
    setNotice(null);
    try {
      await task();
    } finally {
      working.current = false;
      setBusy(null);
    }
  }, []);

  /** Guarda ese documento como versión nueva y avisa con `done`. */
  const store = useCallback(
    (next: DocumentObject, written: string, done: string, added?: string) => {
      void run("save", async () => {
        const response = await client.save(page.id, next, saved.number);
        if (!response.ok) {
          setNotice(failureNotice(response));
          return;
        }
        const { version } = response.value;
        const stored = { text: written, number: version.number, versionId: version.id };
        setRecovered(false);
        setSaved(stored);
        removeSavedDrafts(window.localStorage, owner, page.id, written);
        // Lo escrito mientras se guardaba queda como borrador de la versión nueva.
        keep(current.current, stored);
        setOthers((list) => list.filter((draft) => !sameDocument(draft.text, written)));
        setNotice({ tone: "status", text: done, about: written });
        if (added !== undefined) setReveal({ widget: added, number: version.number });
        router.refresh();
      });
    },
    [run, client, page.id, owner, saved.number, keep, failureNotice, router],
  );
  const save = useCallback(() => {
    if (document === null || !dirty) return;
    store(document, text, t("saved"));
  }, [document, dirty, store, text, t]);

  // La versión con el widget nuevo ya está dibujada: se lleva a la vista.
  useEffect(() => {
    if (reveal === null || previewNumber < reveal.number) return;
    previewArea.current
      ?.querySelector(`[data-mx-cell="${CSS.escape(reveal.widget)}"]`)
      ?.scrollIntoView({ block: "center" });
    setReveal(null);
  }, [reveal, previewNumber]);

  // Una falla se dice arriba: quien está más abajo en la página tiene que verla.
  useEffect(() => {
    if (notice?.tone === "alert" || notice?.reveal) {
      noticeArea.current?.scrollIntoView({ block: "nearest" });
    }
  }, [notice]);

  const publish = useCallback(
    (versionId: string, baseNumber?: number) => {
      void run("publish", async () => {
        const response = await client.publish(page.id, versionId, baseNumber);
        if (!response.ok) {
          setNotice(failureNotice(response));
          return;
        }
        setNotice({ tone: "status", text: t("published"), about: text });
        router.refresh();
      });
    },
    [run, client, page.id, text, failureNotice, t, router],
  );

  const versionsText = useTranslations("pages.versions");
  const open = (version: VersionItem) => {
    if (dirty && !window.confirm(versionsText("replace"))) return;
    void run("open", async () => {
      const response = await client.version(page.id, version.id);
      if (!response.ok) {
        setNotice(failureNotice(response));
        return;
      }
      const written = writeDocument(response.value.document);
      edit(written);
      // La página dibujada es la guardada: sin decirlo, abrir una anterior parece no hacer nada.
      const key = sameDocument(written, saved.text) ? "opened" : "openedUnsaved";
      setNotice({
        tone: "status",
        text: t(key, { number: version.number }),
        about: written,
        reveal: true,
      });
    });
  };

  // Agregar desde la galería guarda: la vista previa dibuja lo guardado, y el widget se ve al tiro.
  const add = (type: EditorWidgetType, choice: WidgetChoice) => {
    if (document === null) return;
    const next = addWidget(document, type, choice, sources.widgets);
    const written = writeDocument(next);
    edit(written);
    const name = choice.title.trim() === "" ? choice.typeName : choice.title.trim();
    store(next, written, gallery("addedSaved", { name }), lastWidgetId(next));
  };
  const shown = notice?.about === undefined || notice.about === text ? notice : null;
  // Alguien guardó después de lo que este editor tiene: la vista previa ya muestra lo suyo.
  const latest = versions[0]?.number ?? saved.number;

  const showDocument = view === "document";
  const problems =
    review.kind === "checked" && review.check.problems.length + review.check.warnings.length > 0;
  const showProblem = (pointer: string) => {
    setView("document");
    setJump((before) => ({ ...rangeOfPointer(text, pointer), at: (before?.at ?? 0) + 1 }));
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        back={{ href: workspaceHref(slug, "/pages"), label: t("back") }}
        title={page.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-1.5">
            <StatusChip tone={dirty ? "warning" : "neutral"}>
              {dirty ? t("unsaved") : t("savedState", { number: saved.number })}
            </StatusChip>
            <StatusChip tone={published === null ? "neutral" : "success"}>
              {published === null
                ? t("neverPublished")
                : t("publishedState", { number: published })}
            </StatusChip>
          </span>
        }
        actions={
          <>
            {published === null ? null : (
              <Link className={`${buttonSecondary} shadow-raised`} href={pageHref(slug, page.slug)}>
                {t("open")}
              </Link>
            )}
            <button
              type="button"
              className={`${buttonSecondary} shadow-raised`}
              disabled={busy !== null || document === null || !dirty}
              onClick={save}
            >
              {busy === "save" ? t("saving") : t("save")}
            </button>
            <button
              type="button"
              className={buttonPrimary}
              disabled={busy !== null || dirty || !publishable || published === saved.number}
              onClick={() => publish(saved.versionId, saved.number)}
            >
              {busy === "publish" ? t("publishing") : t("publish")}
            </button>
          </>
        }
      />
      <div ref={noticeArea} className="scroll-mt-20 empty:hidden">
        {shown === null ? null : (
          <Notice
            tone={shown.tone === "alert" ? "danger" : "success"}
            toneLabel={t(shown.tone === "alert" ? "tones.danger" : "tones.success")}
            title={shown.text}
            action={shown.reload ? <ReloadButton label={t("reload")} /> : null}
          />
        )}
      </div>
      {latest > saved.number && !shown?.reload ? (
        <Notice
          tone="danger"
          toneLabel={t("tones.danger")}
          title={t("conflict")}
          action={<ReloadButton label={t("reload")} />}
        />
      ) : null}
      {recovered ? (
        <Notice
          toneLabel={t("tones.info")}
          title={t("recovered")}
          action={
            <button type="button" className={buttonSecondary} onClick={discardRecovered}>
              {t("discard")}
            </button>
          }
        />
      ) : null}
      {other === undefined ? null : (
        <Notice
          tone="warning"
          toneLabel={t("tones.warning")}
          title={
            other.base < saved.number ? t("olderDraft", { number: other.base }) : t("otherDraft")
          }
          action={
            <span className="flex flex-wrap gap-2">
              <button type="button" className={buttonSecondary} onClick={() => resolveOther(true)}>
                {t("recover")}
              </button>
              <button type="button" className={buttonSecondary} onClick={() => resolveOther(false)}>
                {t("discard")}
              </button>
            </span>
          }
        />
      )}
      <div className="flex">
        <Segmented
          label={t("viewLabel")}
          options={VIEWS.map((each) => ({ value: each, label: t(VIEW_LABELS[each]) }))}
          value={view}
          onChange={setView}
        />
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <div className="grid min-w-0 items-start gap-4">
          {/* El editor queda montado aunque se esconda: conserva el cursor y el deshacer. */}
          <div hidden={!showDocument} className="min-w-0">
            <Panel title={t("documentTitle")}>
              <div className="border-t [&>div>p]:border-t [&>div>p]:px-4 [&>div>p]:py-2">
                <JsonEditor
                  value={text}
                  onChange={edit}
                  onSave={save}
                  sources={sources}
                  jump={jump}
                  label={t("documentLabel")}
                  keyboardHint={t("keyboardHint")}
                />
              </div>
              <div className="border-t px-4 py-3">
                <Problems review={review} onShow={showProblem} />
              </div>
            </Panel>
          </div>
          {showDocument ? null : (
            <>
              <Panel
                title={t("previewLabel")}
                actions={
                  <p className="text-caption text-muted-foreground">
                    {t("previewOf", { number: previewNumber })}
                    {dirty ? ` · ${t("previewStale")}` : ""}
                  </p>
                }
              >
                <div ref={previewArea} className="border-t bg-background p-3">
                  {preview}
                </div>
              </Panel>
              {problems ? (
                <Panel title={t("toCheck")}>
                  <div className="border-t px-4 py-3">
                    <Problems review={review} onShow={showProblem} />
                  </div>
                </Panel>
              ) : null}
            </>
          )}
        </div>

        {/* Va después de la página, que es como se lee en teléfono. En pantalla ancha queda a la
            izquierda y a la vista, y la lista, que es larga, se desplaza por dentro. */}
        <div className="min-w-0 lg:sticky lg:top-16 lg:order-first">
          <Panel
            title={side("label")}
            actions={
              <Segmented
                label={side("label")}
                options={(["gallery", "formulas", "versions"] as const).map((each) => ({
                  value: each,
                  label: side(each),
                }))}
                value={panel}
                onChange={setPanel}
              />
            }
          >
            <div className="border-t lg:max-h-[calc(100dvh-9rem)] lg:overflow-y-auto">
              {panel === "gallery" ? (
                <WidgetGallery
                  widgets={sources.widgets}
                  datasets={sources.datasets}
                  models={models}
                  variables={document?.variables}
                  formatLocale={formatLocale}
                  disabled={document === null}
                  busy={busy !== null}
                  onAdd={add}
                />
              ) : panel === "formulas" ? (
                <WidgetFormulasPanel
                  document={document}
                  datasets={sources.datasets}
                  review={
                    review.kind === "checked"
                      ? [...review.check.problems, ...review.check.warnings]
                      : null
                  }
                  disabled={busy !== null}
                  onApply={(next) => edit(writeDocument(next))}
                />
              ) : (
                <VersionList
                  versions={versions}
                  busy={busy !== null}
                  onOpen={open}
                  onPublish={(version) => publish(version.id)}
                />
              )}
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}

/** El widget que `addWidget` acaba de poner: el último del documento. */
function lastWidgetId(document: DocumentObject): string | undefined {
  const last: unknown = Array.isArray(document.widgets) ? document.widgets.at(-1) : undefined;
  return typeof last === "object" && last !== null && "id" in last && typeof last.id === "string"
    ? last.id
    : undefined;
}

function ReloadButton({ label }: { label: string }) {
  return (
    <button type="button" className={buttonSecondary} onClick={() => window.location.reload()}>
      {label}
    </button>
  );
}

const PARAM_LABELS = ["maximum", "minimum", "expected", "allowed", "actual"] as const;

const paramValue = (value: unknown): string =>
  Array.isArray(value)
    ? value.map(paramValue).join(", ")
    : typeof value === "object" && value !== null
      ? JSON.stringify(value)
      : String(value);

/** Lo que dice la revisión del servidor, con un clic para ir al lugar de cada problema. */
function Problems({ review, onShow }: { review: Review; onShow: (pointer: string) => void }) {
  const t = useTranslations("pages.editor");
  const problemText = useTranslations("pages.problem");
  const params = useTranslations("pages.params");
  if (review.kind !== "checked") {
    const key =
      review.kind === "checking"
        ? "checking"
        : review.kind === "notJson"
          ? "notJson"
          : "checkFailed";
    return (
      <p role="status" className="text-muted-foreground">
        {t(key)}
      </p>
    );
  }
  const { problems, warnings } = review.check;
  // El motivo llega del servidor como texto; hay una prueba de que cada uno tiene su frase.
  const textOf = (reason: string) => {
    const key = reason as Parameters<typeof problemText>[0];
    return problemText.has(key) ? problemText(key) : reason;
  };
  const list = (items: PageCheckValue["problems"]) => (
    <ul className="flex flex-col gap-2">
      {items.map((problem) => {
        const details = Object.entries(problem.params).map(([key, value]) => {
          const label = PARAM_LABELS.find((known) => known === key);
          return label ? `${params(label)}: ${paramValue(value)}` : paramValue(value);
        });
        return (
          <li key={`${problem.path}:${problem.reason}:${details.join()}`}>
            <button
              type="button"
              className="flex w-full flex-col gap-1 rounded-theme border p-2 text-left hover:bg-accent hover:text-accent-foreground"
              onClick={() => onShow(problem.path)}
            >
              <span>
                {textOf(problem.reason)}
                {details.length > 0 ? ` (${details.join("; ")})` : ""}
              </span>
              <span className="break-all text-caption text-muted-foreground">
                {problem.path === "" ? t("documentRoot") : problem.path}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
  return (
    <div role="status" className="flex flex-col gap-3">
      {problems.length === 0 ? (
        <p className="text-muted-foreground">{t("noProblems")}</p>
      ) : (
        <>
          <p className="font-strong text-danger">{t("problems", { count: problems.length })}</p>
          {list(problems)}
        </>
      )}
      {warnings.length === 0 ? null : (
        <>
          <p className="font-strong">{t("warnings")}</p>
          {list(warnings)}
        </>
      )}
    </div>
  );
}
