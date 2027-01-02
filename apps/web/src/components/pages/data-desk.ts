"use client";

/**
 * What is being done with the data beside the page (ADR 0388): which chart it goes to, which place
 * of it is waiting for something and which piece of data is about to become a chart. The list and the
 * bar over the page are two views of this.
 */
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type DataGroup,
  type DataRow,
  datasetGroup,
  modelGroups,
  openAtStart,
  separatedFrom,
  type UsedFields,
  usedFields,
} from "@/lib/page-editor/data-list";
import {
  firstSpace,
  followedBy,
  type ListedSpace,
  modelSpace,
  nextSpace,
  TABLES_SPACE,
} from "@/lib/page-editor/data-space";
import { fieldsOf, setTitle, widgetIn } from "@/lib/page-editor/edit-widget";
import { suppliedParameters } from "@/lib/page-editor/filters";
import { pendingParameters } from "@/lib/page-editor/insert-widget";
import type {
  DocumentObject,
  EditorDataset,
  EditorModel,
  EditorModelField,
  EditorParameter,
  EditorSlot,
  EditorWidgetType,
  LocalizedName,
} from "@/lib/page-editor/model";
import { modelOf } from "@/lib/page-editor/own-columns";
import {
  belongsTo,
  changeType,
  type DataSource,
  type Datum,
  entering,
  type FieldPlace,
  fieldOf,
  fitsIn,
  placeFor,
  placeIn,
  placesOf,
  putField,
  roomIn,
  sourceOf,
  startWith,
} from "@/lib/page-editor/place-field";
import { tellsMost } from "@/lib/page-editor/starting-charts";
import { type Area, removeWidget } from "@/lib/page-editor/structure";
import { sourcesIn, useAutoTitle, useFieldNames } from "./field-names";

type Dict = Record<string, unknown>;
export type Place = Pick<FieldPlace, "slot" | "index"> & { readonly taken?: boolean };

/** What the list shows: a model with its tables, or every table on its own. */
export type DataSpace =
  | { readonly kind: "model"; readonly model: EditorModel }
  | { readonly kind: "tables" };
const keyOf = (space: DataSpace) =>
  space.kind === "model" ? modelSpace(space.model) : TABLES_SPACE;

/** The chosen chart, in today's version of its type. */
export interface DeskChart {
  readonly id: string;
  readonly name: string;
  readonly widget: Dict;
  /** `null`: its type is not installed. */
  readonly type: EditorWidgetType | null;
  /** `null`: it reads nothing, or what it reads is not among what the person can use. */
  readonly source: DataSource | null;
}

/** A measure somebody just made, and what is said of it. */
export interface NewMeasure {
  readonly modelId: string;
  readonly name: string;
  readonly said: string;
  /** With no chart chosen, it starts one. */
  readonly starts: boolean;
}

/** A table that was just brought, alone or in a model, and what is said of it. */
export interface Arrival {
  readonly datasetId: string;
  /** The one it was joined with. */
  readonly beside: string | null;
  readonly modelId: string | null;
  readonly said: string;
}

export const nameOfDatum = (datum: Datum): string =>
  datum.kind === "column" ? (datum.column.label ?? datum.column.name) : fieldOf(datum).label;

