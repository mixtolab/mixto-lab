/**
 * La capa no mide texto con una letra del tema que todavía no cargó. La librería de dibujo guarda
 * las medidas por cada cadena de letra y no ofrece borrarlas: una sola medida tomada con la de
 * reemplazo se queda para toda la página, aunque después llegue la verdadera.
 *
 * Por eso, antes del primer dibujo y de cada cambio de letra se esperan sus archivos. Y si hay
 * que dibujar sin ellos (la carga falló, o no terminó en el plazo), se dibuja con la lista **sin**
 * esas familias: es otra cadena, así que sus medidas son las de lo que se ve y la cadena del tema
 * queda sin medir. Si la letra llega después, se redibuja con ella y se mide recién entonces. Eso
 * vale tarde lo que tarde: el plazo solo decide cuándo se deja de esperar (ADR 0142).
 */
import type { ChartHandle, ChartSettings } from "./chart";
import { checkChartOption } from "./option";

/** Lo que se usa de una cara de `document.fonts`. */
export interface FontFaceLike {
  readonly family: string;
  /** `unloaded`, `loading`, `loaded` o `error`. */
  readonly status: string;
  load(): Promise<unknown>;
}

/** Cuánto se espera, como máximo, antes de dibujar con la letra de reemplazo. */
export const FONT_WAIT_MS = 3000;

/** Con qué se dibuja si ninguna familia de la lista se puede usar: la genérica de CSS. */
export const LAST_RESORT_FAMILY = "sans-serif";

/** Una familia de la lista: entre comillas (que pueden llevar comas) o palabras sueltas. */
const FAMILY = /"[^"]*"|'[^']*'|[^,"']+/g;

const bare = (family: string) =>
  family
    .trim()
    .replace(/^(["'])(.*)\1$/, "$2")
    .toLowerCase();

function familiesOf(list: string): string[] {
  return (list.match(FAMILY) ?? []).map((f) => f.trim()).filter((f) => f !== "");
}

/** Las caras declaradas en la página para una familia. Una letra del sistema no tiene ninguna. */
function facesOf(family: string, faces: readonly FontFaceLike[]): FontFaceLike[] {
  return faces.filter((face) => bare(face.family) === bare(family));
}

/**
 * La lista con que se puede dibujar ahora: sin las familias que tienen alguna cara sin cargar. Se
 * piden todas las caras de la familia, no solo las que pide un texto: una que llegara después (otro
 * grosor, otro tramo de caracteres) dejaría medidas tomadas sin ella.
 */
export function drawableFamily(list: string, faces: readonly FontFaceLike[]): string {
  const all = familiesOf(list);
  const usable = all.filter((family) =>
    facesOf(family, faces).every((face) => face.status === "loaded"),
  );
  if (usable.length === all.length) return list;
  return usable.length > 0 ? usable.join(", ") : LAST_RESORT_FAMILY;
}

/**
 * Pide las caras que faltan de la lista y avisa cuando todas terminaron, bien o mal. Nulo si no
 * falta ninguna: una cara que ya falló no se vuelve a pedir.
 */
export function pendingFonts(list: string, faces: readonly FontFaceLike[]): Promise<void> | null {
  const missing = familiesOf(list)
    .flatMap((family) => facesOf(family, faces))
    .filter((face) => face.status === "unloaded" || face.status === "loading");
  if (missing.length === 0) return null;
  return Promise.allSettled(missing.map((face) => face.load())).then(() => {});
}

/**
 * Un gráfico que se dibuja cuando su letra está. El manejo se entrega al instante: lo que llegue
 * mientras se espera (otros datos, otro tema, soltarlo) se aplica al dibujar. Mientras se espera
 * la letra de un tema nuevo, sigue en pantalla el dibujo anterior.
 */
export function chartAfterFonts(
  settings: ChartSettings,
  open: (settings: ChartSettings) => ChartHandle,
  faces: () => readonly FontFaceLike[],
  waitMs: number = FONT_WAIT_MS,
): ChartHandle {
  // Una opción que no se dibuja se rechaza al pedirla, no cuando llegue la letra.
  checkChartOption(settings.option);
  let latest = settings;
  let chart: ChartHandle | null = null;
  let disposed = false;
  /** Cada pedido de dibujo; la llegada de una letra solo vale para el último. */
  let turn = 0;
  /** La letra del tema que se está esperando o se esperó, y si ya se dejó de esperar. */
  let asked: string | null = null;
  let gaveUp = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const paint = () => {
    const family = drawableFamily(latest.theme.font.family, faces());
    const theme = { ...latest.theme, font: { ...latest.theme.font, family } };
    if (chart) chart.setTheme(theme);
    else chart = open({ ...latest, theme });
  };
  const stopWaiting = () => {
    clearTimeout(timer);
    gaveUp = true;
  };

  const show = () => {
    const mine = ++turn;
    const list = latest.theme.font.family;
    const pending = pendingFonts(list, faces());
    if (!pending) {
      asked = list;
      stopWaiting();
      paint();
      return;
    }
    if (list !== asked) {
      // Una letra nueva: se espera, con un solo plazo para ella. Otro cambio de tema con la misma
      // letra no lo vuelve a empezar, así que el gráfico no puede quedar esperando para siempre.
      asked = list;
      gaveUp = false;
      clearTimeout(timer);
      timer = setTimeout(() => {
        gaveUp = true;
        paint();
      }, waitMs);
    } else if (gaveUp) {
      paint();
    }
    void pending.then(() => {
      if (disposed || mine !== turn) return;
      stopWaiting();
      paint();
    });
  };

  show();
  return {
    setOption(option) {
      checkChartOption(option);
      latest = { ...latest, option };
      chart?.setOption(option);
    },
    setTheme(theme) {
      latest = { ...latest, theme };
      show();
    },
    resize() {
      chart?.resize();
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      chart?.dispose();
      chart = null;
    },
  };
}
