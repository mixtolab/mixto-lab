/**
 * Lo que la librería escribe como viene y sin dejar poner un formateador.
 *
 * El resumen para lector de pantalla (`aria-label`) lo arma la librería con los valores como
 * llegan (`value.join`), sin un formateador que ponerle: `1234567.5`, y en un eje de tiempo,
 * milisegundos. La capa registra una etapa justo antes y otra justo después de la suya: entre las
 * dos, los datos de cada serie entregan sus valores ya escritos. Entre ambas no corre nada más, y
 * la segunda deja todo como estaba.
 */
import { UNSPOKEN } from "./declared";
import { SPOKEN, type Spoken } from "./value-format";

interface Data {
  getValues(index: number): unknown;
  getName(index: number): string;
  /** El lugar del dato en la serie entera: con el gráfico acercado, el índice es entre los que se ven. */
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
 * Una serie que solo sostiene a otra (`spacer`, ADR 0194) no es un dato: el resumen no la cuenta
 * ni la nombra. Mientras la librería lo arma, el modelo recorre solo las demás.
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

/** Los modelos que en este momento recorren solo las series que se nombran. */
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
 * En el aviso de un dato, la librería pone de nombre la categoría como viene, tampoco con un
 * formateador que ponerle. Se envuelve el método con que cada serie arma ese aviso y se cambia
 * solo ese nombre; en el aviso por eje la categoría va en el encabezado, que escribe el puntero.
 * La serie es la misma entre un redibujo y otro: se envuelve una sola vez.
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
  // Primero el recorrido de siempre: lo que sigue restaura también las series que no se nombran.
  // Los dos métodos son del prototipo: al borrar los propios vuelven los de siempre.
  if (hiding.delete(models)) {
    const own: Partial<SpokenModels> = models;
    delete own.eachSeries;
    delete own.getSeriesCount;
  }
  models.eachSeries((series) => {
    // Los dos métodos son del prototipo: al borrar los propios vuelven los de siempre.
    const data: Partial<Data> = series.getData();
    for (const method of ["getValues", "getName"] as const) {
      if (Object.hasOwn(data, method)) delete data[method];
    }
  });
}
