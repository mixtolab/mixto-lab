"use client";

/**
 * The editor of a page (F2 task 21, ADR 0236): the data always in sight on one side, what the chosen
 * chart shows over the drawn page, and the page itself (ADR 0388); the document, in the code tab.
 * How a chart looks, the gallery, the formulas and the versions open beside it, and what is changed
 * is seen without saving it (ADR 0329). It saves and publishes through the same routes as any other
 * client.
 */
import { breakpointScale, type PageBreakpoint, sameJson } from "@mixto/core";
import { writtenNumbers } from "@mixto/core/format";
import { Notice } from "@mixto/ui";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BringFiles } from "@/components/bring/use-bring-file";
import { AskData, type Wanted } from "@/components/data-requests/ask-data";
import { buttonSecondary } from "@/components/forms/classes";
import { Panel } from "@/components/panel";
import { PreviewNotes } from "@/components/viewer/preview-notes";
import { Segmented } from "@/components/workbench/segmented";
import { SidePanel } from "@/components/workbench/side-panel";
import { useUndoKeys } from "@/components/workbench/undo-tools";
import { Workbench } from "@/components/workbench/workbench";
import { type BringStart, newQueryHref } from "@/lib/bring/client";
import { engineLocale } from "@/lib/engine-locale";
import { leavesPage } from "@/lib/leave-guard";
import { litBy, type MapChoice, stillThere } from "@/lib/model-map/graph";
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
import { hasFigures, idleControls, suppliedParameters } from "@/lib/page-editor/filters";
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
import { withTableColumns } from "@/lib/page-editor/own-columns";
import {
  type LeftInModel,
  stillToCome,
  withLeft,
  withPageMeasures,
  withThoseOfPage,
} from "@/lib/page-editor/page-measures";
import { type StartingCatalog, withStartingChart } from "@/lib/page-editor/starting-charts";
import { type Area, areaOf } from "@/lib/page-editor/structure";
import { followTouched } from "@/lib/page-editor/touched-figure";
import { followTouchedRow } from "@/lib/page-editor/touched-row";
import { pageHref } from "@/lib/page-href";
import { useAppFormat } from "@/lib/use-format";
import { useWidgetFormat } from "@/lib/use-widget-format";
import { ChartStrip, isEmpty, type SideTool } from "./chart-strip";
import { ComparisonNotes } from "./comparison-notes";
import { useDataBrings, usePublished } from "./data-brings";
import { useDataDesk } from "./data-desk";
import { DataLinks } from "./data-links";
import { DataList } from "./data-list";
import { EditorBar } from "./editor-bar";
import { useAutoTitle } from "./field-names";
import { useControlName } from "./filters-panel";
import { GalleryPreview } from "./gallery-preview";
import { type EditorJump, JsonEditor } from "./json-editor";
import { MeasureCard } from "./measure-card";
import { useMeasureDesk } from "./measure-desk";
import { chartsUsing, isLit, usePageMap } from "./page-map";
import { PageModelStrip, PageModelView } from "./page-model";
import { PagePreview, type SavedPreview, usePagePreview } from "./page-preview";
import { PublishedChanges } from "./published-changes";
import { StartingCharts, useStartingCharts } from "./starting-charts";
import { type VersionItem, VersionList } from "./version-list";
import { WidgetFormulasPanel } from "./widget-formulas-panel";
import { WidgetGallery } from "./widget-gallery";
import { WidgetPanel } from "./widget-panel";

/** The drawn page goes first: whoever builds it has no reason to see its document. */
const VIEWS = ["preview", "model", "document"] as const;
type View = (typeof VIEWS)[number];

