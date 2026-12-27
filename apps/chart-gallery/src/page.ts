/** La galería: los doce gráficos de cada candidata, lado a lado. */
import {
  CHART_IDS,
  type ChartId,
  isChartId,
  isLibrary,
  LIBRARIES,
  LIBRARY_NAMES,
  type Library,
  modeFor,
  RENDERERS,
  type Renderer,
} from "./charts";
import type { ChartContext, Mounted } from "./context";
import { datasets } from "./data";
import { LANGUAGES, type Language, MESSAGES, type Messages } from "./i18n";
import { type Extras, mountChart } from "./mount";
import { galleryTheme } from "./theme";
import { type ChartTokens, chartTokens, type Mode } from "./tokens";

interface Settings {
  mode: Mode;
  style: "factory" | "library";
  language: Language;
  renderer: Renderer;
  /** Muestra un solo gráfico de una candidata, para capturarlo o probarlo. */
  only: { library: Library; chart: ChartId } | null;
  extras: Extras;
}

function readSettings(): Settings {
  const params = new URLSearchParams(window.location.search);
  const [library, chart] = (params.get("only") ?? "").split(":");
  const flag = (name: string) => params.get(name) === "1";
  return {
    mode: params.get("mode") === "dark" ? "dark" : "light",
    style: params.get("style") === "library" ? "library" : "factory",
    language: LANGUAGES.find((value) => value === params.get("lang")) ?? "es",
    renderer: RENDERERS.find((value) => value === params.get("renderer")) ?? "canvas",
    only: isLibrary(library) && isChartId(chart) ? { library, chart } : null,
    extras: {
      sampling: flag("sampling"),
      nearestTooltip: flag("nearest"),
      htmlTooltip: flag("htmltooltip"),
      compiledExpressions: flag("compiled"),
    },
  };
}

/** Los colores de la página son variables que salen del mismo tema que los gráficos. */
function paintPage(tokens: ChartTokens) {
  const root = document.documentElement.style;
  const variables: Record<string, string> = {
    background: tokens.background,
    surface: tokens.surface,
    text: tokens.text,
    muted: tokens.mutedText,
    border: tokens.grid,
    focus: tokens.focus,
    "tooltip-background": tokens.tooltipBackground,
    "tooltip-text": tokens.tooltipText,
    "tooltip-border": tokens.tooltipBorder,
    font: tokens.font,
    radius: `${tokens.radius}px`,
  };
  for (const [name, value] of Object.entries(variables)) root.setProperty(`--g-${name}`, value);
}

function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function select(
  labelText: string,
  name: string,
  value: string,
  options: ReadonlyArray<readonly [string, string]>,
) {
  const wrapper = node("label", "control", labelText);
  const input = node("select");
  input.name = name;
  for (const [key, text] of options) {
    const option = node("option", "", text);
    option.value = key;
    option.selected = key === value;
    input.append(option);
  }
  input.addEventListener("change", () => {
    const url = new URL(window.location.href);
    url.searchParams.set(name, input.value);
    window.location.href = url.href;
  });
  wrapper.append(input);
  return wrapper;
}

function header(settings: Settings, messages: Messages) {
  const element = node("header");
  const text = messages.controls;
  const controls = node("div", "controls");
  controls.append(
    select(text.mode, "mode", settings.mode, [
      ["light", text.light],
      ["dark", text.dark],
    ]),
    select(text.theme, "style", settings.style, [
      ["factory", text.factory],
      ["library", text.library],
    ]),
    select(text.renderer, "renderer", settings.renderer, [
      ["canvas", text.canvas],
      ["svg", text.svg],
    ]),
    select(
      text.language,
      "lang",
      settings.language,
      LANGUAGES.map((language) => [language, language.toUpperCase()] as const),
    ),
  );
  element.append(node("h1", "", messages.title), node("p", "", messages.subtitle), controls);
  return element;
}

