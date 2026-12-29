/**
 * What the library writes as it comes and without letting a formatter be put.
 *
 * The screen reader summary (`aria-label`) is built by the library with the values as they arrive
 * (`value.join`), without a formatter to put on it: `1234567.5`, and on a time axis, milliseconds.
 * The layer registers a stage right before and another right after its own: between the two, the
 * data of each series delivers its values already written. Between both nothing else runs, and the
 * second one leaves everything as it was.
 */
import { UNSPOKEN } from "./declared";
import { SPOKEN, type Spoken } from "./value-format";

interface Data {
  getValues(index: number): unknown;
  getName(index: number): string;
  /**
   * The place of the data item in the whole series: with the chart zoomed in, the index is among those
   * seen.
   */
  getRawIndex(index: number): number;
}

interface SeriesLike {
  get(key: string): unknown;
  formatTooltip(index: number, multipleSeries?: boolean, dataType?: unknown): unknown;
  getData(): Data;
  getRawValue(index: number): unknown;
}

type EachSeries = (each: (series: SeriesLike, index: number) => void, context?: unknown) => void;

export interface SpokenModels {
  eachSeries: EachSeries;
  getSeriesCount(): number;
}

/**
 * A series that only holds up another (`spacer`, ADR 0194) is not data: the summary does not count
 * it or name it. While the library builds it, the model walks only the others.
 */
function hideUnspoken(models: SpokenModels): void {
  const hidden = new Set<SeriesLike>();
  models.eachSeries((series) => {
    if (series.get(UNSPOKEN) === true) hidden.add(series);
  });
  if (hidden.size === 0) return;
  const each = models.eachSeries;
  const count = models.getSeriesCount;
  const eachSpoken: EachSeries = (visit, context) => {
    let position = 0;
    each.call(models, (series) => {
      if (hidden.has(series)) return;
      visit.call(context, series, position);
      position += 1;
    });
  };
  hiding.add(models);
  Object.assign(models, {
    eachSeries: eachSpoken,
    getSeriesCount: () => count.call(models) - hidden.size,
  });
}

/** The models that at this moment walk only the series that are named. */
const hiding = new WeakSet<SpokenModels>();

export function writeSpokenValues(models: SpokenModels): void {
  hideUnspoken(models);
  models.eachSeries((series) => {
    const spoken = series.get(SPOKEN) as Spoken | undefined;
    if (!spoken) return;
    const data = series.getData();
    const name = data.getName;
    Object.assign(data, {
      getValues: (index: number) =>
        spoken.values(series.getRawValue(index), data.getRawIndex(index)),
      getName: (index: number) => spoken.name(name.call(data, index)),
    });
  });
}

/**
 * In the tooltip of a data item, the library puts as name the category as it comes, with no
 * formatter to put on it either. The method with which each series builds that tooltip is wrapped
 * and only that name is changed; in the axis tooltip the category goes in the header, which the
 * pointer writes. The series is the same between one redraw and another: it is wrapped only once.
 */
export function writeTooltipNames(models: SpokenModels): void {
  models.eachSeries((series) => {
    if (!series.get(SPOKEN) || wrapped.has(series)) return;
    wrapped.add(series);
    const original = series.formatTooltip;
    series.formatTooltip = function (index, multipleSeries, dataType) {
      const markup = original.call(this, index, multipleSeries, dataType);
      const spoken = this.get(SPOKEN) as Spoken | undefined;
      if (spoken && !multipleSeries) rename(markup, this.getData().getName(index), spoken);
      return markup;
    };
  });
}

const wrapped = new WeakSet<SeriesLike>();

function rename(markup: unknown, name: string, spoken: Spoken): void {
  if (markup === null || typeof markup !== "object") return;
  const node = markup as { type?: unknown; name?: unknown; blocks?: unknown };
  if (node.type === "nameValue" && name !== "" && node.name === name) {
    node.name = spoken.name(name);
  }
  if (Array.isArray(node.blocks)) {
    for (const block of node.blocks) rename(block, name, spoken);
  }
}

export function restoreSpokenValues(models: SpokenModels): void {
  // First the usual walk: what follows also restores the series that are not named. The two methods
  // are from the prototype: on deleting the own ones the usual ones come back.
  if (hiding.delete(models)) {
    const own: Partial<SpokenModels> = models;
    delete own.eachSeries;
    delete own.getSeriesCount;
  }
  models.eachSeries((series) => {
    // The two methods are from the prototype: on deleting the own ones the usual ones come back.
    const data: Partial<Data> = series.getData();
    for (const method of ["getValues", "getName"] as const) {
      if (Object.hasOwn(data, method)) delete data[method];
    }
  });
}
