"use client";

/**
 * The editor of a page (F2 task 21, ADR 0236): the widget gallery and the versions on one side and
 * the drawn page on the other; the document, in the code tab. Clicking a widget of the page puts its
 * settings where the gallery is, and what is changed is seen without saving it (ADR 0329). It saves
 * and publishes through the same routes as any other client.
 */
import { breakpointScale, type PageBreakpoint, sameJson } from "@mixto/core";
import { iconButtonClass, Notice } from "@mixto/ui";
import { Redo2, Undo2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buttonPrimary, buttonSecondary } from "@/components/forms/classes";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { StatusChip } from "@/components/status-chip";
import { PreviewNotes } from "@/components/viewer/preview-notes";
import { leavesPage } from "@/lib/leave-guard";
import { workspaceHref } from "@/lib/nav";
import { type Arrangement, arrangeWidget } from "@/lib/page-editor/arrange";
import {
  createPageClient,
  type PageApiFailure,
  type PageCheckValue,
} from "@/lib/page-editor/client";
import type { CompletionSources } from "@/lib/page-editor/complete";
import { sameDocument, writeDocument } from "@/lib/page-editor/document";
import {
  type Draft,
  draftKey,
  newDraftId,
  readDrafts,
  removeDraft,
  removeSavedDrafts,
  writeDraft,
} from "@/lib/page-editor/drafts";
import { convert, widgetIn } from "@/lib/page-editor/edit-widget";
import { idleControls, suppliedParameters } from "@/lib/page-editor/filters";
import {
  canRedo,
  canUndo,
  change,
  type Edited,
  redo,
  sameWritten,
  startEditing,
  undo,
  type Written,
} from "@/lib/page-editor/history";
import {
  addWidget,
  isBox,
  previewDocument,
  type WidgetChoice,
} from "@/lib/page-editor/insert-widget";
import { rangeOfPointer } from "@/lib/page-editor/json-tree";
import type { DocumentObject, EditorModel, EditorWidgetType } from "@/lib/page-editor/model";
import { withAsked } from "@/lib/page-editor/option-shapes";
import { pageHref } from "@/lib/page-href";
import { ComparisonNotes } from "./comparison-notes";
import { FiltersPanel, useControlName } from "./filters-panel";
import { GalleryPreview } from "./gallery-preview";
import { type EditorJump, JsonEditor } from "./json-editor";
import { PagePreview, type SavedPreview, usePagePreview } from "./page-preview";
import { PublishedChanges } from "./published-changes";
import { Segmented } from "./segmented";
import { type VersionItem, VersionList } from "./version-list";
import { WidgetFormulasPanel } from "./widget-formulas-panel";
import { WidgetGallery } from "./widget-gallery";
import { WidgetPanel } from "./widget-panel";

/** The drawn page goes first: whoever builds it has no reason to see its document. */
const VIEWS = ["preview", "document"] as const;
type View = (typeof VIEWS)[number];

const VIEW_LABELS = { preview: "viewPreview", document: "viewDocument" } as const;

/** How long to wait without typing before asking for the check. */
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
  /** Whoever causes it may be further down the page: it is brought into view. */
  readonly reveal?: boolean;
  /**
   * The document a notice that something went well is about: on continuing to write, it goes away.
   */
  readonly about?: string;
}