const VIEW_LABELS = {
  preview: "viewPreview",
  model: "viewModel",
  document: "viewDocument",
} as const;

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
  models: offered,
  formatLocale,
  previewNumber,
  preview,
  prepares,
}: {
  slug: string;
  /** What whoever edits can do with the data: it decides which links they are offered. */
  prepares: {
    /** They look at the tables and the models and put them in the page. */
    readonly uses: boolean;
    /** They also make and change them. */
    readonly queries: boolean;
    readonly connections: boolean;
    /** How they bring a file; `null` if they cannot. */
    readonly files: BringFiles | null;
  };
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
  const locale = useLocale();
  const said = useAppFormat();
  const side = useTranslations("pages.side");
  const data = useTranslations("pages.data");
  const gallery = useTranslations("pages.gallery");
  const bringText = useTranslations("bring");
  const router = useRouter();
  const client = useMemo(() => createPageClient(slug), [slug]);
  /** What is written and what can be undone of it: it only changes through `put`. */
  const [now, setNow] = useState<Edited>(() => startEditing(initial.text));
  const { text, document } = now.written;
  const known = useMemo(
    () => withTableColumns(offered, sources.datasets),
    [offered, sources.datasets],
  );
  /** Only what the page declares over its models changes them, and not each thing that is written. */
  const declared = JSON.stringify({ models: document?.models, measures: document?.measures });
  /** The measures that were left in their model from here, until it is read again. */
  const [left, setLeft] = useState<readonly LeftInModel[]>([]);
  useEffect(() => {
    setLeft((all) => {
      const rest = stillToCome(known, all);
      return rest.length === all.length ? all : rest;
    });
  }, [known]);
  const models = useMemo(
    () => withPageMeasures(withLeft(known, left), JSON.parse(declared)),
    [known, left, declared],
  );
  const [saved, setSaved] = useState<Saved>(() => ({
    written: now.written,
    number: initial.number,
    versionId: initial.versionId,
  }));
  const [review, setReview] = useState<Review>({ kind: "checking" });
  const [view, setView] = useState<View>("preview");
  /** What is open beside the page, and whether the look of the chosen chart is. */
  const [tool, setTool] = useState<Exclude<SideTool, "look"> | null>(null);
  const [looks, setLooks] = useState(false);
  /** Where the list does not fit beside the page, it comes up from below. */
  const [listed, setListed] = useState(false);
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
  const idle = useMemo(
    () => (document === null || !hasFigures(document) ? [] : idleControls(document)),
    [document],
  );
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
  const write = useCallback(
    (next: DocumentObject, about: string | null = null) => {
      const before = current.current.written.document;
      const catalog = { types: sources.widgets, datasets: sources.datasets, models };
      const asked = withAsked(before, next, sources.widgets);
      const figures = followTouched(before, asked, catalog);
      edit(writeDocument(followTouchedRow(before, figures, catalog)), about);
    },
    [edit, sources.widgets, sources.datasets, models],
  );
  const step = useCallback(
    (to: typeof undo) => {
      const found = to(current.current);
      if (found !== null) put(found, saved);
    },
    [put, saved],
  );
  const undoLast = useCallback(() => step(undo), [step]);
  const redoLast = useCallback(() => step(redo), [step]);
  useUndoKeys(undoLast, redoLast);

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

  const numbers = useMemo(
    () => writtenNumbers(engineLocale(formatLocale.data, formatLocale.space)),
    [formatLocale.data, formatLocale.space],
  );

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
  /** Where a new widget goes: with the chosen one or, without any in an area, in the tab in sight. */
  const inside = () =>
    areaOf(chosen) ??
    (document === null ? null : areaInSight(previewArea.current, document, sources.widgets));
  const desk = useDataDesk({
    document: configuring ? configurable : document,
    selected: configuring ? selected : null,
    types: sources.widgets,
    datasets: sources.datasets,
    models,
    inside,
    onEdit: write,
    onSelect: (id, made = false) => {
      if (id === null) closeSettings();
      else setSelected(id);
      if (!made || id === null) return;
      setView("preview");
      setReveal(id);
    },
    onMeasure: (model, name) => {
      measures.start(model, name);
      // What is touched goes in its formula: on a phone too, the list is in sight.
      setListed(true);
    },
  });
  const brings = useDataBrings(slug, preview.environment, {
    datasets: sources.datasets,
    models: offered,
  });
  // ── Where each figure comes from ───────────────────────────────────────────────────
  const spaceId = desk.space.kind === "model" ? desk.space.model.id : null;
  const { published: ofModel, figures } = usePublished(brings, spaceId, document);
  const whole = ofModel?.document ?? null;
  const withPage = useMemo(
    () =>
      whole === null || spaceId === null
        ? null
        : withThoseOfPage(whole, JSON.parse(declared), spaceId),
    [whole, spaceId, declared],
  );
  const origin = usePageMap(desk, { datasets: sources.datasets, models }, withPage);
  /** What was touched of the map besides its charts; without it, the one chosen on the page. */
  const [traced, setTraced] = useState<MapChoice | null>(null);
  const chartAt = origin?.charts.findIndex((one) => one.id === selected) ?? -1;
  const choice: MapChoice | null =
    traced !== null && origin !== null && stillThere(origin.map, traced)
      ? traced
      : chartAt < 0
        ? null
        : { kind: "page", at: chartAt };
  const lit = origin === null || view !== "model" ? NOTHING_LIT : litBy(origin.map, choice);
  const trace = (next: MapChoice) => {
    // A chart chosen here is the one that is chosen on going back.
    const chart = next.kind === "page" ? origin?.charts[next.at] : undefined;
    setTraced(chart === undefined ? next : null);
    if (chart !== undefined) setSelected(chart.id);
  };
  /** The map opens with what is chosen on the page, and not with what was seen there before. */
  const see = (next: View) => {
    setTraced(null);
    setView(next);
  };
  const seeFrom = (next: MapChoice) => {
    setTraced(next);
    setListed(false);
    setView("model");
  };
  // ── A measure of the page ──────────────────────────────────────────────────────────
  const measureText = useTranslations("pages.measure");
  const measures = useMeasureDesk({
    document,
    models,
    datasets: sources.datasets,
    brings,
    onEdit: write,
    onLeft: (more) => setLeft((all) => [...all, ...more]),
    onMade: ({ modelId, name, label, shared }) => {
      const model = models.find((one) => one.id === modelId)?.name ?? "";
      desk.made({
        modelId,
        name,
        said: shared
          ? measureText("shared", { name: label, model })
          : measureText("created", { name: label }),
        starts: view === "preview",
      });
      if (view === "model") setTraced({ kind: "measure", name });
    },
    onRefresh: () => router.refresh(),
  });
  const { writing } = measures;
  const format = useWidgetFormat(preview.environment, preview.fallbackLocale);
  /** The charts that use what is being looked at in the list are marked while it is. */
  const pointed = useRef<MapChoice | null>(null);
  const mark = useCallback(() => {
    const { current } = pointed;
    const using = new Set(current === null || origin === null ? [] : chartsUsing(origin, current));
    for (const cell of previewArea.current?.querySelectorAll<HTMLElement>("[data-mx-cell]") ?? []) {
      cell.toggleAttribute("data-uses", using.has(cell.dataset.mxCell ?? ""));
    }
  }, [origin]);
  // What the page has may change under a row that is still being looked at.
  useEffect(mark, [mark]);
  const point = useCallback(
    (place: MapChoice | null) => {
      pointed.current = place;
      mark();
    },
    [mark],
  );
  // On the map the rows of the list are chosen, not looked at: nobody says that it ended.
  useEffect(() => {
    if (view === "model") point(null);
  }, [view, point]);
  // An empty page shows what its data can say, already drawn.
  const autoTitle = useAutoTitle();
  const titleOf = useRef(autoTitle);
  useLayoutEffect(() => {
    titleOf.current = autoTitle;
  });
  const startingCatalog = useMemo<StartingCatalog>(
    () => ({
      types: sources.widgets,
      datasets: sources.datasets,
      models,
      titleOf: (...asked) => titleOf.current(...asked),
      nameOf: ({ name }) => (locale.startsWith("es") ? name.es : name.en),
    }),
    [sources.widgets, sources.datasets, models, locale],
  );
  const starting = useStartingCharts({
    client,
    pageId: page.id,
    preview,
    document: view === "preview" && isEmpty(desk) ? document : null,
    source: desk.beside,
    catalog: startingCatalog,
  });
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
  // Escape goes back one step at a time: first what was being done, and then the chart.
  const back = writing
    ? writing.close
    : desk.waiting
      ? () => desk.wait(null)
      : desk.starting
        ? desk.cancelStart
        : configuring
          ? closeSettings
          : null;
  useEffect(() => {
    if (back === null) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) back();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  // Where something comes up from below, the widget goes to the part that is still seen.
  const covered = listed || (configuring ? looks : tool !== null && view !== "model");
  useEffect(() => {
    if (!configuring || selected === null || !covered) return;
    if (window.matchMedia(`(min-width: ${breakpointScale.lg}px)`).matches) return;
    cellOf(previewArea.current, selected)?.scrollIntoView({ block: "start" });
  }, [configuring, selected, covered]);
  // The same on the map, with what is chosen in the list that covers it.
  const mapArea = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (view !== "model" || !listed || traced === null) return;
    if (window.matchMedia(`(min-width: ${breakpointScale.lg}px)`).matches) return;
    mapArea.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
  }, [view, listed, traced]);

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
    const next = addWidget(document, type, { ...choice, inside: inside() }, sources.widgets, {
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

  // Data is prepared in another tab: on coming back what there is now is read again. What is
  // written on the page stays, because only the sources arrive again.
  /** A table is being brought over the page. */
  const [bringing, setBringing] = useState<{ readonly start: BringStart | null } | null>(null);
  const { arriving } = desk;
  const cameFor = useRef(false);
  useEffect(() => {
    if (arriving !== null) {
      cameFor.current = true;
      // If it takes too long, the page does not stay covered: it will be there when it comes.
      const timer = setTimeout(() => setBringing(null), ARRIVAL_MS);
      return () => clearTimeout(timer);
    }
    if (cameFor.current) {
      cameFor.current = false;
      setBringing(null);
    }
  }, [arriving]);
  const wentForData = useRef(false);
  useEffect(() => {
    const back = () => {
      if (window.document.visibilityState !== "visible" || !wentForData.current) return;
      wentForData.current = false;
      router.refresh();
    };
    window.document.addEventListener("visibilitychange", back);
    return () => window.document.removeEventListener("visibilitychange", back);
  }, [router]);
  /** What is asked of whoever changes the data, from something that closes on asking. */
  const [asking, setAsking] = useState<Wanted | null>(null);
  const dataLinks = useMemo(
    () => ({
      slug,
      pageId: page.id,
      canUse: prepares.uses,
      canQuery: prepares.queries,
      canConnect: prepares.connections,
      onLeave: () => {
        wentForData.current = true;
      },
      onBring: () => setBringing({ start: null }),
      onAsk: setAsking,
    }),
    [slug, page.id, prepares.uses, prepares.queries, prepares.connections],
  );

  /** What a person knows the widget of a problem by: its title or, without one, what it is. */
  const problemWidgetName = (pointer: string): string | null => {
    const widget = widgetAt(document, pointer);
    if (widget === null) return null;
    if (widget.title !== null) return widget.title;
    const name = sources.widgets.find((one) => one.type === widget.type)?.name;
    if (name === undefined) return widget.type;
    return locale.startsWith("es") ? name.es : name.en;
  };

  const chartName = (id: string | null): string | null => {
    const widget = id === null ? null : widgetIn(document, id);
    if (widget === null) return null;
    return desk.nameOf(widget, sources.widgets.find((one) => one.type === widget.type) ?? null);
  };

  const notices = (
    <div className="flex flex-col gap-3 not-has-[>:not(:empty)]:hidden">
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
      {idle.length === 0 ? null : (
        <Notice
          tone="warning"
          toneLabel={t("tones.warning")}
          title={filtersText("idle", {
            count: idle.length,
            names: said.list(
              idle.map((control) => filtersText("quoted", { name: controlName(control) })),
            ),
          })}
        >
          {filtersText("idleHint")}
        </Notice>
      )}
    </div>
  );

  return (
    <DataLinks.Provider value={dataLinks}>
      {bringing === null ? null : (
        <BringScreen
          slug={slug}
          files={prepares.files}
          canConnect={prepares.connections}
          environment={preview.environment}
          start={bringing.start}
          modelId={spaceId}
          back={() => setBringing(null)}
          backLabel={bringText("backToPage")}
          apart
          onSql={(connectionId) => {
            dataLinks.onLeave();
            window.open(newQueryHref(slug, connectionId), "_blank", "noreferrer");
          }}
          onBrought={({ datasetId, name, model }, beside) => {
            desk.arrive({
              datasetId,
              beside,
              modelId: model?.id ?? null,
              said:
                model === null
                  ? bringText("broughtSaid", { name })
                  : bringText("joinedSaid", { name, model: model.name }),
            });
            setListed(true);
            router.refresh();
          }}
        />
      )}
      <Workbench
        hidden={bringing !== null}
        bar={
          <EditorBar
            back={workspaceHref(slug, "/pages")}
            title={page.name}
            unsaved={dirty}
            saved={saved.number}
            published={published}
            open={published === null ? null : pageHref(slug, page.slug)}
            comparing={ahead ? comparing : null}
            onCompare={() => setComparing((open) => !open)}
            busy={busy}
            views={
              <Segmented
                label={t("viewLabel")}
                options={VIEWS.map((each) => ({ value: each, label: t(VIEW_LABELS[each]) }))}
                value={view}
                onChange={see}
              />
            }
            onUndo={canUndo(now) ? undoLast : null}
            onRedo={canRedo(now) ? redoLast : null}
            onSave={document === null || !dirty ? null : save}
            onPublish={
              dirty || !publishable || published === saved.number
                ? null
                : () => publish(saved.versionId, saved.number)
            }
          />
        }
        list={
          <DataList
            desk={desk}
            brings={brings}
            figures={figures}
            writing={writing}
            tracing={
              view === "model"
                ? {
                    choice,
                    isLit: (one) => origin !== null && isLit(origin, lit, one),
                    onChoose: trace,
                  }
                : null
            }
            onPoint={point}
            onOrigin={seeFrom}
            onJoin={prepares.queries ? (datasetId) => setBringing({ start: { datasetId } }) : null}
            onClose={() => setListed(false)}
          />
        }
        listed={listed}
        onList={() => setListed(true)}
        listName={data("label")}
        covered={covered}
        flush={view === "model"}
        strip={
          view === "model" ? (
            <PageModelStrip
              desk={desk}
              brings={brings}
              figures={figures}
              page={origin}
              choice={choice}
              chart={chartName(selected)}
              own={choice?.kind === "page" && choice.at === chartAt}
              onBack={() => setView("preview")}
            />
          ) : (
            <ChartStrip
              desk={desk}
              numbers={numbers}
              proposing={starting.any}
              tools={["gallery", "formulas", "versions"]}
              open={configuring ? (looks ? "look" : null) : tool}
              onTool={(next) => {
                setListed(false);
                if (configuring) setLooks(next === "look");
                else setTool(next === "look" ? null : next);
              }}
              onList={() => setListed(true)}
            />
          )
        }
        over={
          writing === null ? null : (
            <MeasureCard
              key={`${writing.draft.modelId} ${writing.draft.name ?? ""}`}
              writing={writing}
              brings={brings}
              document={document}
              pageId={page.id}
              shares={prepares.queries}
              chartName={chartName}
              format={format}
            />
          )
        }
        side={
          <>
            {configuring && looks ? (
              <WidgetPanel
                key={selected}
                document={configurable}
                id={selected}
                type={chosenType}
                types={sources.widgets}
                datasets={sources.datasets}
                models={models}
                formatLocale={formatLocale}
                format={format}
                variables={drawn?.view.variables ?? []}
                sized={frame === "card" || frame === "plain"}
                onChange={(next, about) =>
                  write(next, about === undefined ? null : `${selected}:${about}`)
                }
                onClose={() => setLooks(false)}
                onCode={() => showProblem(`/widgets/${indexOfWidget(document, selected)}`)}
              />
            ) : null}
            {/* What was being filled in to add a widget is still there after looking at another. */}
            {tool === null ? null : (
              <SidePanel
                title={side(tool)}
                hidden={configuring || view === "model"}
                onClose={() => setTool(null)}
              >
                {tool === "gallery" ? (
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
                ) : tool === "formulas" ? (
                  <WidgetFormulasPanel
                    document={document}
                    datasets={sources.datasets}
                    models={models}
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
              </SidePanel>
            )}
          </>
        }
      >
        {view !== "model" ? null : (
          <PageModelView
            area={mapArea}
            desk={desk}
            brings={brings}
            figures={figures}
            page={origin}
            published={ofModel}
            pageId={page.id}
            choice={choice}
            writing={writing !== null}
            onChoose={trace}
          />
        )}
        <div hidden={view === "model"} className="min-w-0">
          <div className="flex min-w-0 flex-col gap-3 p-3">
            {notices}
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
                  <Problems review={review} nameOf={problemWidgetName} onShow={showProblem} />
                </div>
              </Panel>
            </div>
            {view !== "preview" ? null : (
              <>
                <section
                  aria-label={t("previewLabel")}
                  className={`min-w-0 rounded-theme-large [&_[data-uses]]:rounded-theme-large [&_[data-uses]]:outline-2 [&_[data-uses]]:outline-primary/50 ${desk.dragged === null ? "" : "outline-2 outline-primary/40 outline-dashed outline-offset-4"}`}
                  onDragOver={(event) => {
                    if (desk.dragged !== null) event.preventDefault();
                  }}
                  onDrop={(event) => {
                    if (desk.dragged === null) return;
                    event.preventDefault();
                    const at = event.target instanceof Element ? event.target : null;
                    const cell = at?.closest<HTMLElement>("[data-mx-cell]");
                    // Those of an empty page are not in it yet: what is dropped starts another one.
                    desk.dropOn(isEmpty(desk) ? null : (cell?.dataset.mxCell ?? null));
                  }}
                >
                  {behind === null ? null : (
                    <p role="status" className="pb-2 text-caption text-warning">
                      {t(`behind.${behind}`)}
                    </p>
                  )}
                  <p role="status" className="sr-only">
                    {arranged}
                  </p>
                  {drawn === null ? (
                    <p role="alert">{t("previewBroken")}</p>
                  ) : starting.any && document !== null ? (
                    <StartingCharts
                      slug={slug}
                      pageId={page.id}
                      client={client}
                      preview={preview}
                      starting={starting}
                      onUse={(chart) =>
                        desk.take(withStartingChart(document, chart, startingCatalog))
                      }
                    />
                  ) : drawn.view.widgets.length === 0 ? (
                    <p className="flex min-h-80 items-center justify-center rounded-theme-large border border-dashed border-border-strong p-6 text-center text-body text-muted-foreground">
                      {data("emptyPage")}
                    </p>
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
                </section>
                {problems ? (
                  <Panel title={t("toCheck")}>
                    <div className="border-t px-4 py-3">
                      <Problems
                        review={review}
                        nameOf={problemWidgetName}
                        onShow={(pointer) => {
                          // Over the drawn page, a widget is fixed in its settings; the rest, in
                          // the document.
                          const id = widgetAt(document, pointer)?.id;
                          if (id === undefined) showProblem(pointer);
                          else setSelected(id);
                        }}
                      />
                    </div>
                  </Panel>
                ) : null}
              </>
            )}
          </div>
        </div>
      </Workbench>
      {asking === null ? null : (
        <AskData slug={slug} pageId={page.id} wanted={asking} onClosed={() => setAsking(null)} />
      )}
    </DataLinks.Provider>
  );
}

/** The cell of a widget in the drawn page. */
/** The area in sight of the first container whose areas whoever builds the page names: the open tab. */
function areaInSight(
  preview: HTMLElement | null,
  document: DocumentObject,
  types: readonly EditorWidgetType[],
): Area | null {
  for (const one of Array.isArray(document.widgets) ? document.widgets : []) {
    const { id, type } = one as Record<string, unknown>;
    if (typeof id !== "string" || !types.find((t) => t.type === type)?.areasFrom) continue;
    const cell = cellOf(preview, id);
    const grids = cell?.querySelectorAll<HTMLElement>("[data-mx-area]") ?? [];
    const open = [...grids].find(
      (grid) => grid.closest("[data-mx-cell]") === cell && grid.closest("[hidden]") === null,
    );
    if (open?.dataset.mxArea !== undefined) return { widget: id, area: open.dataset.mxArea };
  }
  return null;
}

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

/** The widget of the document that the place of a problem is in; `null` if it is in none. */
function widgetAt(
  document: DocumentObject | null,
  pointer: string,
): { id: string; type: string; title: string | null } | null {
  const [, section, index] = pointer.split("/");
  if (section !== "widgets" || !Array.isArray(document?.widgets)) return null;
  const widget: unknown = document.widgets[Number(index)];
  if (typeof widget !== "object" || widget === null) return null;
  const { id, type, title } = widget as { id?: unknown; type?: unknown; title?: unknown };
  if (typeof id !== "string" || typeof type !== "string") return null;
  return { id, type, title: typeof title === "string" && title !== "" ? title : null };
}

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

const NOTHING_LIT: ReadonlySet<string> = new Set();

/** How long a table that was brought is waited for before showing the page without it. */
const ARRIVAL_MS = 10_000;

// Whoever only arranges charts does not download it.
const BringScreen = dynamic(() =>
  import("@/components/bring/bring-screen").then((one) => one.BringScreen),
);

const PARAM_LABELS = ["maximum", "minimum", "expected", "allowed", "actual"] as const;

const paramValue = (value: unknown): string =>
  Array.isArray(value)
    ? value.map(paramValue).join(", ")
    : typeof value === "object" && value !== null
      ? JSON.stringify(value)
      : String(value);

/** What the server check says, with a click to go to the place of each problem. */
function Problems({
  review,
  nameOf,
  onShow,
}: {
  review: Review;
  /** The name of the widget a problem is in; `null` if it is in none. */
  nameOf: (pointer: string) => string | null;
  onShow: (pointer: string) => void;
}) {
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
              <span className="break-words text-caption text-muted-foreground">
                {nameOf(problem.path) ?? (problem.path === "" ? t("documentRoot") : problem.path)}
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