/** What a slot is called where there is little room: what goes before a comma or a parenthesis. */
export const shortName = (label: string): string => label.split(/[,(]/)[0]?.trim() || label;

/** The tables the page reads on their own. */
const declared = (document: DocumentObject | null): Set<string> =>
  new Set(
    Object.values((document?.datasets ?? {}) as Dict).map((one) =>
      String((one as Dict | null)?.id).toLowerCase(),
    ),
  );

export type DataDesk = ReturnType<typeof useDataDesk>;

export function useDataDesk({
  document,
  selected,
  types,
  datasets,
  models,
  inside,
  onEdit,
  onSelect,
  onMeasure,
}: {
  /** With the chosen widget in today's version of its type. */
  document: DocumentObject | null;
  selected: string | null;
  types: readonly EditorWidgetType[];
  datasets: readonly EditorDataset[];
  models: readonly EditorModel[];
  /** The area of a container that is in sight, where a new chart goes. */
  inside: () => Area | null;
  onEdit: (next: DocumentObject) => void;
  /** A chart just made is the chosen one. */
  onSelect: (id: string | null, made?: boolean) => void;
  /** A measure of the page is going to be changed or, without a name, a new one written. */
  onMeasure: (model: EditorModel, name: string | null) => void;
}) {
  const t = useTranslations("pages.strip");
  const locale = useLocale();
  const spanish = locale.startsWith("es");
  const local = useCallback((text: LocalizedName) => (spanish ? text.es : text.en), [spanish]);
  /** What a chart is called: its title or, without one, what it is. */
  const nameOf = useCallback(
    (widget: Readonly<Record<string, unknown>>, type: EditorWidgetType | null): string =>
      typeof widget.title === "string" && widget.title !== ""
        ? widget.title
        : type === null
          ? String(widget.type)
          : local(type.name),
    [local],
  );
  const autoTitle = useAutoTitle();

  const widget = selected === null ? null : widgetIn(document, selected);
  const type = types.find((one) => one.type === widget?.type) ?? null;
  const source = useMemo(
    () => sourceOf(document, widget, { datasets, models }),
    [document, widget, datasets, models],
  );
  const namesOf = useFieldNames(sourcesIn(source));
  const chart: DeskChart | null =
    selected === null || widget === null
      ? null
      : {
          id: selected,
          name: nameOf(widget, type),
          widget,
          type,
          source,
        };
  const used = useMemo<UsedFields>(() => usedFields(type, widget), [type, widget]);

  // ── What the list shows ──────────────────────────────────────────────────────────────
  const spaces = useMemo<readonly DataSpace[]>(
    () => [
      ...models.map((model) => ({ kind: "model" as const, model })),
      ...(datasets.length > 0 || models.length === 0 ? [{ kind: "tables" as const }] : []),
    ],
    [models, datasets],
  );
  const [listed, setListed] = useState<ListedSpace>({ space: null, back: null });
  const spaceKey = listed.space;
  // Whoever says which one stays in it, also on leaving a control.
  const setSpaceKey = useCallback((space: string) => setListed({ space, back: null }), []);
  const first = useMemo(
    () => firstSpace(document, { datasets, models }),
    [document, datasets, models],
  );
  const space =
    spaces.find((one) => keyOf(one) === (spaceKey ?? first)) ?? (spaces[0] as DataSpace);
  // Choosing a chart brings its data; after that, the person can look at others.
  const followed = followedBy(document, selected, widget, { datasets, models });
  const followedKey = followed === null ? null : `${followed.id}|${followed.space}`;
  const [lastFollowed, setLastFollowed] = useState<string | null>(null);
  if (followedKey !== lastFollowed) {
    setLastFollowed(followedKey);
    setListed(nextSpace(listed, keyOf(space), followed));
  }
  const byId = useMemo(() => new Map(datasets.map((one) => [one.id, one])), [datasets]);
  const groups = useMemo<readonly DataGroup[]>(
    () =>
      space.kind === "model"
        ? modelGroups(space.model, byId, { counts: true })
        : datasets.map(datasetGroup),
    [space, byId, datasets],
  );
  /** What the chart reads is what the list shows. */
  const here =
    source !== null &&
    (source.kind === "model"
      ? space.kind === "model" && space.model.id === source.model.id
      : space.kind === "tables");

  /** What charts can start from: the model, or the table that was opened last. */
  const [lastTable, setLastTable] = useState<string | null>(null);
  const beside = useMemo<DataSource | null>(() => {
    if (space.kind === "model") return { kind: "model", model: space.model };
    const ready = datasets.filter(
      (one) =>
        document === null ||
        pendingParameters(document.variables, one, suppliedParameters(document, one)).length === 0,
    );
    const dataset = ready.find((one) => datasetGroup(one).key === lastTable) ?? tellsMost(ready);
    return dataset === undefined ? null : { kind: "dataset", dataset };
  }, [space, datasets, document, lastTable]);

  // Those in use open on choosing a chart. None closes on its own: whoever is going to touch a row
  // finds it where it was.
  const at = (group: string) => `${keyOf(space)}|${group}`;
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const openKey = `${keyOf(space)}|${chart?.id ?? ""}`;
  const [lastOpenKey, setLastOpenKey] = useState<string | null>(null);
  if (openKey !== lastOpenKey) {
    setLastOpenKey(openKey);
    const seen = [...opened].some((one) => one.startsWith(`${keyOf(space)}|`));
    if (!seen || chart !== null) {
      const read = declared(document);
      // With nothing read yet, the one the page can start from.
      if (read.size === 0 && beside?.kind === "dataset") read.add(beside.dataset.id.toLowerCase());
      const more = [...openAtStart(groups, used, source, read)].map(at);
      setOpened(new Set([...opened, ...more]));
    }
  }

  // ── What is being done ───────────────────────────────────────────────────────────────
  /** The place that waits for a piece of data. */
  const [waiting, setWaiting] = useState<Place | null>(null);
  /** The place whose settings are open. */
  const [looking, setLooking] = useState<Place | null>(null);
  /** What a new chart will start with, once it is said which one. */
  const [starting, setStarting] = useState<Datum | null>(null);
  const [dragged, setDragged] = useState<Datum | null>(null);
  const [said, setSaid] = useState("");
  /** Where the last thing went. */
  const [recent, setRecent] = useState<Place | null>(null);
  /** The measure that was just made: the list shows which one it is. */
  const [fresh, setFresh] = useState<string | null>(null);
  const [lastSelected, setLastSelected] = useState(selected);
  if (selected !== lastSelected) {
    setLastSelected(selected);
    setWaiting(null);
    setLooking(null);
    setStarting(null);
    setRecent(null);
    setFresh(null);
  }

  const slotNamed = (name: string): EditorSlot | null =>
    type?.data?.slots.find((slot) => slot.name === name) ?? null;
  const slotLabel = (name: string): string => {
    const slot = slotNamed(name);
    return slot === null ? name : shortName(local(slot.label));
  };

  /** While nobody has named it, its title goes on saying what it shows. */
  const titled = (next: DocumentObject, id: string, nextType: EditorWidgetType | null) => {
    const after = widgetIn(next, id);
    const from = sourceOf(next, after, { datasets, models }) ?? source;
    if (chart === null || type === null || nextType === null || from === null) return next;
    if (widget?.title !== autoTitle(type, widget, source ?? from)) return next;
    const title = autoTitle(nextType, after, from);
    return title === null ? next : setTitle(next, id, title);
  };
  /** Writes a change of the chosen chart. */
  const write = (next: DocumentObject | null, nextType = type): boolean => {
    if (next === null || chart === null) return false;
    onEdit(titled(next, chart.id, nextType));
    return true;
  };

  /** Whether that piece of data can go in that slot of the chosen chart. */
  const takes = (slot: string, datum: Datum): boolean => {
    const found = slotNamed(slot);
    if (found === null || source === null || !belongsTo(datum, source)) return false;
    if (datum.kind === "column") return fitsIn(found, datum);
    const brought = entering(found, datum);
    return brought !== null && source.kind === "model"
      ? separatedFrom(brought.field, source.model, used) === null
      : false;
  };
  /** What the chart shows that does not go together with that piece of data. */
  const apart = (datum: Datum): EditorModelField | null =>
    datum.kind !== "column" && source?.kind === "model" && belongsTo(datum, source)
      ? separatedFrom(fieldOf(datum), source.model, used)
      : null;

  /** Puts it in that place of the chosen chart, or offers it a new one if it cannot go there. */
  const put = (datum: Datum, given: Place) => {
    setWaiting(null);
    setStarting(null);
    if (chart === null || type === null || document === null) return;
    const there = namesOf(fieldsOf(widget, given.slot))[given.index]?.name;
    const other = given.taken === false ? undefined : there;
    const place = { ...placeIn(type, widget, datum, given), taken: other !== undefined };
    if (!write(putField(document, chart.id, type, datum, place))) {
      setStarting(datum);
      return;
    }
    setRecent({ slot: place.slot, index: place.index });
    const name = nameOfDatum(datum);
    const slot = slotLabel(place.slot);
    setSaid(
      other === undefined ? t("added", { name, slot }) : t("replaced", { name, slot, other }),
    );
  };
  /** The next place of a slot: the free one or, without any, the last. */
  const nextPlace = (slot: string): Place => {
    const found = slotNamed(slot);
    const count = fieldsOf(widget, slot).length;
    const room = found === null || type === null ? 0 : roomIn(type, widget, found);
    return { slot, index: room > 0 ? count : Math.max(0, count - 1) };
  };

  /** Touching a piece of data. `"apart"`: it does not go together with what the chart shows. */
  const touchDatum = (datum: Datum): "apart" | null => {
    if (chart !== null && type !== null && source !== null && belongsTo(datum, source)) {
      if (waiting !== null) {
        if (takes(waiting.slot, datum)) put(datum, waiting);
        return null;
      }
      const [own] = placesOf(type, widget, datum);
      if (own !== undefined) {
        setLooking(own);
        return null;
      }
      if (apart(datum) !== null) return "apart";
      const place = placeFor(type, widget, datum);
      if (place !== null) {
        put(datum, place);
        return null;
      }
    }
    begin(datum);
    return null;
  };
  /** Touching a row. `"about"`: there is something to explain about it, and nothing to put. */
  const touch = ({ datum }: DataRow): "about" | null =>
    datum === null || touchDatum(datum) !== null ? "about" : null;
  // A measure that was just made goes to the place that was waiting for it or, with no chart chosen,
  // starts one. It is known once the page, or its model, has it.
  const [made, setMade] = useState<NewMeasure | null>(null);
  useEffect(() => {
    if (made === null) return;
    const model = models.find((one) => one.id === made.modelId);
    const field = model?.fields.find((one) => one.role === "measure" && one.name === made.name);
    if (model === undefined || field === undefined) return;
    setMade(null);
    setFresh(field.name);
    setSaid(made.said);
    const datum: Datum = { kind: "model", model, field };
    if (waiting !== null && takes(waiting.slot, datum)) put(datum, waiting);
    else if (chart === null && made.starts) begin(datum);
  });
  // A table that was just brought is seen as soon as it is among the data, open and ready to touch.
  const [arriving, setArriving] = useState<Arrival | null>(null);
  const [arrived, setArrived] = useState<string | null>(null);
  useEffect(() => {
    if (arriving === null) return;
    const { datasetId, beside, modelId } = arriving;
    const model = models.find((one) => one.id === modelId);
    const dataset = byId.get(datasetId);
    const next: DataSpace = model === undefined ? { kind: "tables" } : { kind: "model", model };
    const groups =
      model !== undefined
        ? modelGroups(model, byId)
        : modelId === null && dataset !== undefined
          ? [datasetGroup(dataset)]
          : [];
    const group = groups.find((one) => one.datasetId === datasetId);
    if (group === undefined) return;
    const other = groups.find((one) => one.datasetId !== null && one.datasetId === beside);
    setArriving(null);
    setArrived(datasetId);
    setSpaceKey(keyOf(next));
    setLastTable(group.key);
    setOpened((before) => {
      const keys = [group, ...(other === undefined ? [] : [other])].map(({ key }) => key);
      return new Set([...before, ...keys.map((key) => `${keyOf(next)}|${key}`)]);
    });
    setSaid(arriving.said);
  }, [arriving, models, byId, setSpaceKey]);
  /** Asks which chart that piece of data starts. */
  const begin = (datum: Datum) => {
    setWaiting(null);
    setLooking(null);
    setStarting(datum);
  };

  /** Opens a measure of the page or, without a name, a new one, with its data in the list. */
  const measure = (model: EditorModel, name: string | null) => {
    setLooking(null);
    setStarting(null);
    setSpaceKey(keyOf({ kind: "model", model }));
    onMeasure(model, name);
  };

  /** What was dropped on a chart that was not the chosen one, until it is. */
  const [dropped, setDropped] = useState<{ id: string; datum: Datum } | null>(null);
  const dropOn = (id: string | null) => {
    if (dragged === null) return;
    setDragged(null);
    if (id === null) begin(dragged);
    else {
      setDropped({ id, datum: dragged });
      if (chart?.id !== id) onSelect(id);
    }
  };
  useEffect(() => {
    if (dropped === null || chart?.id !== dropped.id) return;
    setDropped(null);
    if (touchDatum(dropped.datum) !== null) begin(dropped.datum);
  });

  /** What the table of a piece of data cannot be read without. */
  const asksFor = (datum: Datum): readonly EditorParameter[] =>
    document === null || datum.kind !== "column"
      ? []
      : pendingParameters(
          document.variables,
          datum.dataset,
          suppliedParameters(document, datum.dataset),
        );

  /** Makes the chart that was about to start, and leaves it chosen. */
  const start = (chosen: EditorWidgetType, values: Readonly<Record<string, unknown>> = {}) => {
    if (starting === null || document === null) return;
    const catalog = { datasets, models };
    const made = startWith(
      document,
      chosen,
      starting,
      local(chosen.name),
      types,
      catalog,
      values,
      inside(),
    );
    if (made === null) return;
    const from: DataSource =
      starting.kind === "column"
        ? { kind: "dataset", dataset: starting.dataset }
        : { kind: "model", model: modelOf(starting.model, widgetIn(made.document, made.id)) };
    const title = autoTitle(chosen, widgetIn(made.document, made.id), from);
    onEdit(title === null ? made.document : setTitle(made.document, made.id, title));
    setSaid(t("started", { name: nameOfDatum(starting) }));
    setStarting(null);
    onSelect(made.id, true);
  };

  /** Takes the chosen widget out of the page. */
  const removeChosen = () => {
    if (document === null || chart === null) return;
    onEdit(removeWidget(document, chart.id, types, { datasets, models }));
    setSaid(t("removed", { name: chart.name }));
    onSelect(null);
  };

  /** A chart that was proposed stays in the page, and is the chosen one. */
  const take = ({ document: next, id }: { document: DocumentObject; id: string }) => {
    onEdit(next);
    setSaid(t("taken", { name: String(widgetIn(next, id)?.title ?? "") }));
    onSelect(id, true);
  };

  /** The page with the chart drawn as that type; `null` if it lacks what that one asks for. */
  const becoming = (to: EditorWidgetType): DocumentObject | null =>
    document === null || chart === null || type === null || source === null
      ? null
      : changeType(document, chart.id, type, to, source, local(to.name));

  return {
    document,
    chart,
    used,
    types,
    local,
    nameOf,
    space,
    spaces,
    keyOf,
    setSpace: (next: DataSpace) => setSpaceKey(keyOf(next)),
    groups,
    here,
    isOpen: (group: string) => opened.has(at(group)),
    toggle: (group: string, open?: boolean) => {
      if (open === true || !opened.has(at(group))) setLastTable(group);
      setOpened((before) => {
        const next = new Set(before);
        if (open === true || !next.delete(at(group))) next.add(at(group));
        return next;
      });
    },
    beside,
    datasetOf: (id: string) => byId.get(id),
    waiting,
    wait: (place: Place | null) => {
      setLooking(null);
      setStarting(null);
      setWaiting(place);
    },
    looking,
    look: setLooking,
    starting,
    cancelStart: () => setStarting(null),
    dragged,
    drag: setDragged,
    dropOn,
    said,
    recent,
    slotNamed,
    slotLabel,
    takes,
    apart,
    put,
    nextPlace,
    touch,
    measure,
    made: setMade,
    /** It is not among the data yet. */
    arriving,
    arrive: setArriving,
    /** The last one that was brought. */
    arrived,
    fresh,
    write,
    asksFor,
    start,
    take,
    removeChosen,
    becoming,
    choose: onSelect,
  };
}