/** El recuadro de un gráfico: nombre de la candidata, exportación y el lugar donde se dibuja. */
function panel(library: Library, chart: ChartId, settings: Settings, messages: Messages) {
  const theme = galleryTheme();
  const mode = modeFor(chart, settings.mode);
  const element = node("figure", "panel");
  element.id = `${library}-${chart}`;
  const caption = node("figcaption");
  caption.append(node("strong", "", LIBRARY_NAMES[library]));
  const target = node("div", `target target-${chart}`);

  // El gráfico 12 va con la variante oscura aunque la página esté en claro: su recuadro también.
  if (mode !== settings.mode) {
    const own = chartTokens(theme, mode);
    element.style.setProperty("--g-surface", own.surface);
    element.style.setProperty("--g-background", own.background);
    element.style.setProperty("--g-text", own.text);
    element.style.setProperty("--g-border", own.grid);
  }

  let body: HTMLElement = target;
  if (chart === "sparkline") {
    const card = node("div", "card");
    const last = datasets().sparkline.at(-1)?.value ?? 0;
    card.append(
      node("span", "card-title", messages.card.title),
      node("span", "card-value", new Intl.NumberFormat(settings.language).format(last)),
      target,
    );
    body = card;
  }

  const actions = node("span", "actions");
  element.append(caption, body);
  caption.append(actions);
  return { element, target, actions, mode };
}

function download(url: string, name: string) {
  const link = node("a");
  link.href = url;
  link.download = name;
  link.click();
}

declare global {
  interface Window {
    __gallery?: {
      ready: Promise<string[]>;
      mounted: Map<string, Mounted>;
    };
  }
}

function start() {
  const settings = readSettings();
  const messages = MESSAGES[settings.language];
  const theme = galleryTheme();
  const data = datasets();
  paintPage(chartTokens(theme, settings.mode));
  document.documentElement.lang = settings.language;
  document.title = messages.title;

  const main = node("main");
  const only = settings.only;
  if (only) document.body.classList.add("only");
  else document.body.append(header(settings, messages));
  document.body.append(main);

  const jobs: Array<() => Promise<string | null>> = [];
  const mounted = new Map<string, Mounted>();
  for (const chart of CHART_IDS) {
    if (only && only.chart !== chart) continue;
    const section = node("section");
    if (!only) {
      section.append(node("h2", "", messages.charts[chart]), node("p", "how", messages.how[chart]));
    }
    const pair = node("div", "pair");
    section.append(pair);
    main.append(section);
    for (const library of LIBRARIES) {
      if (only && only.library !== library) continue;
      const { element, target, actions, mode } = panel(library, chart, settings, messages);
      pair.append(element);
      const context: ChartContext = {
        data,
        messages,
        language: settings.language,
        tokens: settings.style === "factory" ? chartTokens(theme, mode) : null,
        compact: window.innerWidth < 600,
      };
      jobs.push(async () => {
        const key = `${library}:${chart}`;
        try {
          const handle = await mountChart(
            library,
            target,
            chart,
            context,
            settings.renderer,
            settings.extras,
          );
          mounted.set(key, handle);
          for (const kind of ["png", "svg"] as const) {
            const button = node("button", "", messages.actions[kind]);
            button.type = "button";
            button.addEventListener("click", async () => {
              const url = await (kind === "png" ? handle.toPNG() : handle.toSVG());
              download(url, `${library}-${chart}.${kind}`);
            });
            actions.append(button);
          }
          return null;
        } catch (error) {
          console.error(key, error);
          target.textContent = messages.status.failed;
          return `${key}: ${error instanceof Error ? error.message : String(error)}`;
        }
      });
    }
  }

  // De a uno, dejando pintar entre cada uno: la serie larga no congela la página entera.
  const ready = (async () => {
    const failures: string[] = [];
    for (const job of jobs) {
      const failure = await job();
      if (failure) failures.push(failure);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return failures;
  })();
  window.__gallery = { ready, mounted };
}

start();