interface Saved {
  readonly written: Written;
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
  /** Who edits: the browser drafts belong to each person. */
  owner: string;
  page: { id: string; name: string; slug: string };
  /** The last saved version when the screen was opened. */
  initial: { readonly text: string; readonly number: number; readonly versionId: string };
  /** From newest to oldest; it arrives again from the server after each change. */
  versions: readonly VersionItem[];
  sources: CompletionSources;
  /** The published data models that can be put on the page. */
  models: readonly EditorModel[];
  /** The regional format of the workspace data, and the language that replaces it if missing. */
  formatLocale: { data: string; space: string };
  /** The number of the version `preview` draws: after saving, the new one takes a moment to arrive. */
  previewNumber: number;
  preview: SavedPreview;
}) {
  const t = useTranslations("pages.editor");
  const side = useTranslations("pages.side");
  const gallery = useTranslations("pages.gallery");
  const changesText = useTranslations("pages.changes");
  const router = useRouter();
  const client = useMemo(() => createPageClient(slug), [slug]);
  /** What is written and what can be undone of it: it only changes through `put`. */
  const [now, setNow] = useState<Edited>(() => startEditing(initial.text));
  const { text, document } = now.written;
  const [saved, setSaved] = useState<Saved>(() => ({
    written: now.written,
    number: initial.number,
    versionId: initial.versionId,
  }));
  const [review, setReview] = useState<Review>({ kind: "checking" });
  const [view, setView] = useState<View>("preview");
  const [panel, setPanel] = useState<"gallery" | "formulas" | "versions">("gallery");
  const [busy, setBusy] = useState<"save" | "publish" | "open" | null>(null);
  const [notice, setNotice] = useState<Message | null>(null);
  const [jump, setJump] = useState<EditorJump | null>(null);
  /** The draft that put itself in the editor, to be able to discard it. */
  const [recovered, setRecovered] = useState(false);
  /** The drafts that did not put themselves: the person decides what to do with each one. */
  const [others, setOthers] = useState<readonly Draft[]>([]);
  const restored = useRef(false);
  /** What is written now, also for what finishes saving while writing goes on. */
  const current = useRef(now);
  /** The just added widget, until the page shows it. */
  const [reveal, setReveal] = useState<string | null>(null);
  /** The widget whose settings are open. */
  const [selected, setSelected] = useState<string | null>(null);
  const previewArea = useRef<HTMLDivElement>(null);
  const noticeArea = useRef<HTMLDivElement>(null);
  /** The draft of this open editor. */
  const draftId = useRef("");
  const ownDraft = useCallback(() => {
    if (draftId.current === "") draftId.current = newDraftId();
    return draftId.current;
  }, []);

  const dirty = useMemo(
    () => !sameWritten(now.written, saved.written),
    [now.written, saved.written],
  );
  const live = versions.find((v) => v.published) ?? null;
  const published = live?.number ?? null;
  /** There is something that publishing would change, or would once saved. */
  const ahead = live !== null && (dirty || live.number !== saved.number);
  const [comparing, setComparing] = useState(false);
  const publishable = review.kind === "checked" && review.check.publishable;
  const idle = useMemo(() => (document === null ? [] : idleControls(document)), [document]);
  const controlName = useControlName(sources.widgets);
  const filtersText = useTranslations("pages.filters");

  /** Puts something in the editor and leaves it as a draft while it is not saved. */
  const put = useCallback(
    (next: Edited, against: Saved): boolean => {
      current.current = next;
      setNow(next);
      if (sameWritten(next.written, against.written)) {
        removeDraft(window.localStorage, owner, page.id, ownDraft());
        setRecovered(false);
        return true;
      }
      return writeDraft(window.localStorage, owner, page.id, {
        id: ownDraft(),
        base: against.number,
        text: next.written.text,
        at: Date.now(),
      });
    },
    [owner, page.id, ownDraft],
  );
  /** Changes what is written, and it can be undone. `about`: what is being typed, if it is. */
  const edit = useCallback(
    (next: string, about: string | null = null) =>
      put(change(current.current, next, about, Date.now()), saved),
    [put, saved],
  );
  /**
   * A change that is not typed in the code. What an option needs is asked for in the same change
   * (ADR 0396), so that undoing takes both.
   */
  const write = useCallback(
    (next: DocumentObject, about: string | null = null) =>
      edit(
        writeDocument(withAsked(current.current.written.document, next, sources.widgets)),
        about,
      ),
    [edit, sources.widgets],
  );
  const step = useCallback(
    (to: typeof undo) => {
      const found = to(current.current);
      if (found !== null) put(found, saved);
    },
    [put, saved],
  );
  // The same keys as anywhere. In a text field and in the code, theirs: they undo what was typed there.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "z" || !(event.metaKey || event.ctrlKey) || event.altKey) {
        return;
      }
      if (event.defaultPrevented || writesText(event.target)) return;
      event.preventDefault();
      step(event.shiftKey ? redo : undo);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step]);

  // On opening, what was left unsaved.
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    removeSavedDrafts(window.localStorage, owner, page.id, initial.text);
    const found = readDrafts(window.localStorage, owner, page.id);
    const mine = found.find((draft) => draft.base === initial.number);
    setOthers(found.filter((draft) => draft !== mine));
    if (mine === undefined) return;
    // It becomes that of this editor; the previous one is deleted only if the new one was left
    // written.
    if (put(startEditing(mine.text), saved)) {
      removeDraft(window.localStorage, owner, page.id, mine.id);
    }
    setRecovered(true);
  }, [owner, page.id, initial, put, saved]);

  const discardRecovered = () => {
    edit(saved.written.text);
  };
  const other = others[0];
  const resolveOther = (use: boolean) => {
    if (other === undefined) return;
    let rest = others.slice(1);
    if (use) {
      // What is written and unsaved is not simply replaced: it is offered as a draft.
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

  // Another tab may take or discard the draft of this editor. While it stays open with changes, it
  // writes it again: what it has is not left without a copy.
  useEffect(() => {
    if (!dirty) return;
    const restore = (event: StorageEvent) => {
      if (event.newValue !== null || event.key !== draftKey(owner, page.id, ownDraft())) return;
      put(current.current, saved);
    };
    window.addEventListener("storage", restore);
    return () => window.removeEventListener("storage", restore);
  }, [dirty, owner, page.id, ownDraft, put, saved]);

  // The check is the server's: the same one that decides on saving and publishing.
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

  // With unsaved changes, leaving asks to confirm: the browser warns on closing or reloading, and a
  // link of the app itself asks before changing screen.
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

  // Two saves in a row with the same number would collide with each other: only one at a time.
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

  /** Saves that document as a new version and reports with `done`. */
  const store = useCallback(
    (next: DocumentObject, written: string, done: string) => {
      void run("save", async () => {
        const response = await client.save(page.id, next, saved.number);
        if (!response.ok) {
          setNotice(failureNotice(response));
          return;
        }
        const { version } = response.value;
        const stored: Saved = {
          written: startEditing(written).written,
          number: version.number,
          versionId: version.id,
        };
        setRecovered(false);
        setSaved(stored);
        removeSavedDrafts(window.localStorage, owner, page.id, written);
        // What was written while saving stays as a draft of the new version.
        put(current.current, stored);
        setOthers((list) => list.filter((draft) => !sameDocument(draft.text, written)));
        setNotice({ tone: "status", text: done, about: written });
        router.refresh();
      });
    },
    [run, client, page.id, owner, saved.number, put, failureNotice, router],
  );
  const save = useCallback(() => {
    if (document === null || !dirty) return;
    store(document, text, t("saved"));
  }, [document, dirty, store, text, t]);

  // After saving, the page goes on with what is written until the new version arrives drawn.
  const { shown: drawn, problem } = usePagePreview({
    client,
    pageId: page.id,
    saved: preview,
    document,
    live: dirty || previewNumber < saved.number,
  });

  // The new widget is already drawn: it is brought into view.
  useEffect(() => {
    if (reveal === null || !drawn?.view.widgets.some((widget) => widget.id === reveal)) return;
    cellOf(previewArea.current, reveal)?.scrollIntoView({ block: "center" });
    setReveal(null);
  }, [reveal, drawn]);

  const savedDocument = saved.written.document;
  const chosen = selected === null ? null : widgetIn(document, selected);
  const chosenType = sources.widgets.find((type) => type.type === chosen?.type) ?? null;
  /** The document with the chosen widget in today's version of its type; `null` while it arrives. */
  const configurable = useMemo(() => {
    if (document === null || selected === null || chosen === null) return null;
    if (chosenType === null || chosen.typeVersion === chosenType.version) return document;
    // The server converts it, and only what it converted from this same widget is good.
    const { converted } = drawn?.view.widgets.find((widget) => widget.id === selected) ?? {};
    const from = widgetIn(drawn?.document ?? savedDocument, selected);
    if (!converted || !sameButPlace(from, chosen)) return null;
    return convert(document, selected, converted);
  }, [document, selected, chosen, chosenType, drawn, savedDocument]);
  const configuring = view === "preview" && selected !== null && configurable !== null;
  /** How it goes on the page: only a card and a container take the rows they are given. */
  const frame = drawn?.view.widgets.find((widget) => widget.id === selected)?.frame;

  const closeSettings = useCallback(() => {
    setSelected(null);
    if (selected === null) return;
    // Whoever goes with the keyboard goes on from the widget they were in.
    cellOf(previewArea.current, selected)
      ?.querySelector<HTMLElement>("[data-mx-select]")
      ?.focus({ preventScroll: true });
  }, [selected]);
  useEffect(() => {
    if (!configuring) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) closeSettings();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [configuring, closeSettings]);
  // Where the settings come up from below, the widget goes to the part that is still seen.
  useEffect(() => {
    if (!configuring || selected === null) return;
    if (window.matchMedia(`(min-width: ${breakpointScale.lg}px)`).matches) return;
    cellOf(previewArea.current, selected)?.scrollIntoView({ block: "start" });
  }, [configuring, selected]);

  const arrangeText = useTranslations("pages.arrange");
  /** Where the last widget moved or resized ended up, for whoever does not see it. */
  const [arranged, setArranged] = useState("");
  const arrange = useCallback(
    (id: string, breakpoint: PageBreakpoint, asked: Arrangement) => {
      // Over what is written now: arrows are pressed faster than the page is drawn.
      const written = current.current.written.document;
      if (written === null) return;
      const type = sources.widgets.find((one) => one.type === widgetIn(written, id)?.type);
      const least = type?.minSizes[breakpoint] ?? { w: 1, h: 1 };
      const next = arrangeWidget(written, id, breakpoint, asked, least);
      const box = next === null ? null : boxOf(next, id, breakpoint);
      if (next === null || box === null) return;
      write(next);
      setArranged(
        arrangeText("placed", { column: box.x + 1, row: box.y + 1, width: box.w, height: box.h }),
      );
    },
    [sources.widgets, write, arrangeText],
  );

  // A failure is said at the top: whoever is further down the page has to see it.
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
      const key = sameDocument(written, saved.written.text) ? "opened" : "openedUnsaved";
      setNotice({
        tone: "status",
        text: t(key, { number: version.number }),
        about: written,
        reveal: true,
      });
    });
  };

  // Adding from the gallery saves: the preview draws what is saved, and the widget is seen right
  // away.
  const add = (type: EditorWidgetType, choice: WidgetChoice) => {
    if (document === null) return;
    const next = addWidget(document, type, choice, sources.widgets, {
      datasets: sources.datasets,
      models,
    });
    const written = writeDocument(next);
    edit(written);
    setReveal(lastWidgetId(next) ?? null);
    const name = choice.title.trim() === "" ? choice.typeName : choice.title.trim();
    store(next, written, gallery("addedSaved", { name }));
  };
  const shown = notice?.about === undefined || notice.about === text ? notice : null;
  // Someone saved after what this editor has: the preview already shows theirs.
  const latest = versions[0]?.number ?? saved.number;

  /** Why the page does not show the last thing written. */
  const behind = document === null ? "invalid" : problem;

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
            {ahead ? (
              <button
                type="button"
                className={`${buttonSecondary} shadow-raised`}
                aria-expanded={comparing}
                onClick={() => setComparing((open) => !open)}
              >
                {changesText("button")}
              </button>
            ) : null}
            <span className="flex">
              {(
                [
                  ["undo", Undo2, undo, canUndo],
                  ["redo", Redo2, redo, canRedo],
                ] as const
              ).map(([name, Icon, to, can]) => (
                <button
                  key={name}
                  type="button"
                  aria-label={t(name)}
                  title={t(name)}
                  className={iconButtonClass("ghost")}
                  disabled={!can(now)}
                  onClick={() => step(to)}
                >
                  <Icon aria-hidden className="size-4" />
                </button>
              ))}
            </span>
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
      {ahead && comparing ? (
        <PublishedChanges
          client={client}
          pageId={page.id}
          version={live}
          written={now.written}
          unsaved={dirty}
          widgets={sources.widgets}
          datasets={sources.datasets}
          models={models}
        />
      ) : null}
      {idle.map((control) => (
        <Notice
          key={control.id}
          tone="warning"
          toneLabel={t("tones.warning")}
          title={filtersText("idle", { name: controlName(control) })}
        >
          {filtersText("idleHint")}
        </Notice>
      ))}
      <div className="flex">
        <Segmented
          label={t("viewLabel")}
          options={VIEWS.map((each) => ({ value: each, label: t(VIEW_LABELS[each]) }))}
          value={view}
          onChange={setView}
        />
      </div>

      <div
        className={`grid items-start gap-4 lg:grid-cols-[19rem_minmax(0,1fr)] ${configuring ? "max-lg:pb-[52dvh]" : ""}`}
      >
        <div className="grid min-w-0 items-start gap-4">
          {/* The editor stays mounted even if hidden: it keeps the cursor and undo. */}
          <div hidden={!showDocument} className="min-w-0">
            <Panel title={t("documentTitle")}>
              <div className="border-t [&>div>p]:border-t [&>div>p]:px-4 [&>div>p]:py-2">
                <JsonEditor
                  value={text}
                  onChange={(next) => edit(next, "code")}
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
              <FiltersPanel
                document={document}
                widgets={sources.widgets}
                datasets={sources.datasets}
                models={models}
                disabled={busy !== null}
                onApply={write}
              />
              <Panel
                title={t("previewLabel")}
                actions={
                  <p className="text-caption text-muted-foreground">
                    {t("previewOf", { number: previewNumber })}
                    {dirty && behind === null
                      ? ` · ${t(drawn?.document === document ? "previewLive" : "previewStale")}`
                      : ""}
                  </p>
                }
              >
                {behind === null ? null : (
                  <p role="status" className="border-t px-4 py-2 text-caption text-warning">
                    {t(`behind.${behind}`)}
                  </p>
                )}
                <p role="status" className="sr-only">
                  {arranged}
                </p>
                <div className="border-t bg-background p-3">
                  {drawn === null ? (
                    <p role="alert">{t("previewBroken")}</p>
                  ) : (
                    <PreviewNotes.Provider
                      value={(data, timeZone) => (
                        <ComparisonNotes
                          datasets={sources.datasets}
                          written={text}
                          data={data}
                          timeZone={timeZone}
                          disabled={busy !== null}
                          edit={edit}
                        />
                      )}
                    >
                      <PagePreview
                        slug={slug}
                        pageId={page.id}
                        client={client}
                        saved={preview}
                        shown={drawn}
                        area={previewArea}
                        selected={configuring ? selected : null}
                        onSelect={setSelected}
                        onArrange={arrange}
                      />
                    </PreviewNotes.Provider>
                  )}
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

        {/* It goes after the page, which is how it is read on a phone. On a wide screen it stays on
            the left and in view, and the list, which is long, scrolls inside. */}
        <div className="min-w-0 lg:sticky lg:top-16 lg:order-first">
          {configuring ? (
            <WidgetPanel
              key={selected}
              document={configurable}
              id={selected}
              type={chosenType}
              datasets={sources.datasets}
              models={models}
              formatLocale={formatLocale}
              sized={frame === "card" || frame === "plain"}
              onChange={(next, about) =>
                write(next, about === undefined ? null : `${selected}:${about}`)
              }
              onClose={closeSettings}
              onCode={() => showProblem(`/widgets/${indexOfWidget(document, selected)}`)}
            />
          ) : null}
          {/* What was being filled in to add a widget is still there on closing the settings. */}
          <div hidden={configuring}>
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
                    supplied={(dataset) => (document ? suppliedParameters(document, dataset) : [])}
                    formatLocale={formatLocale}
                    disabled={document === null}
                    busy={busy !== null}
                    preview={(type, choice, label) =>
                      document === null ? null : (
                        <GalleryPreview
                          slug={slug}
                          pageId={page.id}
                          client={client}
                          saved={preview}
                          label={label}
                          document={previewDocument(document, type, choice, sources.widgets, {
                            datasets: sources.datasets,
                            models,
                          })}
                        />
                      )
                    }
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
                    onApply={write}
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
    </div>
  );
}

/** Where one types: there the keys to undo are those of the field itself. */
function writesText(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) return !["checkbox", "radio"].includes(target.type);
  return target instanceof HTMLTextAreaElement || target.isContentEditable;
}

/** The cell of a widget in the drawn page. */
const cellOf = (area: HTMLElement | null, widget: string): HTMLElement | null =>
  area?.querySelector<HTMLElement>(`[data-mx-cell="${CSS.escape(widget)}"]`) ?? null;

const indexOfWidget = (document: DocumentObject | null, id: string): number =>
  Array.isArray(document?.widgets)
    ? document.widgets.findIndex((widget: { id?: unknown } | null) => widget?.id === id)
    : -1;

/** Whether it is the same widget, wherever it is on the grid: converting it does not look there. */
const sameButPlace = (a: object | null, b: object | null): boolean =>
  sameJson({ ...a, layout: null }, { ...b, layout: null });

/** Where a widget is on that screen. */
const boxOf = (document: DocumentObject, id: string, breakpoint: PageBreakpoint) => {
  const box = (widgetIn(document, id)?.layout as Partial<Record<PageBreakpoint, unknown>>)?.[
    breakpoint
  ];
  return isBox(box) ? box : null;
};

/** The widget `addWidget` just put: the last of the document. */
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

/** What the server check says, with a click to go to the place of each problem. */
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
  // The reason arrives from the server as text; there is a test that each one has its sentence.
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
